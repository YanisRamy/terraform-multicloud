# ---------- Load balancer (Octavia)

data "openstack_lb_flavor_v2" "this" {
  name = var.load_balancer_flavor
}

resource "openstack_lb_loadbalancer_v2" "this" {
  name          = var.project_name
  vip_subnet_id = openstack_networking_subnet_v2.this["app"].id
  flavor_id     = data.openstack_lb_flavor_v2.this.id
}

resource "openstack_networking_floatingip_v2" "load_balancer" {
  pool    = var.external_network
  port_id = openstack_lb_loadbalancer_v2.this.vip_port_id

  depends_on = [openstack_networking_router_interface_v2.this]
}

resource "openstack_lb_listener_v2" "http" {
  name            = "http"
  loadbalancer_id = openstack_lb_loadbalancer_v2.this.id
  protocol        = "HTTP"
  protocol_port   = 80
}

resource "openstack_lb_pool_v2" "app" {
  name        = "app"
  listener_id = openstack_lb_listener_v2.http.id
  protocol    = "HTTP"
  lb_method   = "ROUND_ROBIN"
}

resource "openstack_lb_monitor_v2" "health" {
  name        = "health"
  pool_id     = openstack_lb_pool_v2.app.id
  type        = "HTTP"
  url_path    = "/health"
  delay       = 10
  timeout     = 5
  max_retries = 3
}

resource "openstack_lb_member_v2" "app" {
  count = var.server_count

  pool_id       = openstack_lb_pool_v2.app.id
  subnet_id     = openstack_networking_subnet_v2.this["app"].id
  address       = openstack_networking_port_v2.app[count.index].all_fixed_ips[0]
  protocol_port = 8080
}

# ---------- Application servers (Nova)

resource "openstack_compute_servergroup_v2" "app" {
  name     = "${var.project_name}-app"
  policies = ["soft-anti-affinity"] # on different hosts when possible
}

resource "openstack_compute_instance_v2" "app" {
  count = var.server_count

  name        = "${var.project_name}-app-${count.index}"
  image_name  = var.image
  flavor_name = var.flavor

  user_data = templatefile("${path.module}/../../app/cloud-init.yaml.tftpl", {
    app      = filebase64("${path.module}/../../app/app.py")
    packages = ["python3-psycopg2"]
    firewall = templatefile("${path.module}/firewall.nft.tftpl", { source = local.networks.app, port = 8080 })
    environment = {
      CLOUD           = "OpenStack"
      PASSWORD_SOURCE = "env"
      DB_PASSWORD     = random_password.database.result
      DB_HOST         = openstack_networking_port_v2.database.all_fixed_ips[0]
      DB_NAME         = "app"
      DB_USER         = "app"
    }
  })

  network {
    port = openstack_networking_port_v2.app[count.index].id
  }

  scheduler_hints {
    group = openstack_compute_servergroup_v2.app.id
  }

  # The servers install packages at boot, so outbound access must exist first.
  depends_on = [openstack_networking_router_interface_v2.this]
}

# ---------- Database: PostgreSQL on a server, data on a separate volume (Cinder)

# Unlike on AWS and Azure, this password is in the Terraform state and the server's user data: see the README.
resource "random_password" "database" {
  length  = 32
  special = false
}

resource "openstack_blockstorage_volume_v3" "database" {
  name = "${var.project_name}-database"
  size = 10
}

resource "openstack_compute_instance_v2" "database" {
  name        = "${var.project_name}-database"
  image_name  = var.image
  flavor_name = var.flavor

  user_data = templatefile("${path.module}/database.yaml.tftpl", {
    # The disk name contains the start of the volume ID, whatever the disk driver.
    volume   = substr(openstack_blockstorage_volume_v3.database.id, 0, 20)
    password = random_password.database.result
    network  = local.networks.app
    firewall = templatefile("${path.module}/firewall.nft.tftpl", { source = local.networks.app, port = 5432 })
  })

  network {
    port = openstack_networking_port_v2.database.id
  }

  depends_on = [openstack_networking_router_interface_v2.this]
}

resource "openstack_compute_volume_attach_v2" "database" {
  instance_id = openstack_compute_instance_v2.database.id
  volume_id   = openstack_blockstorage_volume_v3.database.id
}
