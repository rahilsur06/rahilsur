terraform {
  required_version = ">= 1.6.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

# -----------------------------------------------------------------------------
# Variables (Single-Tenant Dedicated Enterprise Deployment)
# -----------------------------------------------------------------------------

variable "project_id" {
  description = "GCP project hosting this isolated single-tenant Info Cloud instance."
  type        = string
}

variable "region" {
  description = "Primary GCP region (e.g. us-central1, europe-west1)."
  type        = string
  default     = "us-central1"
}

variable "tenant_id" {
  description = "Short DNS-safe tenant slug (e.g. meridian-prod)."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9-]+$", var.tenant_id))
    error_message = "tenant_id must contain only lowercase letters, numbers, and hyphens."
  }
}

variable "environment" {
  description = "Deployment environment label (prod, staging, uat)."
  type        = string
  default     = "prod"
}

variable "container_image" {
  description = "Immutable container image URI built with PRISMA_SCHEMA=prisma/schema.postgres.prisma."
  type        = string
}

variable "vpc_subnet_cidr" {
  description = "Primary CIDR range for the single-tenant VPC subnet."
  type        = string
  default     = "10.40.0.0/20"
}

variable "vpc_connector_cidr" {
  description = "CIDR /28 range reserved for Serverless VPC Access."
  type        = string
  default     = "10.40.16.0/28"
}

variable "db_tier" {
  description = "Cloud SQL PostgreSQL 16 machine tier."
  type        = string
  default     = "db-custom-2-7680"
}

variable "db_availability_type" {
  description = "REGIONAL for HA failover or ZONAL for non-prod."
  type        = string
  default     = "REGIONAL"
}

variable "enable_deletion_protection" {
  description = "Protect managed PostgreSQL instance from accidental deletion."
  type        = bool
  default     = true
}

variable "min_instances" {
  description = "Minimum warm Cloud Run container instances."
  type        = number
  default     = 1
}

variable "max_instances" {
  description = "Maximum Cloud Run autoscaling container instances."
  type        = number
  default     = 10
}

variable "oidc_issuer" {
  description = "Enterprise IdP OIDC issuer URL (Okta, Microsoft Entra ID)."
  type        = string
  default     = ""
}

variable "oidc_client_id" {
  description = "Enterprise IdP OIDC client ID."
  type        = string
  default     = ""
}

variable "oidc_redirect_uri" {
  description = "OIDC callback URI registered on the enterprise IdP."
  type        = string
  default     = ""
}

locals {
  name_prefix = "infocloud-${var.tenant_id}"
  common_labels = {
    application = "info-cloud"
    tenant      = var.tenant_id
    environment = var.environment
    managed_by  = "terraform"
  }
}

# -----------------------------------------------------------------------------
# Isolated Single-Tenant VPC & Private Service Networking
# -----------------------------------------------------------------------------

resource "google_compute_network" "tenant_vpc" {
  name                    = "${local.name_prefix}-vpc"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "tenant_subnet" {
  name                     = "${local.name_prefix}-subnet"
  ip_cidr_range            = var.vpc_subnet_cidr
  region                   = var.region
  network                  = google_compute_network.tenant_vpc.id
  private_ip_google_access = true
}

resource "google_compute_global_address" "private_service_range" {
  name          = "${local.name_prefix}-psa-range"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 16
  network       = google_compute_network.tenant_vpc.id
}

resource "google_service_networking_connection" "private_vpc_connection" {
  network                 = google_compute_network.tenant_vpc.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_service_range.name]
}

resource "google_vpc_access_connector" "run_connector" {
  name          = substr("${local.name_prefix}-conn", 0, 25)
  region        = var.region
  network       = google_compute_network.tenant_vpc.name
  ip_cidr_range = var.vpc_connector_cidr
}

# -----------------------------------------------------------------------------
# Managed PostgreSQL 16 (Private IP Only, TLS Enforced, Daily Backups + PITR)
# -----------------------------------------------------------------------------

resource "random_password" "db_password" {
  length  = 32
  special = false
}

resource "random_id" "session_secret" {
  byte_length = 32
}

resource "google_sql_database_instance" "postgres" {
  name                = "${local.name_prefix}-pg16"
  database_version    = "POSTGRES_16"
  region              = var.region
  deletion_protection = var.enable_deletion_protection

  depends_on = [google_service_networking_connection.private_vpc_connection]

  settings {
    tier              = var.db_tier
    availability_type = var.db_availability_type
    disk_autoresize   = true
    disk_size         = 50
    disk_type         = "PD_SSD"

    ip_configuration {
      ipv4_enabled                                  = false
      private_network                               = google_compute_network.tenant_vpc.id
      enable_private_path_for_google_cloud_services = true
      ssl_mode                                      = "ENCRYPTED_ONLY"
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      start_time                     = "03:00"
      transaction_log_retention_days = 7
    }

    user_labels = local.common_labels
  }
}

resource "google_sql_database" "infocloud_db" {
  name     = "infocloud"
  instance = google_sql_database_instance.postgres.name
}

resource "google_sql_user" "infocloud_user" {
  name     = "infocloud_app"
  instance = google_sql_database_instance.postgres.name
  password = random_password.db_password.result
}

# -----------------------------------------------------------------------------
# Service Account & Tenant Secrets Manager Vault
# -----------------------------------------------------------------------------

resource "google_service_account" "runtime_sa" {
  account_id   = substr("${local.name_prefix}-sa", 0, 30)
  display_name = "Info Cloud Single-Tenant Runtime (${var.tenant_id})"
}

resource "google_secret_manager_secret" "database_url" {
  secret_id = "${local.name_prefix}-database-url"
  labels    = local.common_labels

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_version" "database_url" {
  secret = google_secret_manager_secret.database_url.id
  secret_data = format(
    "postgresql://%s:%s@%s:5432/%s?sslmode=require&schema=public",
    google_sql_user.infocloud_user.name,
    random_password.db_password.result,
    google_sql_database_instance.postgres.private_ip_address,
    google_sql_database.infocloud_db.name
  )
}

resource "google_secret_manager_secret" "auth_session_secret" {
  secret_id = "${local.name_prefix}-session-secret"
  labels    = local.common_labels

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_version" "auth_session_secret" {
  secret      = google_secret_manager_secret.auth_session_secret.id
  secret_data = random_id.session_secret.hex
}

resource "google_secret_manager_secret" "oidc_client_secret" {
  secret_id = "${local.name_prefix}-oidc-client-secret"
  labels    = local.common_labels

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret" "warehouse_tokens" {
  secret_id = "${local.name_prefix}-warehouse-tokens"
  labels    = local.common_labels

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_iam_member" "runtime_secret_access" {
  for_each = toset([
    google_secret_manager_secret.database_url.secret_id,
    google_secret_manager_secret.auth_session_secret.secret_id,
    google_secret_manager_secret.oidc_client_secret.secret_id,
    google_secret_manager_secret.warehouse_tokens.secret_id,
  ])

  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime_sa.email}"
}

# -----------------------------------------------------------------------------
# Single-Tenant Cloud Run Service (Port 3000, VPC-Egress, /api/health Probes)
# -----------------------------------------------------------------------------

resource "google_cloud_run_v2_service" "control_plane" {
  name     = "${local.name_prefix}-app"
  location = var.region
  ingress  = "INGRESS_TRAFFIC_ALL"
  labels   = local.common_labels

  template {
    service_account = google_service_account.runtime_sa.email

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    vpc_access {
      connector = google_vpc_access_connector.run_connector.id
      egress    = "PRIVATE_RANGES_ONLY"
    }

    containers {
      image = var.container_image

      ports {
        container_port = 3000
      }

      resources {
        limits = {
          cpu    = "2"
          memory = "2Gi"
        }
      }

      env {
        name  = "NODE_ENV"
        value = "production"
      }

      env {
        name  = "INFO_CLOUD_TENANT_ID"
        value = var.tenant_id
      }

      env {
        name  = "AUTH_OIDC_ISSUER"
        value = var.oidc_issuer
      }

      env {
        name  = "AUTH_OIDC_CLIENT_ID"
        value = var.oidc_client_id
      }

      env {
        name  = "AUTH_OIDC_REDIRECT_URI"
        value = var.oidc_redirect_uri
      }

      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.database_url.secret_id
            version = "latest"
          }
        }
      }

      env {
        name = "AUTH_SESSION_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.auth_session_secret.secret_id
            version = "latest"
          }
        }
      }

      startup_probe {
        http_get {
          path = "/api/health"
          port = 3000
        }
        initial_delay_seconds = 10
        period_seconds        = 10
        timeout_seconds       = 5
        failure_threshold     = 5
      }

      liveness_probe {
        http_get {
          path = "/api/health"
          port = 3000
        }
        period_seconds    = 30
        timeout_seconds   = 5
        failure_threshold = 3
      }
    }
  }

  depends_on = [
    google_secret_manager_secret_version.database_url,
    google_secret_manager_secret_version.auth_session_secret,
    google_secret_manager_secret_iam_member.runtime_secret_access,
  ]
}

# -----------------------------------------------------------------------------
# Outputs
# -----------------------------------------------------------------------------

output "service_url" {
  description = "HTTPS endpoint for this single-tenant Info Cloud deployment."
  value       = google_cloud_run_v2_service.control_plane.uri
}

output "vpc_network_id" {
  description = "Dedicated tenant VPC resource ID."
  value       = google_compute_network.tenant_vpc.id
}

output "postgres_private_ip" {
  description = "Private VPC IP address of the tenant PostgreSQL 16 instance."
  value       = google_sql_database_instance.postgres.private_ip_address
}

output "runtime_service_account_email" {
  description = "Least-privilege service account bound to the container."
  value       = google_service_account.runtime_sa.email
}
