variable "project_name" {
  description = "Prefix for resource names"
  type        = string
  default     = "multicloud"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,13}[a-z0-9]$", var.project_name))
    error_message = "project_name must be 3-15 characters: lowercase letters, digits and hyphens, starting with a letter."
  }
}

variable "server_count" {
  description = "Number of application servers"
  type        = number
  default     = 2

  validation {
    condition     = var.server_count >= 1 && var.server_count <= 10
    error_message = "server_count must be between 1 and 10."
  }
}

variable "region" {
  description = "AWS region"
  type        = string
  default     = "eu-west-3"
}

variable "instance_type" {
  description = "EC2 instance type (x86)"
  type        = string
  default     = "t3.micro"
}

variable "certificate_arn" {
  description = "ACM certificate for HTTPS. Null serves plain HTTP, for demos only"
  type        = string
  default     = null
}

variable "backup_retention_days" {
  description = "Days to keep the database backups"
  type        = number
  default     = 7
}

variable "protect_database" {
  description = "Refuse to delete the database, and take a final snapshot. Set to false for a demo"
  type        = bool
  default     = true
}

variable "permissions_boundary" {
  description = "ARN of the policy that limits the role of the servers. Required when GitHub Actions deploys"
  type        = string
  default     = null
}
