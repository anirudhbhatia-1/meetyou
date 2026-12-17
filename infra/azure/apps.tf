# The subscription (Azure for Students) allows one Container Apps environment per region, and the
# Central India slot is held by another project's environment. MeetYou's apps and jobs live in
# that environment but in their own resource group (Anirudh, 2026-11-13; ADR-0012 §2.4). An
# environment created by azurerm without a mode comes up as Express, which cannot run jobs.
data "azurerm_container_app_environment" "main" {
  name                = var.container_app_environment_name
  resource_group_name = var.container_app_environment_resource_group
}

locals {
  registry = azurerm_container_registry.main.login_server
  # An app's public host is <name>.<environment default domain>, known before the app exists.
  # That breaks the API ⇄ web cycle (each needs the other's URL).
  app_name = {
    api     = "${local.prefix}-api"
    gateway = "${local.prefix}-gateway"
    web     = "${local.prefix}-web"
    worker  = "${local.prefix}-worker"
  }
  fqdn = { for k, v in local.app_name : k => "${v}.${data.azurerm_container_app_environment.main.default_domain}" }

  gemini_env = {
    LLM_PROVIDER              = "gemini"
    GEMINI_FREE_TIER_ACCEPTED = tostring(var.gemini_free_tier)
  }
  gemini_staging_env = var.gemini_free_tier ? { GEMINI_FREE_TIER_ON_STAGING = "true" } : {}

  # Every backend process: environment, listener, managed identity and recordings.
  common_env = {
    APP_ENV                 = var.environment
    PORT                    = "8080"
    HOST                    = "0.0.0.0"
    PG_POOL_MAX             = "3"
    AZURE_CLIENT_ID         = azurerm_user_assigned_identity.runtime.client_id
    AZURE_STORAGE_ACCOUNT   = azurerm_storage_account.recordings.name
    AZURE_STORAGE_CONTAINER = azurerm_storage_container.recordings.name
  }

  # env name => Key Vault secret name, per app.
  otel_secrets = var.otel_exporter_otlp_headers_secret ? tomap({ OTEL_EXPORTER_OTLP_HEADERS = "otel-traces-headers" }) : tomap({})
  app_secrets = {
    api     = merge({ DATABASE_URL = "database-url", REDIS_URL = "redis-url", AUTH_SIGNING_JWKS = "auth-signing-jwks", GOOGLE_CLIENT_SECRET = "google-client-secret", GEMINI_API_KEY = "gemini-api-key", CALENDAR_TOKEN_KEYS = "calendar-token-keys" }, local.otel_secrets)
    gateway = merge({ DATABASE_URL = "database-url", REDIS_URL = "redis-url", DEEPGRAM_API_KEY = "deepgram-api-key" }, local.otel_secrets)
    worker  = merge({ DATABASE_URL = "database-url", DEEPGRAM_API_KEY = "deepgram-api-key", GEMINI_API_KEY = "gemini-api-key", GOOGLE_CLIENT_SECRET = "google-client-secret", CALENDAR_TOKEN_KEYS = "calendar-token-keys" }, local.otel_secrets)
  }

  otel_env = var.otel_exporter_otlp_traces_endpoint != "" ? tomap({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = var.otel_exporter_otlp_traces_endpoint }) : tomap({})

  app_env = {
    api = merge(local.common_env, local.gemini_env, local.gemini_staging_env, local.otel_env, {
      GOOGLE_CLIENT_ID      = var.google_client_id
      ALLOWED_REDIRECT_URIS = "https://${var.extension_id}.chromiumapp.org/oauth2,https://${local.fqdn.web}/auth/callback,https://${local.fqdn.web}/calendar/callback"
      GATEWAY_WS_URL        = "wss://${local.fqdn.gateway}/v1/stream"
    })
    gateway = merge(local.common_env, local.otel_env, {
      STT_PROVIDER      = "deepgram"
      STREAM_TOKEN_JWKS = var.stream_token_jwks
      ALLOWED_ORIGINS   = local.extension_origin
      DISPLAY_TEXT      = "as_provided"
    })
    worker = merge(local.common_env, local.gemini_env, local.gemini_staging_env, local.otel_env, {
      STT_PROVIDER        = "deepgram"
      BATCH_TRANSCRIPTION = "on"
      # ADR-0015: add caption lines where the mixed audio lost the words (overlapping speech).
      # On since 2026-12-10, with the "from captions" label in the web transcript.
      CAPTION_COMPLETENESS = "on"
      # calendar.sync refreshes Google access with the same OAuth client (ADR-0013).
      GOOGLE_CLIENT_ID = var.google_client_id
    })
  }

  # Consumption plan CPU/memory pairs. The worker runs ffmpeg (video.finalize).
  app_size = {
    # One replica each: Supabase's free session pooler allows about 15 connections (ADR-0012 §2.3).
    api = { cpu = 0.5, memory = "1Gi", min = 0, max = 1 }
    # Never scaled to zero: Azure's HTTP scaler counts a recording's WebSocket only when it
    # connects, so a gateway at min 0 was shut down about 5 minutes into a call and the rest of
    # the meeting's audio was lost (2026-12-02, KEDAScaleTargetDeactivated mid-call).
    gateway = { cpu = 0.5, memory = "1Gi", min = 1, max = 1 }
    worker  = { cpu = 1.0, memory = "2Gi", min = 1, max = 1 }
  }
}

# API, gateway and worker share one shape: identity, registry, Key Vault secrets, env.
resource "azurerm_container_app" "backend" {
  for_each = local.app_env

  name                         = local.app_name[each.key]
  container_app_environment_id = data.azurerm_container_app_environment.main.id
  resource_group_name          = azurerm_resource_group.main.name
  revision_mode                = "Single"
  # The shared environment runs workload profiles; Azure puts apps on "Consumption". Pinned so
  # plans do not try to clear it (2026-11-18).
  workload_profile_name  = "Consumption"
  max_inactive_revisions = 3

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.runtime.id]
  }

  registry {
    server   = local.registry
    identity = azurerm_user_assigned_identity.runtime.id
  }

  dynamic "secret" {
    for_each = toset(values(local.app_secrets[each.key]))
    content {
      name                = secret.value
      key_vault_secret_id = local.kv_secret_url[secret.value]
      identity            = azurerm_user_assigned_identity.runtime.id
    }
  }

  # The worker has no ingress: it only polls the queue. /healthz still answers on 8080 for the probe.
  dynamic "ingress" {
    for_each = each.key == "worker" ? [] : [1]
    content {
      external_enabled           = true
      target_port                = 8080
      transport                  = "auto" # http/1.1 upgrade carries the gateway's WebSocket
      allow_insecure_connections = false
      # Reconnects during a call land on the same gateway replica (Cloud Run had the same).
      session_affinity_enabled = each.key == "gateway"
      traffic_weight {
        latest_revision = true
        percentage      = 100
      }
    }
  }

  template {
    min_replicas = local.app_size[each.key].min
    max_replicas = local.app_size[each.key].max
    # Long video joins and open streams get time to finish on a rollout.
    termination_grace_period_seconds = each.key == "api" ? 30 : 600

    container {
      name   = each.key
      image  = "${local.registry}/${each.key}:${var.image_tag}"
      cpu    = local.app_size[each.key].cpu
      memory = local.app_size[each.key].memory

      dynamic "env" {
        for_each = local.app_env[each.key]
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = local.app_secrets[each.key]
        content {
          name        = env.key
          secret_name = env.value
        }
      }

      liveness_probe {
        transport        = "HTTP"
        port             = 8080
        path             = each.key == "api" ? "/health" : "/healthz"
        interval_seconds = 30
      }
    }
  }

  lifecycle {
    # The deploy workflow rolls new images (az containerapp update --image); Terraform owns the rest.
    ignore_changes = [template[0].container[0].image]
  }

  depends_on = [
    azurerm_role_assignment.runtime_acr_pull,
    azurerm_role_assignment.runtime_kv_secrets,
    azurerm_role_assignment.runtime_blob,
    azurerm_key_vault_secret.database_url,
    azurerm_key_vault_secret.redis_url,
  ]

  tags = local.tags
}

# The web app: static build plus a /v1 proxy to the API (web/server). No secrets.
resource "azurerm_container_app" "web" {
  name                         = local.app_name.web
  container_app_environment_id = data.azurerm_container_app_environment.main.id
  resource_group_name          = azurerm_resource_group.main.name
  revision_mode                = "Single"
  # The shared environment runs workload profiles; Azure puts apps on "Consumption". Pinned so
  # plans do not try to clear it (2026-11-18).
  workload_profile_name  = "Consumption"
  max_inactive_revisions = 3

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.runtime.id]
  }

  registry {
    server   = local.registry
    identity = azurerm_user_assigned_identity.runtime.id
  }

  ingress {
    external_enabled           = true
    target_port                = 8080
    transport                  = "auto"
    allow_insecure_connections = false
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    min_replicas = 0
    max_replicas = 2

    container {
      name   = "web"
      image  = "${local.registry}/web:${var.image_tag}"
      cpu    = 0.25
      memory = "0.5Gi"

      env {
        name  = "PORT"
        value = "8080"
      }
      env {
        name  = "HOST"
        value = "0.0.0.0"
      }
      env {
        name  = "API_URL"
        value = "https://${local.fqdn.api}"
      }
      env {
        name  = "GOOGLE_CLIENT_ID"
        value = var.google_client_id
      }
      # Absolute URLs for the link-preview tags in index.html (DESIGN §7.7).
      env {
        name  = "PUBLIC_ORIGIN"
        value = "https://${local.fqdn.web}"
      }
      # CSP media-src/connect-src for signed playback links (web/server contentSecurityPolicy).
      env {
        name  = "STORAGE_ORIGIN"
        value = trimsuffix(azurerm_storage_account.recordings.primary_blob_endpoint, "/")
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].container[0].image]
  }

  depends_on = [azurerm_role_assignment.runtime_acr_pull]

  tags = local.tags
}
