data "openstack_networking_network_v2" "external" {
  name     = var.external_network
  external = true
}

resource "openstack_networking_network_v2" "this" {
  name = var.project_name
}

resource "openstack_networking_subnet_v2" "app" {
  name            = "${var.project_name}-app"
  network_id      = openstack_networking_network_v2.this.id
  cidr            = "10.30.10.0/24"
  dns_nameservers = ["9.9.9.9", "1.1.1.1"]
}

# The router gives the servers outbound access. They have no public address.
resource "openstack_networking_router_v2" "this" {
  name                = var.project_name
  external_network_id = data.openstack_networking_network_v2.external.id
}

resource "openstack_networking_router_interface_v2" "app" {
  router_id = openstack_networking_router_v2.this.id
  subnet_id = openstack_networking_subnet_v2.app.id
}

resource "openstack_networking_secgroup_v2" "app" {
  name        = "${var.project_name}-app"
  description = "Application servers"
}

resource "openstack_networking_secgroup_v2" "database" {
  name        = "${var.project_name}-database"
  description = "PostgreSQL, from the application servers only"
}

# The load balancer has an address in this subnet.
resource "openstack_networking_secgroup_rule_v2" "app" {
  security_group_id = openstack_networking_secgroup_v2.app.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  port_range_min    = 8080
  port_range_max    = 8080
  remote_ip_prefix  = openstack_networking_subnet_v2.app.cidr
}

resource "openstack_networking_secgroup_rule_v2" "database" {
  security_group_id = openstack_networking_secgroup_v2.database.id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  port_range_min    = 5432
  port_range_max    = 5432
  remote_group_id   = openstack_networking_secgroup_v2.app.id
}

resource "openstack_networking_port_v2" "app" {
  count = var.server_count

  name               = "${var.project_name}-app-${count.index}"
  network_id         = openstack_networking_network_v2.this.id
  security_group_ids = [openstack_networking_secgroup_v2.app.id]

  fixed_ip {
    subnet_id = openstack_networking_subnet_v2.app.id
  }
}

resource "openstack_networking_port_v2" "database" {
  name               = "${var.project_name}-database"
  network_id         = openstack_networking_network_v2.this.id
  security_group_ids = [openstack_networking_secgroup_v2.database.id]

  fixed_ip {
    subnet_id = openstack_networking_subnet_v2.app.id
  }
}
