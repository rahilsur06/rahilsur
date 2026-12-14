-- CreateTable
CREATE TABLE "UserPersona" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "clearanceLevel" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "CloudAdapter" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "nativeAgentName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "policyFederationMode" TEXT NOT NULL,
    "activeProductsCount" INTEGER NOT NULL DEFAULT 0,
    "avgLatencyMs" INTEGER NOT NULL,
    "zeroDataMovedGb" INTEGER NOT NULL DEFAULT 0,
    "policyDriftCount" INTEGER NOT NULL DEFAULT 0,
    "policyStatusByRule" JSONB,
    "lastSyncedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ContextNode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "definition" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "ownerName" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "conflictResolutionNote" TEXT,
    "linkedCloudMappings" JSONB NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "DataProduct" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "riskTier" TEXT NOT NULL,
    "requiredClearance" TEXT NOT NULL DEFAULT 'INTERNAL',
    "sensitiveColumns" JSONB,
    "ownerName" TEXT NOT NULL,
    "stewardEmail" TEXT NOT NULL,
    "sourceCloudIds" JSONB NOT NULL,
    "trustScore" INTEGER NOT NULL,
    "reuseCount" INTEGER NOT NULL DEFAULT 0,
    "monthlySubscribers" INTEGER NOT NULL DEFAULT 0,
    "subscribedPersonaIds" JSONB,
    "costPer1kQueriesUsd" REAL NOT NULL,
    "freshnessSla" TEXT NOT NULL,
    "availabilitySla" TEXT NOT NULL,
    "contractYaml" TEXT NOT NULL,
    "contractHash" TEXT,
    "sampleQueryResult" JSONB NOT NULL,
    "contextNodeIds" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "certifiedAt" DATETIME
);

-- CreateTable
CREATE TABLE "BuildRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requesterId" TEXT NOT NULL,
    "naturalLanguagePrompt" TEXT NOT NULL,
    "intentSummary" TEXT NOT NULL,
    "proposedProductSlug" TEXT,
    "proposedProductName" TEXT,
    "proposedDomain" TEXT,
    "resolutionPath" TEXT NOT NULL,
    "matchedProductId" TEXT,
    "targetCloudId" TEXT NOT NULL,
    "riskTier" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "estimatedCostPer1kUsd" REAL NOT NULL,
    "agentPlanSteps" JSONB NOT NULL,
    "engineerApproval" JSONB,
    "dataOwnerApproval" JSONB,
    "revisionFeedback" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BuildRequest_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "UserPersona" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BuildRequest_matchedProductId_fkey" FOREIGN KEY ("matchedProductId") REFERENCES "DataProduct" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "BuildRequest_targetCloudId_fkey" FOREIGN KEY ("targetCloudId") REFERENCES "CloudAdapter" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MeteringEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "consumerType" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "costUsd" REAL NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "policyCheckPassed" BOOLEAN NOT NULL DEFAULT true,
    "timestamp" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MeteringEvent_productId_fkey" FOREIGN KEY ("productId") REFERENCES "DataProduct" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MeteringEvent_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "UserPersona" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AuditLog" (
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
    "timestamp" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "UserPersona" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "UserPersona_email_key" ON "UserPersona"("email");

-- CreateIndex
CREATE UNIQUE INDEX "CloudAdapter_provider_key" ON "CloudAdapter"("provider");

-- CreateIndex
CREATE UNIQUE INDEX "ContextNode_key_key" ON "ContextNode"("key");

-- CreateIndex
CREATE UNIQUE INDEX "DataProduct_slug_key" ON "DataProduct"("slug");
