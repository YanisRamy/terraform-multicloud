# Runs against a mocked AWS: no account, no cost.

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-west-3a", "eu-west-3b", "eu-west-3c"] }
  }
  mock_resource "aws_lb" {
    defaults = {
      arn      = "arn:aws:elasticloadbalancing:eu-west-3:111122223333:loadbalancer/app/mock/0123456789abcdef"
      dns_name = "mock.eu-west-3.elb.amazonaws.com"
    }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-west-3:111122223333:targetgroup/mock/0123456789abcdef" }
  }
  mock_resource "aws_iam_instance_profile" {
    defaults = { arn = "arn:aws:iam::111122223333:instance-profile/mock" }
  }
  mock_resource "aws_launch_template" {
    defaults = { id = "lt-0123456789abcdef0", latest_version = 1 }
  }
  mock_resource "aws_db_instance" {
    defaults = {
      address            = "mock.rds.amazonaws.com"
      master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:eu-west-3:111122223333:secret:mock" }]
    }
  }
}

run "database_is_private" {
  assert {
    condition     = !aws_db_instance.this.publicly_accessible && aws_db_instance.this.storage_encrypted
    error_message = "The database must be private and encrypted."
  }

  assert {
    condition     = aws_vpc_security_group_ingress_rule.database.referenced_security_group_id == aws_security_group.app.id
    error_message = "Only the application servers may reach the database."
  }

  assert {
    condition     = aws_db_instance.this.manage_master_user_password && aws_db_instance.this.password == null
    error_message = "The password must stay in Secrets Manager."
  }
}

run "servers_are_private" {
  assert {
    condition     = toset(aws_autoscaling_group.app.vpc_zone_identifier) == toset(aws_subnet.app[*].id)
    error_message = "The servers must run in the private subnets."
  }

  assert {
    condition     = aws_launch_template.app.metadata_options[0].http_tokens == "required"
    error_message = "IMDSv2 must be required."
  }

  assert {
    condition     = can(yamldecode(base64decode(aws_launch_template.app.user_data)).write_files[0].content)
    error_message = "The cloud-init file must be valid YAML."
  }
}

run "https_when_a_certificate_is_given" {
  variables {
    certificate_arn = "arn:aws:acm:eu-west-3:111122223333:certificate/11111111-2222-3333-4444-555555555555"
  }

  assert {
    condition     = aws_lb_listener.http.default_action[0].type == "redirect" && length(aws_lb_listener.https) == 1
    error_message = "HTTP must redirect to HTTPS."
  }
}

run "rejects_bad_name" {
  command = plan

  variables {
    project_name = "Bad_Name"
  }

  expect_failures = [var.project_name]
}
