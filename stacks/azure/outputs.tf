output "url" {
  description = "Address of the application"
  value       = "http://${azurerm_public_ip.load_balancer.fqdn}"
}

output "database_host" {
  description = "Private address of the database"
  value       = azurerm_postgresql_flexible_server.this.fqdn
}
