-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AuditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "personaRole" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "cloudAdapter" TEXT,
    "productSlug" TEXT,
    "contractVersion" TEXT,
    "policyOutcome" TEXT NOT NULL,
    "metadata" JSONB,
    "seqNumber" INTEGER NOT NULL DEFAULT 0,
    "previousHash" TEXT,
    "entryHash" TEXT NOT NULL DEFAULT '',
    "requestId" TEXT,
    "timestamp" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "UserPersona" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_AuditLog" ("actorId", "actorName", "cloudAdapter", "contractVersion", "eventType", "id", "metadata", "personaRole", "policyOutcome", "productSlug", "summary", "timestamp") SELECT "actorId", "actorName", "cloudAdapter", "contractVersion", "eventType", "id", "metadata", "personaRole", "policyOutcome", "productSlug", "summary", "timestamp" FROM "AuditLog";
DROP TABLE "AuditLog";
ALTER TABLE "new_AuditLog" RENAME TO "AuditLog";
CREATE INDEX "AuditLog_timestamp_idx" ON "AuditLog"("timestamp");
CREATE INDEX "AuditLog_eventType_policyOutcome_idx" ON "AuditLog"("eventType", "policyOutcome");
CREATE INDEX "AuditLog_seqNumber_idx" ON "AuditLog"("seqNumber");
CREATE TABLE "new_CloudAdapter" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "nativeAgentName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "policyFederationMode" TEXT NOT NULL,
    "authMethod" TEXT NOT NULL DEFAULT 'OIDC_WORKLOAD_IDENTITY',
    "secretRef" TEXT,
    "connectionMode" TEXT NOT NULL DEFAULT 'SANDBOX_SIMULATION',
    "activeProductsCount" INTEGER NOT NULL DEFAULT 0,
    "avgLatencyMs" INTEGER NOT NULL,
    "zeroDataMovedGb" INTEGER NOT NULL DEFAULT 0,
    "policyDriftCount" INTEGER NOT NULL DEFAULT 0,
    "policyStatusByRule" JSONB,
    "lastSyncedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_CloudAdapter" ("activeProductsCount", "avgLatencyMs", "displayName", "id", "lastSyncedAt", "nativeAgentName", "policyDriftCount", "policyFederationMode", "policyStatusByRule", "provider", "region", "status", "zeroDataMovedGb") SELECT "activeProductsCount", "avgLatencyMs", "displayName", "id", "lastSyncedAt", "nativeAgentName", "policyDriftCount", "policyFederationMode", "policyStatusByRule", "provider", "region", "status", "zeroDataMovedGb" FROM "CloudAdapter";
DROP TABLE "CloudAdapter";
ALTER TABLE "new_CloudAdapter" RENAME TO "CloudAdapter";
CREATE TABLE "new_UserPersona" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "clearanceLevel" TEXT NOT NULL,
    "isDataOwner" BOOLEAN NOT NULL DEFAULT false,
    "ssoSubject" TEXT,
    "mfaEnabled" BOOLEAN NOT NULL DEFAULT true
);
INSERT INTO "new_UserPersona" ("clearanceLevel", "department", "email", "id", "name", "role") SELECT "clearanceLevel", "department", "email", "id", "name", "role" FROM "UserPersona";
DROP TABLE "UserPersona";
ALTER TABLE "new_UserPersona" RENAME TO "UserPersona";
CREATE UNIQUE INDEX "UserPersona_email_key" ON "UserPersona"("email");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "BuildRequest_status_riskTier_idx" ON "BuildRequest"("status", "riskTier");

-- CreateIndex
CREATE INDEX "MeteringEvent_timestamp_consumerType_idx" ON "MeteringEvent"("timestamp", "consumerType");

-- CreateIndex
CREATE INDEX "MeteringEvent_productId_idx" ON "MeteringEvent"("productId");
