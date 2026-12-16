# Runs against a mocked OpenStack: no account, no cost.

mock_provider "openstack" {
  mock_resource "openstack_networking_port_v2" {
    defaults = { all_fixed_ips = ["10.30.10.5"] }
  }
  mock_resource "openstack_networking_floatingip_v2" {
    defaults = { address = "203.0.113.10" }
  }
  mock_resource "openstack_blockstorage_volume_v3" {
    defaults = { id = "11111111-2222-3333-4444-555555555555" }
  }
}

run "database_is_private" {
  assert {
    condition     = openstack_networking_secgroup_rule_v2.database.remote_group_id == openstack_networking_secgroup_v2.app.id
    error_message = "Only the application servers may reach the database."
  }

  assert {
    condition     = openstack_networking_floatingip_v2.load_balancer.port_id == openstack_lb_loadbalancer_v2.this.vip_port_id
    error_message = "Only the load balancer may have a public address."
  }
}

run "cloud_init_is_valid" {
  assert {
    condition     = can(yamldecode(openstack_compute_instance_v2.app[0].user_data).write_files[0].content)
    error_message = "The cloud-init file of the servers must be valid YAML."
  }

  assert {
    condition = strcontains(
      yamldecode(openstack_compute_instance_v2.database.user_data).write_files[0].content,
      "'*11111111-2222-3333-4*'"
    )
    error_message = "The database must look for its own volume."
  }
}

run "server_count" {
  variables {
    server_count = 3
  }

  assert {
    condition     = length(openstack_compute_instance_v2.app) == 3 && length(openstack_lb_member_v2.app) == 3
    error_message = "Every server must be in the load balancer."
  }
}
