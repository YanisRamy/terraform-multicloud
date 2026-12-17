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

variable "cloud" {
  description = "Name of the cloud in clouds.yaml"
  type        = string
  default     = "ovh"
}

variable "external_network" {
  description = "Network that provides the public addresses (Ext-Net at OVHcloud)"
  type        = string
  default     = "Ext-Net"
}

variable "image" {
  description = "Ubuntu image"
  type        = string
  default     = "Ubuntu 24.04"
}

variable "flavor" {
  description = "Size of the servers"
  type        = string
  default     = "d2-2"
}

variable "load_balancer_flavor" {
  description = "Size of the load balancer"
  type        = string
  default     = "small"
}

variable "use_security_groups" {
  description = "Create security groups in addition to the firewall of each server. Set to false if your quota is zero"
  type        = bool
  default     = true
}
