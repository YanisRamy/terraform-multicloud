output "url" {
  description = "Address of the application. With a certificate, point your domain name to it"
  value       = "${var.certificate_arn == null ? "http" : "https"}://${aws_lb.this.dns_name}"
}

output "database_host" {
  description = "Private address of the database"
  value       = aws_db_instance.this.address
}
