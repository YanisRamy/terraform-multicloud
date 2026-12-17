variable "project_name" {
  description = "Same value as in the stack"
  type        = string
  default     = "multicloud"
}

variable "github_repository" {
  description = "Repository allowed to deploy, as owner/name"
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$", var.github_repository))
    error_message = "github_repository must look like owner/name, without wildcard."
  }
}

variable "github_environment" {
  description = "GitHub environment allowed to deploy. Add required reviewers to it"
  type        = string
  default     = "production"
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
