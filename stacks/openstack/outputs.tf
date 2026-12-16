output "url" {
  description = "Address of the application"
  value       = "http://${openstack_networking_floatingip_v2.load_balancer.address}"
}

output "database_host" {
  description = "Private address of the database"
  value       = openstack_networking_port_v2.database.all_fixed_ips[0]
}
