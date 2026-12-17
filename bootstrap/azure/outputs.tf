output "github_variables" {
  description = "Variables to create in the GitHub environment. None of them is secret"
  value = {
    AZURE_CLIENT_ID       = azurerm_user_assigned_identity.github.client_id
    AZURE_TENANT_ID       = data.azurerm_client_config.current.tenant_id
    AZURE_SUBSCRIPTION_ID = var.subscription_id
    AZURE_STATE_ACCOUNT   = azurerm_storage_account.state.name
    AZURE_LOCATION        = var.location
  }
}
