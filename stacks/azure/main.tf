# ---------- Load balancer

resource "azurerm_public_ip" "load_balancer" {
  name                = "${var.project_name}-web"
  domain_name_label   = "${var.project_name}-${random_string.suffix.result}"
  resource_group_name = azurerm_resource_group.this.name
  location            = var.location
  allocation_method   = "Static"
  sku                 = "Standard"
  tags                = local.tags
}

resource "azurerm_lb" "this" {
  name                = var.project_name
  resource_group_name = azurerm_resource_group.this.name
  location            = var.location
  sku                 = "Standard"
  tags                = local.tags

  frontend_ip_configuration {
    name                 = "web"
    public_ip_address_id = azurerm_public_ip.load_balancer.id
  }
}

resource "azurerm_lb_backend_address_pool" "app" {
  name            = "app"
  loadbalancer_id = azurerm_lb.this.id
}

resource "azurerm_lb_probe" "health" {
  name            = "health"
  loadbalancer_id = azurerm_lb.this.id
  protocol        = "Http"
  port            = 8080
  request_path    = "/health"
}

# This load balancer works at the TCP level and cannot end HTTPS connections: see the README.
resource "azurerm_lb_rule" "http" {
  name                           = "http"
  loadbalancer_id                = azurerm_lb.this.id
  protocol                       = "Tcp"
  frontend_port                  = 80
  backend_port                   = 8080
  frontend_ip_configuration_name = "web"
  backend_address_pool_ids       = [azurerm_lb_backend_address_pool.app.id]
  probe_id                       = azurerm_lb_probe.health.id
  disable_outbound_snat          = true
}

# ---------- Application servers

resource "azurerm_user_assigned_identity" "app" {
  name                = "${var.project_name}-app"
  resource_group_name = azurerm_resource_group.this.name
  location            = var.location
  tags                = local.tags
}

resource "azurerm_linux_virtual_machine_scale_set" "app" {
  name                            = "${var.project_name}-app"
  resource_group_name             = azurerm_resource_group.this.name
  location                        = var.location
  sku                             = var.vm_size
  instances                       = var.server_count
  admin_username                  = "ubuntu"
  disable_password_authentication = true
  health_probe_id                 = azurerm_lb_probe.health.id
  upgrade_mode                    = "Automatic"
  tags                            = local.tags

  custom_data = base64encode(templatefile("${path.module}/../../app/cloud-init.yaml.tftpl", {
    app      = filebase64("${path.module}/../../app/app.py")
    packages = ["python3-psycopg2"]
    firewall = null # the security groups of the cloud are enough
    environment = {
      CLOUD           = "Azure"
      PASSWORD_SOURCE = "azure"
      SECRET_ID       = azurerm_key_vault_secret.database.versionless_id
      DB_HOST         = azurerm_postgresql_flexible_server.this.fqdn
      DB_NAME         = azurerm_postgresql_flexible_server_database.app.name
      DB_USER         = azurerm_postgresql_flexible_server.this.administrator_login
    }
  }))

  admin_ssh_key {
    username   = "ubuntu"
    public_key = var.admin_ssh_public_key
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.app.id]
  }

  source_image_reference {
    publisher = "Canonical"
    offer     = "ubuntu-24_04-lts"
    sku       = "server"
    version   = "latest"
  }

  os_disk {
    caching              = "ReadWrite"
    storage_account_type = "StandardSSD_LRS"
  }

  network_interface {
    name    = "app"
    primary = true

    ip_configuration {
      name                                   = "app"
      primary                                = true
      subnet_id                              = azurerm_subnet.app.id
      load_balancer_backend_address_pool_ids = [azurerm_lb_backend_address_pool.app.id]
    }
  }

  # The servers install packages at boot, so outbound access must exist first.
  depends_on = [
    azurerm_lb_rule.http,
    azurerm_role_assignment.app_reads_secret,
    azurerm_subnet_nat_gateway_association.app,
    azurerm_subnet_network_security_group_association.app,
  ]
}

# ---------- Database password: generated in memory, written to Key Vault and PostgreSQL, never in the state

ephemeral "random_password" "database" {
  length  = 32
  special = false
}

data "azurerm_client_config" "current" {}

# These names must be unique across Azure.
resource "random_string" "suffix" {
  length  = 6
  special = false
  upper   = false
}

resource "azurerm_key_vault" "this" {
  name                       = "${var.project_name}-${random_string.suffix.result}"
  resource_group_name        = azurerm_resource_group.this.name
  location                   = var.location
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  rbac_authorization_enabled = true
  purge_protection_enabled   = true
  soft_delete_retention_days = 7
  tags                       = local.tags
}

resource "azurerm_role_assignment" "terraform_writes_secret" {
  scope                = azurerm_key_vault.this.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = data.azurerm_client_config.current.object_id
}

resource "azurerm_role_assignment" "app_reads_secret" {
  scope                = azurerm_key_vault.this.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
  principal_type       = "ServicePrincipal"
}

# Azure needs a moment to apply a new role.
resource "time_sleep" "role_propagation" {
  create_duration = "60s"
  depends_on      = [azurerm_role_assignment.terraform_writes_secret]
}

resource "azurerm_key_vault_secret" "database" {
  name             = "database-password"
  key_vault_id     = azurerm_key_vault.this.id
  value_wo         = ephemeral.random_password.database.result
  value_wo_version = 1
  content_type     = "password"
  depends_on       = [time_sleep.role_propagation]
}

# ---------- Database

resource "azurerm_private_dns_zone" "database" {
  name                = "${var.project_name}.private.postgres.database.azure.com"
  resource_group_name = azurerm_resource_group.this.name
  tags                = local.tags
}

resource "azurerm_private_dns_zone_virtual_network_link" "database" {
  name                  = "database"
  resource_group_name   = azurerm_resource_group.this.name
  private_dns_zone_name = azurerm_private_dns_zone.database.name
  virtual_network_id    = azurerm_virtual_network.this.id
}

resource "azurerm_postgresql_flexible_server" "this" {
  name                          = "${var.project_name}-${random_string.suffix.result}"
  resource_group_name           = azurerm_resource_group.this.name
  location                      = var.location
  version                       = "17"
  sku_name                      = var.database_size
  storage_mb                    = 32768
  backup_retention_days         = 7
  public_network_access_enabled = false
  delegated_subnet_id           = azurerm_subnet.database.id
  private_dns_zone_id           = azurerm_private_dns_zone.database.id
  tags                          = local.tags

  administrator_login               = "app"
  administrator_password_wo         = ephemeral.random_password.database.result
  administrator_password_wo_version = 1

  depends_on = [
    azurerm_private_dns_zone_virtual_network_link.database,
    azurerm_subnet_network_security_group_association.database,
  ]

  lifecycle {
    ignore_changes = [zone] # chosen by Azure
  }
}

resource "azurerm_postgresql_flexible_server_database" "app" {
  name      = "app"
  server_id = azurerm_postgresql_flexible_server.this.id
}
