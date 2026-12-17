mock_provider "random" {
  mock_resource "random_string" {
    defaults = { result = "abcd1234" }
  }
}

mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = { tenant_id = "11111111-2222-3333-4444-555555555555" }
  }
  mock_resource "azurerm_user_assigned_identity" {
    defaults = {
      id           = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/mock/providers/Microsoft.ManagedIdentity/userAssignedIdentities/mock"
      principal_id = "11111111-2222-3333-4444-555555555555"
    }
  }
  mock_resource "azurerm_storage_account" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/mock/providers/Microsoft.Storage/storageAccounts/mock" }
  }
}

variables {
  subscription_id   = "00000000-0000-0000-0000-000000000000"
  github_repository = "YanisRamy/terraform-multicloud"
}

run "only_this_repository_can_deploy" {
  assert {
    condition     = azurerm_federated_identity_credential.github.subject == "repo:YanisRamy/terraform-multicloud:environment:production"
    error_message = "The identity must be limited to one repository and one environment."
  }
}

run "no_way_to_become_owner" {
  assert {
    condition = alltrue([
      for guid in regexall("[0-9a-f]{8}-[0-9a-f-]{27}", azurerm_role_assignment.grant_key_vault_roles.condition) :
      contains(["b86a8fe4-44ce-4948-aee5-eccb2c155cd7", "4633458b-17de-408a-b874-0445c86b69e6"], guid)
    ]) && length(regexall("GuidEquals", azurerm_role_assignment.grant_key_vault_roles.condition)) == 2
    error_message = "The identity may grant the two Key Vault roles only."
  }

  assert {
    condition     = !azurerm_storage_account.state.shared_access_key_enabled
    error_message = "The state must not be readable with a key."
  }
}
