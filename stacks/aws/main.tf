# ---------- Load balancer

resource "aws_lb" "this" {
  name                       = var.project_name
  load_balancer_type         = "application"
  subnets                    = aws_subnet.public[*].id
  security_groups            = [aws_security_group.load_balancer.id]
  drop_invalid_header_fields = true
}

resource "aws_lb_target_group" "app" {
  name                 = var.project_name
  vpc_id               = aws_vpc.this.id
  port                 = 8080
  protocol             = "HTTP"
  deregistration_delay = 30

  health_check {
    path = "/health"
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = var.certificate_arn == null ? "forward" : "redirect"
    target_group_arn = var.certificate_arn == null ? aws_lb_target_group.app.arn : null

    dynamic "redirect" {
      for_each = var.certificate_arn == null ? [] : [1]

      content {
        port        = "443"
        protocol    = "HTTPS"
        status_code = "HTTP_301"
      }
    }
  }
}

resource "aws_lb_listener" "https" {
  count = var.certificate_arn == null ? 0 : 1

  load_balancer_arn = aws_lb.this.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

# ---------- Application servers

data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
}

resource "aws_launch_template" "app" {
  name_prefix   = "${var.project_name}-"
  image_id      = data.aws_ssm_parameter.ubuntu.insecure_value
  instance_type = var.instance_type

  user_data = base64encode(templatefile("${path.module}/../../app/cloud-init.yaml.tftpl", {
    app      = filebase64("${path.module}/../../app/app.py")
    packages = ["python3-psycopg2", "python3-boto3"]
    firewall = null # the security groups of the cloud are enough
    environment = {
      CLOUD           = "AWS"
      PASSWORD_SOURCE = "aws"
      AWS_REGION      = var.region
      SECRET_ID       = aws_db_instance.this.master_user_secret[0].secret_arn
      DB_HOST         = aws_db_instance.this.address
      DB_NAME         = aws_db_instance.this.db_name
      DB_USER         = aws_db_instance.this.username
    }
  }))

  vpc_security_group_ids = [aws_security_group.app.id]

  iam_instance_profile {
    arn = aws_iam_instance_profile.app.arn
  }

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  block_device_mappings {
    device_name = "/dev/sda1"

    ebs {
      encrypted   = true
      volume_type = "gp3"
      volume_size = 8
    }
  }
}

resource "aws_autoscaling_group" "app" {
  name                      = var.project_name
  min_size                  = var.server_count
  max_size                  = var.server_count + 1
  desired_capacity          = var.server_count
  vpc_zone_identifier       = aws_subnet.app[*].id
  target_group_arns         = [aws_lb_target_group.app.arn]
  health_check_type         = "ELB"
  health_check_grace_period = 300

  launch_template {
    id      = aws_launch_template.app.id
    version = aws_launch_template.app.latest_version
  }

  instance_refresh {
    strategy = "Rolling"
  }

  tag {
    key                 = "Name"
    value               = "${var.project_name}-app"
    propagate_at_launch = true
  }

  # The servers install packages at boot, so the NAT route must exist first.
  depends_on = [aws_route_table_association.app, aws_iam_role_policy.read_secret]
}

resource "aws_iam_role" "app" {
  name                 = "${var.project_name}-app"
  permissions_boundary = var.permissions_boundary

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "read_secret" {
  name = "read-database-secret"
  role = aws_iam_role.app.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "secretsmanager:GetSecretValue"
      Resource = aws_db_instance.this.master_user_secret[0].secret_arn
    }]
  })
}

# Session Manager replaces SSH: no open port, no key.
resource "aws_iam_role_policy_attachment" "session_manager" {
  role       = aws_iam_role.app.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "app" {
  name = "${var.project_name}-app"
  role = aws_iam_role.app.name
}

# ---------- Database

resource "aws_db_subnet_group" "this" {
  name       = var.project_name
  subnet_ids = aws_subnet.database[*].id
}

# Without this, RDS creates the log group itself: it never expires, and stays after terraform destroy.
resource "aws_cloudwatch_log_group" "database" {
  name              = "/aws/rds/instance/${var.project_name}/postgresql"
  retention_in_days = 365
}

resource "aws_db_instance" "this" {
  identifier     = var.project_name
  engine         = "postgres"
  engine_version = "17"
  instance_class = "db.t4g.micro"

  allocated_storage = 20
  storage_type      = "gp3"
  storage_encrypted = true

  db_name  = "app"
  username = "app"

  # AWS creates the password in Secrets Manager and rotates it: it is never in the Terraform state.
  manage_master_user_password = true

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.database.id]
  publicly_accessible    = false

  backup_retention_period         = var.backup_retention_days
  auto_minor_version_upgrade      = true
  copy_tags_to_snapshot           = true
  enabled_cloudwatch_logs_exports = ["postgresql"]
  deletion_protection             = var.protect_database
  skip_final_snapshot             = !var.protect_database
  final_snapshot_identifier       = var.protect_database ? "${var.project_name}-final" : null

  depends_on = [aws_cloudwatch_log_group.database]
}
