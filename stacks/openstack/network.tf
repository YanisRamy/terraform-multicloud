data "openstack_networking_network_v2" "external" {
  name     = var.external_network
  external = true
}

locals {
  # Two networks, so that the database can tell the application servers by their address.
  # Neutron stops a server from using the address of another one.
  networks = {
    app      = "10.30.10.0/24"
    database = "10.30.20.0/24"
  }
}

resource "openstack_networking_network_v2" "this" {
  for_each = local.networks

  name = "${var.project_name}-${each.key}"
}

resource "openstack_networking_subnet_v2" "this" {
  for_each = local.networks

  name            = "${var.project_name}-${each.key}"
  network_id      = openstack_networking_network_v2.this[each.key].id
  cidr            = each.value
  dns_nameservers = ["9.9.9.9", "1.1.1.1"]
}

# The router gives the servers outbound access. They have no public address.
resource "openstack_networking_router_v2" "this" {
  name                = var.project_name
  external_network_id = data.openstack_networking_network_v2.external.id
}

resource "openstack_networking_router_interface_v2" "this" {
  for_each = local.networks

  router_id = openstack_networking_router_v2.this.id
  subnet_id = openstack_networking_subnet_v2.this[each.key].id
}

# ---------- Security groups
# They are the first protection, outside the servers. Some providers give new accounts a quota of zero:
# the firewall of each server (firewall.nft.tftpl), which is always on, then protects it alone.

resource "openstack_networking_secgroup_v2" "app" {
  count = var.use_security_groups ? 1 : 0

  name        = "${var.project_name}-app"
  description = "Application servers"
}

resource "openstack_networking_secgroup_v2" "database" {
  count = var.use_security_groups ? 1 : 0

  name        = "${var.project_name}-database"
  description = "PostgreSQL, from the application servers only"
}

# The load balancer has an address in this subnet.
resource "openstack_networking_secgroup_rule_v2" "app" {
  count = var.use_security_groups ? 1 : 0

  security_group_id = openstack_networking_secgroup_v2.app[0].id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  port_range_min    = 8080
  port_range_max    = 8080
  remote_ip_prefix  = local.networks.app
}

resource "openstack_networking_secgroup_rule_v2" "database" {
  count = var.use_security_groups ? 1 : 0

  security_group_id = openstack_networking_secgroup_v2.database[0].id
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  port_range_min    = 5432
  port_range_max    = 5432
  remote_group_id   = openstack_networking_secgroup_v2.app[0].id
}

# ---------- Ports. Without security groups of the project, OpenStack attaches its default group.

resource "openstack_networking_port_v2" "app" {
  count = var.server_count

  name               = "${var.project_name}-app-${count.index}"
  network_id         = openstack_networking_network_v2.this["app"].id
  security_group_ids = var.use_security_groups ? [openstack_networking_secgroup_v2.app[0].id] : null

  fixed_ip {
    subnet_id = openstack_networking_subnet_v2.this["app"].id
  }
}

resource "openstack_networking_port_v2" "database" {
  name               = "${var.project_name}-database"
  network_id         = openstack_networking_network_v2.this["database"].id
  security_group_ids = var.use_security_groups ? [openstack_networking_secgroup_v2.database[0].id] : null

  fixed_ip {
    subnet_id = openstack_networking_subnet_v2.this["database"].id
  }
}
