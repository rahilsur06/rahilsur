# Info Cloud — Single-Tenant Production Deployment Guide

Info Cloud is engineered for **single-tenant dedicated deployments** per enterprise client: each deployment runs an isolated Next.js control plane container connected to a dedicated PostgreSQL 16 database, tenant-scoped Secrets Manager credentials, and private VPC networking. Data remains in your client warehouses (BigQuery, Snowflake, Databricks, Redshift, Azure Fabric); only context definitions, data contracts, metering events, and tamper-evident audit logs persist in the Info Cloud database.

---

## 1. Switching from Local SQLite (`dev.db`) to PostgreSQL 16

Local development uses SQLite (`prisma/schema.prisma` + `prisma/dev.db`) so engineers can run the control plane zero-config. Production deployments use `prisma/schema.postgres.prisma`, which mirrors every enum, model, and hash-chain index identically for PostgreSQL.

1. **Provision or start PostgreSQL 16** (either via `docker-compose.postgres.yml` or managed Cloud SQL / RDS via `deploy/terraform/main.tf`).
2. **Set `DATABASE_URL` to PostgreSQL**:
   ```bash
   export DATABASE_URL="postgresql://infocloud:<STRONG_PASSWORD>@localhost:5432/infocloud?schema=public"
   ```
3. **Generate the PostgreSQL Prisma Client and push the schema**:
   > Note: `prisma/migrations/` targets local SQLite (`migration_lock.toml` specifies `sqlite`). For PostgreSQL deployments, use `prisma/schema.postgres.prisma` directly with `prisma db push` (or generate dedicated PostgreSQL migrations in a separate folder).
   ```bash
   npx prisma generate --schema=prisma/schema.postgres.prisma
   npx prisma db push --schema=prisma/schema.postgres.prisma
   ```
4. **Seed the initial Meridian governance baseline (optional for sandbox/staging)**:
   ```bash
   npx tsx prisma/seed.ts
   ```
5. **Verify database connectivity and hash-chain health**:
   Start the server and query `GET /api/health` — it confirms `SELECT 1` latency, active auth mode, and connected cloud adapter count.

---

## 2. Configuring Enterprise OIDC SSO & Service Accounts

By default (`AUTH_OIDC_ISSUER` unset), Info Cloud runs in Local IdP mode with the Persona Switcher backed by signed `HttpOnly` HMAC-SHA256 cookies (`info_cloud_session`).

To enable enterprise SSO with **Okta** or **Microsoft Entra ID**:

1. **Generate a strong session signing secret**:
   ```bash
   export AUTH_SESSION_SECRET="$(openssl rand -hex 32)"
   ```
2. **Register an OIDC Web Application in your IdP**:
   - Redirect URI: `https://<your-tenant-domain>/api/auth/sso/callback`
   - Scopes: `openid profile email`
3. **Configure environment variables** (or Secret Manager bindings):
   ```bash
   AUTH_OIDC_ISSUER="https://login.microsoftonline.com/<tenant-guid>/v2.0"
   AUTH_OIDC_CLIENT_ID="<client-id>"
   AUTH_OIDC_CLIENT_SECRET="<client-secret>"
   AUTH_OIDC_REDIRECT_URI="https://<your-tenant-domain>/api/auth/sso/callback"
   ```
4. **Map AI Agent / MCP Consumers**:
   Set `AGENT_API_KEY` to authorize programmatic `AI_AGENT` callers via `Authorization: Bearer <AGENT_API_KEY>`. All queries remain strictly bound to `CERTIFIED` data products and obey `INTERNAL` / contract clearance boundaries.

---

## 3. Connecting Live Warehouse Tokens (Zero-Data-Movement)

Cloud warehouse adapters operate transparently in **`SANDBOX_SIMULATION`** mode until valid credentials are supplied in the container environment (or referenced via `vault://...` secret pointers in `CloudAdapter.secretRef`).

| Cloud Platform | Required Environment Variables | Execution Mode Activated |
| --- | --- | --- |
| **GCP BigQuery** | `BIGQUERY_PROJECT_ID`, `BIGQUERY_ACCESS_TOKEN`, `BIGQUERY_LOCATION` | `LIVE_WAREHOUSE` |
| **Snowflake** | `SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_TOKEN`, `SNOWFLAKE_WAREHOUSE`, `SNOWFLAKE_ROLE` | `LIVE_WAREHOUSE` |
| **Databricks** | `DATABRICKS_HOST`, `DATABRICKS_TOKEN`, `DATABRICKS_WAREHOUSE_ID` | `LIVE_WAREHOUSE` |
| **Optional LLM Semantic Engine** | `GEMINI_API_KEY` or `OPENAI_API_KEY` | `LIVE_LLM` (falls back safely to `LOCAL_BM25_SEMANTIC`) |

Restart or roll the container after injecting warehouse secrets; `GET /api/adapters` and the Cloud Adapters screen reflect real-time execution mode and policy federation status without copying warehouse tables.

---

## 4. Running Single-Tenant Containers

### Option A: Local / VM Docker Compose with PostgreSQL 16

1. Create a `.env` file from `.env.example` and replace `POSTGRES_PASSWORD` and `AUTH_SESSION_SECRET`.
2. Build and start both PostgreSQL 16 and the Info Cloud container:
   ```bash
   docker compose -f docker-compose.postgres.yml up --build -d
   ```
3. Push the PostgreSQL schema (first run) and optionally seed demo data:
   ```bash
   DATABASE_URL="postgresql://infocloud:<POSTGRES_PASSWORD>@localhost:5432/infocloud?schema=public" \
     npx prisma db push --schema=prisma/schema.postgres.prisma
   ```
4. Check container health:
   ```bash
   curl -fsS http://localhost:3000/api/health
   ```

### Option B: Production Single-Tenant Build & Cloud Infrastructure (Terraform)

1. Build and push the PostgreSQL-targeted production image (non-root `nextjs` user, multi-stage `node:20-alpine`):
   ```bash
   docker build \
     --build-arg PRISMA_SCHEMA=prisma/schema.postgres.prisma \
     -t gcr.io/<project-id>/info-cloud:v1.0.0 .
   docker push gcr.io/<project-id>/info-cloud:v1.0.0
   ```
2. Provision isolated single-tenant VPC, Private Cloud SQL PostgreSQL 16, Secret Manager secrets, and Cloud Run service:
   ```bash
   cd deploy/terraform
   terraform init
   terraform apply \
     -var="project_id=<gcp-project-id>" \
     -var="tenant_id=meridian-prod" \
     -var="container_image=gcr.io/<project-id>/info-cloud:v1.0.0" \
     -var="oidc_issuer=https://login.microsoftonline.com/<tenant>/v2.0" \
     -var="oidc_client_id=<client-id>"
   ```
3. Populate `*-oidc-client-secret` and `*-warehouse-tokens` in GCP Secret Manager, run `prisma db push --schema=prisma/schema.postgres.prisma` from a VPC-connected bastion/Cloud Run job, and verify `/api/health` returns HTTP `200`.
