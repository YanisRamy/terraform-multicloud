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

variable "subscription_id" {
  description = "Azure subscription ID"
  type        = string
}

variable "location" {
  description = "Azure region"
  type        = string
  default     = "francecentral"
}

variable "vm_size" {
  description = "Size of the application servers (x86)"
  type        = string
  default     = "Standard_B2ats_v2"
}

variable "admin_ssh_public_key" {
  description = "SSH public key. Azure requires one, but no network rule allows SSH"
  type        = string
}

variable "database_size" {
  description = "Size of the database. Azure can run out of a size in a region: change it, or the location"
  type        = string
  default     = "B_Standard_B1ms"
}
