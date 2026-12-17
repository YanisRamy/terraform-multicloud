# Lets GitHub Actions deploy the Azure stack without any stored password.

data "azurerm_client_config" "current" {}

locals {
  subscription = "/subscriptions/${var.subscription_id}"

  # Key Vault Secrets Officer and Key Vault Secrets User
  grantable_roles = "b86a8fe4-44ce-4948-aee5-eccb2c155cd7, 4633458b-17de-408a-b874-0445c86b69e6"
}

resource "azurerm_resource_group" "this" {
  name     = "${var.project_name}-deploy"
  location = var.location
}

resource "azurerm_user_assigned_identity" "github" {
  name                = "github-${var.project_name}-deploy"
  resource_group_name = azurerm_resource_group.this.name
  location            = var.location
}

# Exact match: another repository, branch workflow or pull request gets nothing.
resource "azurerm_federated_identity_credential" "github" {
  name                      = "github"
  user_assigned_identity_id = azurerm_user_assigned_identity.github.id
  issuer                    = "https://token.actions.githubusercontent.com"
  audience                  = ["api://AzureADTokenExchange"]
  subject                   = "repo:${var.github_repository}:environment:${var.github_environment}"
}

resource "azurerm_role_assignment" "contributor" {
  scope                = local.subscription
  role_definition_name = "Contributor"
  principal_id         = azurerm_user_assigned_identity.github.principal_id
  principal_type       = "ServicePrincipal"
}

# The stack gives its servers the right to read the password. This identity can grant only the two
# Key Vault roles: without the condition, it could make itself owner of the subscription.
resource "azurerm_role_assignment" "grant_key_vault_roles" {
  scope                = local.subscription
  role_definition_name = "Role Based Access Control Administrator"
  principal_id         = azurerm_user_assigned_identity.github.principal_id
  principal_type       = "ServicePrincipal"
  condition_version    = "2.0"

  condition = <<-EOT
    (
      (!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'}))
      OR
      (@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {${local.grantable_roles}})
    )
    AND
    (
      (!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'}))
      OR
      (@Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {${local.grantable_roles}})
    )
  EOT
}

# ---------- Terraform state

resource "random_string" "state" {
  length  = 8
  special = false
  upper   = false
}

resource "azurerm_storage_account" "state" {
  name                            = "tfstate${random_string.state.result}"
  resource_group_name             = azurerm_resource_group.this.name
  location                        = var.location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  min_tls_version                 = "TLS1_2"
  shared_access_key_enabled       = false # Entra ID only: no key that could leak
  allow_nested_items_to_be_public = false

  blob_properties {
    versioning_enabled = true

    delete_retention_policy {
      days = 30
    }
  }
}

resource "azurerm_storage_container" "state" {
  name               = "tfstate"
  storage_account_id = azurerm_storage_account.state.id
}

resource "azurerm_role_assignment" "state" {
  scope                = azurerm_storage_account.state.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.github.principal_id
  principal_type       = "ServicePrincipal"
}
