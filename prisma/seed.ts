import { createHash } from "crypto";
import {
  AdapterStatus,
  BuildRequestStatus,
  ClearanceLevel,
  CloudProvider,
  ConsumerType,
  ContextNodeType,
  MeteringAction,
  PersonaRole,
  PolicyFederationMode,
  PrismaClient,
  ProductStatus,
  ResolutionPath,
  RiskTier,
} from "@prisma/client";
import { appendImmutableAuditLog, verifyAuditChain } from "../src/lib/audit";

const prisma = new PrismaClient();

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function buildContractYaml(params: {
  slug: string;
  name: string;
  domain: string;
  owner: string;
  stewardEmail: string;
  riskTier: string;
  freshnessSla: string;
  availabilitySla: string;
  costPer1k: number;
  clouds: string[];
  contextKeys: string[];
  sensitiveColumns: string[];
}): string {
  return `apiVersion: infocloud.io/v1alpha1
kind: DataProductContract
metadata:
  slug: ${params.slug}
  name: "${params.name}"
  domain: "${params.domain}"
  status: CERTIFIED
  riskTier: ${params.riskTier}
ownership:
  ownerName: "${params.owner}"
  stewardEmail: "${params.stewardEmail}"
execution:
  zeroDataMovement: true
  sourceClouds:
${params.clouds.map((c) => `    - ${c}`).join("\n")}
serviceLevels:
  freshnessSla: "${params.freshnessSla}"
  availabilitySla: "${params.availabilitySla}"
  meteringCostPer1kQueriesUsd: ${params.costPer1k.toFixed(2)}
governance:
  contextBindings:
${params.contextKeys.map((k) => `    - ${k}`).join("\n")}
  maskedSensitiveColumns:
${
  params.sensitiveColumns.length > 0
    ? params.sensitiveColumns.map((col) => `    - ${col}`).join("\n")
    : "    - none"
}
`;
}

async function main() {
  const now = new Date("2026-12-10T10:00:00.000Z");
  const daysAgo = (days: number, hourOffset = 0) =>
    new Date(now.getTime() - days * 86_400_000 + hourOffset * 3_600_000);

  // Clear tables in dependency-safe order for deterministic idempotent seeding
  await prisma.auditLog.deleteMany();
  await prisma.meteringEvent.deleteMany();
  await prisma.buildRequest.deleteMany();
  await prisma.dataProduct.deleteMany();
  await prisma.contextNode.deleteMany();
  await prisma.cloudAdapter.deleteMany();
  await prisma.userPersona.deleteMany();

  // 1. User Personas (5 core roles + explicit Data Owner identity for Tier-3 dual sign-off)
  const corePersonaSpecs = [
    {
      name: "Priya Nair",
      email: "priya.nair@meridian-group.com",
      role: PersonaRole.BUSINESS_USER,
      department: "Global Retail Operations",
      clearanceLevel: ClearanceLevel.INTERNAL,
      isDataOwner: false,
      ssoSubject: "oidc|meridian|priya.nair",
      mfaEnabled: true,
    },
    {
      name: "Marcus Vance",
      email: "marcus.vance@meridian-group.com",
      role: PersonaRole.ANALYST,
      department: "Financial Planning & Analysis",
      clearanceLevel: ClearanceLevel.CONFIDENTIAL,
      isDataOwner: false,
      ssoSubject: "oidc|meridian|marcus.vance",
      mfaEnabled: true,
    },
    {
      name: "Dr. Ananya Rao",
      email: "ananya.rao@meridian-group.com",
      role: PersonaRole.DATA_SCIENTIST,
      department: "Fraud & Risk Modeling",
      clearanceLevel: ClearanceLevel.CONFIDENTIAL,
      isDataOwner: false,
      ssoSubject: "oidc|meridian|ananya.rao",
      mfaEnabled: true,
    },
    {
      name: "David Chen",
      email: "david.chen@meridian-group.com",
      role: PersonaRole.DATA_ENGINEER,
      department: "Enterprise Data Platform",
      clearanceLevel: ClearanceLevel.RESTRICTED_PII,
      isDataOwner: false,
      ssoSubject: "oidc|meridian|david.chen",
      mfaEnabled: true,
    },
    {
      name: "Meridian Copilot Service",
      email: "copilot-svc@meridian-group.com",
      role: PersonaRole.AI_AGENT,
      department: "Autonomous Analytics",
      clearanceLevel: ClearanceLevel.INTERNAL,
      isDataOwner: false,
      ssoSubject: "spn|meridian|copilot-svc",
      mfaEnabled: true,
    },
  ];

  const personas = [];
  for (const spec of corePersonaSpecs) {
    personas.push(await prisma.userPersona.create({ data: spec }));
  }

  const personaByRole = Object.fromEntries(personas.map((p) => [p.role, p]));

  // Explicit Data Owner persona (distinct real identity alongside the 5 core personas)
  const dataOwnerPersona = await prisma.userPersona.create({
    data: {
      name: "Elena Rostova",
      email: "elena.rostova@meridian-group.com",
      role: PersonaRole.BUSINESS_USER,
      department: "Enterprise Data Governance",
      clearanceLevel: ClearanceLevel.RESTRICTED_PII,
      isDataOwner: true,
      ssoSubject: "oidc|meridian|elena.rostova",
      mfaEnabled: true,
    },
  });

  // 2. Cloud Adapters (5)
  const adapters = await Promise.all([
    prisma.cloudAdapter.create({
      data: {
        provider: CloudProvider.GCP_BIGQUERY,
        displayName: "GCP BigQuery",
        region: "us-central1 / europe-west1",
        nativeAgentName: "BigQuery Data Agent",
        status: AdapterStatus.CONNECTED,
        policyFederationMode: PolicyFederationMode.ENFORCED,
        authMethod: "OIDC_WORKLOAD_IDENTITY",
        secretRef: "vault://meridian/prod/adapters/gcp-bigquery-wif",
        connectionMode: "SANDBOX_SIMULATION",
        activeProductsCount: 5,
        avgLatencyMs: 340,
        zeroDataMovedGb: 0,
        policyDriftCount: 0,
        policyStatusByRule: {
          "rule.gdpr_eu_pii_masking": {
            mechanism: "BigQuery Policy Tags",
            status: "IN_SYNC",
          },
          "rule.sox_financial_signoff": {
            mechanism: "BigQuery Authorized Views",
            status: "IN_SYNC",
          },
          "rule.pci_dss_card_redaction": {
            mechanism: "Cloud DLP + Data Masking",
            status: "IN_SYNC",
          },
          "rule.cross_border_residency": {
            mechanism: "VPC Service Controls (EU)",
            status: "IN_SYNC",
          },
        },
        lastSyncedAt: daysAgo(0, -1),
      },
    }),
    prisma.cloudAdapter.create({
      data: {
        provider: CloudProvider.SNOWFLAKE,
        displayName: "Snowflake",
        region: "aws-us-east-1",
        nativeAgentName: "Snowflake CoWork Adapter",
        status: AdapterStatus.CONNECTED,
        policyFederationMode: PolicyFederationMode.ENFORCED,
        authMethod: "KEY_PAIR_JWT",
        secretRef: "vault://meridian/prod/adapters/snowflake-rsa-keypair",
        connectionMode: "SANDBOX_SIMULATION",
        activeProductsCount: 5,
        avgLatencyMs: 410,
        zeroDataMovedGb: 0,
        policyDriftCount: 0,
        policyStatusByRule: {
          "rule.gdpr_eu_pii_masking": {
            mechanism: "Snowflake Dynamic Masking",
            status: "IN_SYNC",
          },
          "rule.sox_financial_signoff": {
            mechanism: "Snowflake Row Access Policy",
            status: "IN_SYNC",
          },
          "rule.pci_dss_card_redaction": {
            mechanism: "External Tokenization Policy",
            status: "IN_SYNC",
          },
          "rule.cross_border_residency": {
            mechanism: "Regional Account Replication Lock",
            status: "IN_SYNC",
          },
        },
        lastSyncedAt: daysAgo(0, -1),
      },
    }),
    prisma.cloudAdapter.create({
      data: {
        provider: CloudProvider.DATABRICKS,
        displayName: "Databricks",
        region: "azure-eastus2",
        nativeAgentName: "Databricks Genie Adapter",
        status: AdapterStatus.CONNECTED,
        policyFederationMode: PolicyFederationMode.ENFORCED,
        authMethod: "OIDC_WORKLOAD_IDENTITY",
        secretRef: "vault://meridian/prod/adapters/databricks-sp-token",
        connectionMode: "SANDBOX_SIMULATION",
        activeProductsCount: 2,
        avgLatencyMs: 490,
        zeroDataMovedGb: 0,
        policyDriftCount: 0,
        policyStatusByRule: {
          "rule.gdpr_eu_pii_masking": {
            mechanism: "Unity Catalog Column Mask",
            status: "IN_SYNC",
          },
          "rule.sox_financial_signoff": {
            mechanism: "Unity Catalog Row Filter",
            status: "IN_SYNC",
          },
          "rule.pci_dss_card_redaction": {
            mechanism: "Delta Live Tables Mask UDF",
            status: "IN_SYNC",
          },
          "rule.cross_border_residency": {
            mechanism: "Metastore Storage Boundary",
            status: "IN_SYNC",
          },
        },
        lastSyncedAt: daysAgo(0, -2),
      },
    }),
    prisma.cloudAdapter.create({
      data: {
        provider: CloudProvider.AWS_REDSHIFT,
        displayName: "AWS Redshift",
        region: "us-west-2",
        nativeAgentName: "Redshift Q Adapter",
        status: AdapterStatus.POLICY_SYNCING,
        policyFederationMode: PolicyFederationMode.MANUAL_REVIEW,
        authMethod: "IAM_ROLE_ASSUME",
        secretRef: "vault://meridian/prod/adapters/aws-redshift-iam-role",
        connectionMode: "SANDBOX_SIMULATION",
        activeProductsCount: 2,
        avgLatencyMs: 620,
        zeroDataMovedGb: 0,
        policyDriftCount: 1,
        policyStatusByRule: {
          "rule.gdpr_eu_pii_masking": {
            mechanism: "AWS Lake Formation Masking",
            status: "DRIFT_DETECTED",
          },
          "rule.sox_financial_signoff": {
            mechanism: "Redshift RBAC Role Grants",
            status: "IN_SYNC",
          },
          "rule.pci_dss_card_redaction": {
            mechanism: "Lake Formation Cell Security",
            status: "IN_SYNC",
          },
          "rule.cross_border_residency": {
            mechanism: "S3 Region Bucket Policy",
            status: "IN_SYNC",
          },
        },
        lastSyncedAt: daysAgo(0, -4),
      },
    }),
    prisma.cloudAdapter.create({
      data: {
        provider: CloudProvider.AZURE_FABRIC,
        displayName: "Azure Fabric",
        region: "westeurope",
        nativeAgentName: "Fabric Copilot Adapter",
        status: AdapterStatus.CONNECTED,
        policyFederationMode: PolicyFederationMode.TRANSLATED,
        authMethod: "ENTRA_MANAGED_IDENTITY",
        secretRef: "vault://meridian/prod/adapters/azure-fabric-mi",
        connectionMode: "SANDBOX_SIMULATION",
        activeProductsCount: 3,
        avgLatencyMs: 460,
        zeroDataMovedGb: 0,
        policyDriftCount: 0,
        policyStatusByRule: {
          "rule.gdpr_eu_pii_masking": {
            mechanism: "Microsoft Purview Sensitivity Mask",
            status: "IN_SYNC",
          },
          "rule.sox_financial_signoff": {
            mechanism: "Fabric OneLake RLS",
            status: "IN_SYNC",
          },
          "rule.pci_dss_card_redaction": {
            mechanism: "Purview DLP Label Policy",
            status: "IN_SYNC",
          },
          "rule.cross_border_residency": {
            mechanism: "EU Capacity Residency Lock",
            status: "IN_SYNC",
          },
        },
        lastSyncedAt: daysAgo(0, -2),
      },
    }),
  ]);

  const adapterByProvider = Object.fromEntries(
    adapters.map((a) => [a.provider, a])
  );

  // 3. Context Nodes (12: 5 Meaning, 4 Rules, 3 Memory)
  const contextNodesData = [
    // 5 MEANING
    {
      type: ContextNodeType.MEANING,
      key: "metric.active_customer",
      title: "Active Customer v2.4",
      definition:
        "Unique verified Meridian account with at least one settled retail order or financial ledger posting within a rolling 45-day window.",
      domain: "Customer",
      ownerName: "Elena Rostova",
      version: "2.4.0",
      conflictResolutionNote:
        "Resolved Q3 2026: Unified Marketing 30-day web login and Finance 90-day billing criteria into canonical 45-day Active Customer v2.4.",
      linkedCloudMappings: [
        {
          cloud: "GCP_BIGQUERY",
          expression:
            "COUNT(DISTINCT CASE WHEN last_settled_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 45 DAY) AND kyc_status = 'VERIFIED' THEN account_id END)",
          table: "meridian_digital.customer_activity_mart",
        },
        {
          cloud: "SNOWFLAKE",
          expression:
            "COUNT(DISTINCT IFF(DATEDIFF('day', last_posted_at, CURRENT_TIMESTAMP()) <= 45 AND kyc_verified, account_id, NULL))",
          table: "FINANCE_CORE.DIM_ACTIVE_ACCOUNTS",
        },
        {
          cloud: "DATABRICKS",
          expression:
            "approx_count_distinct(filter(account_id, last_event_days <= 45 AND kyc_flag = true))",
          table: "risk_catalog.gold.customer_activity",
        },
      ],
    },
    {
      type: ContextNodeType.MEANING,
      key: "metric.net_revenue_retention",
      title: "Net Revenue Retention",
      definition:
        "Ratio of recurring commercial and retail fee revenue retained from existing cohorts over 12 months, net of churn and FX fluctuations.",
      domain: "Finance",
      ownerName: "Marcus Vance",
      version: "3.1.0",
      conflictResolutionNote:
        "Excluded one-time onboarding credits and harmonized FX translation using ECB daily spot rates.",
      linkedCloudMappings: [
        {
          cloud: "SNOWFLAKE",
          expression:
            "(SUM(ending_arr_usd) + SUM(expansion_arr_usd) - SUM(contraction_arr_usd)) / NULLIF(SUM(starting_arr_usd), 0)",
          table: "FINANCE_CORE.FACT_NET_REVENUE_DAILY",
        },
        {
          cloud: "AZURE_FABRIC",
          expression:
            "DIVIDE(SUM(ClosingCohortUSD) + SUM(ExpansionUSD) - SUM(ChurnUSD), SUM(OpeningCohortUSD))",
          table: "erp_lakehouse.finance_nrr_summary",
        },
      ],
    },
    {
      type: ContextNodeType.MEANING,
      key: "metric.customer_lifetime_value",
      title: "Customer Lifetime Value",
      definition:
        "36-month discounted contribution margin per active customer cohort incorporating payment processing cost and return rates.",
      domain: "Marketing",
      ownerName: "Meera Kapoor",
      version: "2.0.0",
      conflictResolutionNote:
        "Aligned gross-margin deduction between Retail Merchandising and FP&A spreadsheets.",
      linkedCloudMappings: [
        {
          cloud: "GCP_BIGQUERY",
          expression:
            "SUM(net_contribution_usd) / NULLIF(COUNT(DISTINCT cohort_customer_id), 0)",
          table: "meridian_digital.ltv_cohort_36m",
        },
      ],
    },
    {
      type: ContextNodeType.MEANING,
      key: "metric.fulfillment_sla_breach",
      title: "Fulfillment SLA Breach",
      definition:
        "Orders dispatched more than 48 hours past warehouse promise timestamp, excluding carrier weather holds.",
      domain: "Supply Chain",
      ownerName: "Kenji Takahashi",
      version: "1.8.0",
      conflictResolutionNote:
        "Excluded force-majeure port delays after APAC logistics audit.",
      linkedCloudMappings: [
        {
          cloud: "AWS_REDSHIFT",
          expression:
            "COUNT(CASE WHEN DATEDIFF(hour, promised_ship_at, actual_ship_at) > 48 AND exception_code != 'WEATHER' THEN order_id END)",
          table: "supply_chain.fact_shipments",
        },
      ],
    },
    {
      type: ContextNodeType.MEANING,
      key: "metric.high_risk_transaction",
      title: "High-Risk Transaction",
      definition:
        "Settlement or card authorization scoring above 0.78 on Meridian's real-time velocity, device anomaly, and geo-mismatch ensemble.",
      domain: "Risk & Compliance",
      ownerName: "Dr. Ananya Rao",
      version: "4.0.0",
      conflictResolutionNote:
        "Synchronized threshold from 0.75 to 0.78 with Fraud Operations to cut false positives by 19%.",
      linkedCloudMappings: [
        {
          cloud: "DATABRICKS",
          expression: "fraud_ensemble_score >= 0.78 AND rule_override = false",
          table: "risk_catalog.silver.scored_transactions",
        },
      ],
    },
    // 4 RULES
    {
      type: ContextNodeType.RULE,
      key: "rule.gdpr_eu_pii_masking",
      title: "GDPR EU PII Masking",
      definition:
        "Automatically masks email addresses, phone numbers, and national identifiers for EU/EEA residents unless queried with RESTRICTED_PII clearance.",
      domain: "Risk & Compliance",
      ownerName: "Claire Dubois",
      version: "3.0.0",
      conflictResolutionNote: null,
      linkedCloudMappings: [
        {
          cloud: "GCP_BIGQUERY",
          expression: "POLICY_TAG: 'projects/meridian/taxonomies/gdpr_pii'",
          table: "All EU Digital Tables",
        },
        {
          cloud: "SNOWFLAKE",
          expression: "CREATE MASKING POLICY gdpr_email_mask",
          table: "FINANCE_CORE.*",
        },
        {
          cloud: "DATABRICKS",
          expression: "SET MASK catalog.sec.mask_eu_pii",
          table: "risk_catalog.*",
        },
        {
          cloud: "AWS_REDSHIFT",
          expression: "LAKE_FORMATION_CELL_FILTER: pii_redacted",
          table: "supply_chain.*",
        },
        {
          cloud: "AZURE_FABRIC",
          expression: "PURVIEW_LABEL: 'Confidential - EU PII'",
          table: "erp_lakehouse.*",
        },
      ],
    },
    {
      type: ContextNodeType.RULE,
      key: "rule.sox_financial_signoff",
      title: "SOX Financial Sign-Off",
      definition:
        "Mandates Tier-3 Dual Sign-Off (Data Engineer + Finance Data Owner) before publishing or modifying any SOX-regulated ledger or liquidity product.",
      domain: "Finance",
      ownerName: "Elena Rostova",
      version: "2.2.0",
      conflictResolutionNote: null,
      linkedCloudMappings: [
        {
          cloud: "SNOWFLAKE",
          expression: "TAG 'SOX_REGULATED' = 'DUAL_APPROVAL_REQUIRED'",
          table: "FINANCE_CORE.REG_LIQUIDITY_*",
        },
        {
          cloud: "AZURE_FABRIC",
          expression: "RLS_FINANCE_ENTITY_SCOPE = CURRENT_USER_ENTITY",
          table: "erp_lakehouse.gl_entries",
        },
      ],
    },
    {
      type: ContextNodeType.RULE,
      key: "rule.pci_dss_card_redaction",
      title: "PCI-DSS Card Redaction",
      definition:
        "Requires irreversible PAN tokenization and complete removal of CVV/track data before any analytical view is certified.",
      domain: "Risk & Compliance",
      ownerName: "Dr. Ananya Rao",
      version: "3.4.0",
      conflictResolutionNote: null,
      linkedCloudMappings: [
        {
          cloud: "DATABRICKS",
          expression: "sha2(concat(pan_token, salt_v4), 256)",
          table: "risk_catalog.gold.fraud_features",
        },
        {
          cloud: "GCP_BIGQUERY",
          expression: "DLP_DETERMINISTIC_TOKEN(card_number)",
          table: "meridian_digital.payments_events",
        },
      ],
    },
    {
      type: ContextNodeType.RULE,
      key: "rule.cross_border_residency",
      title: "Cross-Border Data Residency",
      definition:
        "Enforces zero-data-movement execution inside regional cloud boundaries (EU, APAC, US); cross-region joins exchange aggregated KPIs only.",
      domain: "Supply Chain",
      ownerName: "David Chen",
      version: "2.1.0",
      conflictResolutionNote: null,
      linkedCloudMappings: [
        {
          cloud: "GCP_BIGQUERY",
          expression: "REGION_CONSTRAINT = 'europe-west1'",
          table: "meridian_eu.*",
        },
        {
          cloud: "AWS_REDSHIFT",
          expression: "VPC_ENDPOINT_LOCK = 'ap-southeast-1'",
          table: "supply_chain.apac_hubs",
        },
      ],
    },
    // 3 MEMORY
    {
      type: ContextNodeType.MEMORY,
      key: "memory.q3_2026_fiscal_cutover",
      title: "Q3-2026 Fiscal Calendar Cutover Fix",
      definition:
        "Agent execution memory capturing the 4-4-5 fiscal week boundary offset between Azure Fabric ERP and Snowflake Billing.",
      domain: "Finance",
      ownerName: "David Chen",
      version: "1.1.0",
      conflictResolutionNote:
        "Applied automatically by engineering agents whenever ERP ledger rows join Snowflake invoices.",
      linkedCloudMappings: [
        {
          cloud: "AZURE_FABRIC",
          expression: "JOIN dim_fiscal_445 ON posting_date = calendar_date",
          table: "erp_lakehouse.dim_fiscal_445",
        },
      ],
    },
    {
      type: ContextNodeType.MEMORY,
      key: "memory.fx_normalization_std",
      title: "Snowflake-BigQuery Currency FX Normalization Standard",
      definition:
        "Standardizes EUR, GBP, SGD, and INR reporting values using ECB 16:00 CET spot rates to eliminate cross-cloud variance.",
      domain: "Finance",
      ownerName: "Marcus Vance",
      version: "1.4.0",
      conflictResolutionNote:
        "Eliminated 0.42% revenue discrepancy reported during Q2 executive reconciliation.",
      linkedCloudMappings: [
        {
          cloud: "SNOWFLAKE",
          expression: "amount_local * fx_ecb_daily.usd_rate",
          table: "FINANCE_CORE.REF_ECB_FX_DAILY",
        },
        {
          cloud: "GCP_BIGQUERY",
          expression: "amount_local * fx_rate_usd",
          table: "meridian_ref.ecb_fx_rates",
        },
      ],
    },
    {
      type: ContextNodeType.MEMORY,
      key: "memory.legacy_erp_null_sku",
      title: "Legacy ERP Null-SKU Handling",
      definition:
        "Filters out synthetic warehouse adjustment lines (`SKU_ID = -1` or `NULL`) from retail sell-through and stockout calculations.",
      domain: "Supply Chain",
      ownerName: "Kenji Takahashi",
      version: "1.2.0",
      conflictResolutionNote:
        "Prevents phantom stockout alerts caused by historical SAP migration journal rows.",
      linkedCloudMappings: [
        {
          cloud: "AWS_REDSHIFT",
          expression: "WHERE sku_id IS NOT NULL AND sku_id <> '-1'",
          table: "supply_chain.dim_sku_master",
        },
      ],
    },
  ];

  const contextNodes = [];
  for (const node of contextNodesData) {
    contextNodes.push(await prisma.contextNode.create({ data: node }));
  }
  const nodeByKey = Object.fromEntries(contextNodes.map((n) => [n.key, n]));

  // 4. Certified Data Products (10 across 5 domains & 5 clouds)
  const productsInput = [
    {
      slug: "prd_fin_net_revenue_daily_v2",
      name: "Daily Net Revenue by Region",
      domain: "Finance",
      description:
        "Canonical daily net revenue reconciled across Snowflake billing and Azure Fabric ERP using ECB spot FX normalization.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_2_ELEVATED,
      requiredClearance: ClearanceLevel.INTERNAL,
      sensitiveColumns: [],
      ownerName: "Marcus Vance",
      stewardEmail: "marcus.vance@meridian-group.com",
      sourceClouds: ["SNOWFLAKE", "AZURE_FABRIC"],
      trustScore: 99,
      reuseCount: 518,
      monthlySubscribers: 64,
      costPer1kQueriesUsd: 0.04,
      freshnessSla: "15m",
      availabilitySla: "99.95%",
      contextKeys: [
        "metric.net_revenue_retention",
        "memory.fx_normalization_std",
        "memory.q3_2026_fiscal_cutover",
      ],
      sampleQueryResult: [
        {
          region: "North America",
          net_revenue_usd: 14820450,
          yoy_growth_pct: 14.2,
          active_accounts: 184210,
          fx_source: "ECB_SPOT_1600",
        },
        {
          region: "Europe (EEA)",
          net_revenue_usd: 11294800,
          yoy_growth_pct: 11.8,
          active_accounts: 142900,
          fx_source: "ECB_SPOT_1600",
        },
        {
          region: "Asia Pacific",
          net_revenue_usd: 8640120,
          yoy_growth_pct: 18.6,
          active_accounts: 119450,
          fx_source: "ECB_SPOT_1600",
        },
        {
          region: "Latin America",
          net_revenue_usd: 3120900,
          yoy_growth_pct: 9.4,
          active_accounts: 48200,
          fx_source: "ECB_SPOT_1600",
        },
      ],
      daysCertifiedAgo: 82,
    },
    {
      slug: "prd_rev_active_customers_v3",
      name: "Enterprise Active Customer 360",
      domain: "Customer",
      description:
        "Unified active customer golden record combining GCP BigQuery digital sessions and Snowflake settled accounts under Active Customer v2.4.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_2_ELEVATED,
      requiredClearance: ClearanceLevel.CONFIDENTIAL,
      sensitiveColumns: ["primary_contact_email"],
      ownerName: "Elena Rostova",
      stewardEmail: "elena.rostova@meridian-group.com",
      sourceClouds: ["GCP_BIGQUERY", "SNOWFLAKE"],
      trustScore: 98,
      reuseCount: 412,
      monthlySubscribers: 53,
      costPer1kQueriesUsd: 0.05,
      freshnessSla: "15m",
      availabilitySla: "99.95%",
      contextKeys: [
        "metric.active_customer",
        "rule.gdpr_eu_pii_masking",
      ],
      sampleQueryResult: [
        {
          segment: "Enterprise Retail",
          active_customers: 192400,
          avg_45d_spend_usd: 1420.5,
          primary_contact_email: "ops.buyer@northstar-retail.example",
          region: "North America",
        },
        {
          segment: "Commercial Banking",
          active_customers: 84120,
          avg_45d_spend_usd: 4890.0,
          primary_contact_email: "treasury@alpenbank.example",
          region: "Europe (EEA)",
        },
        {
          segment: "Mid-Market Digital",
          active_customers: 218330,
          avg_45d_spend_usd: 615.25,
          primary_contact_email: "accounts@pacificgoods.example",
          region: "Asia Pacific",
        },
      ],
      daysCertifiedAgo: 76,
    },
    {
      slug: "prd_cust_regional_churn_v2",
      name: "Regional Customer Churn Rate",
      domain: "Customer",
      description:
        "Monthly and rolling 45-day active customer churn rate segmented by geographic region, tier, and acquisition channel.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_1_LOW,
      requiredClearance: ClearanceLevel.INTERNAL,
      sensitiveColumns: [],
      ownerName: "Meera Kapoor",
      stewardEmail: "meera.kapoor@meridian-group.com",
      sourceClouds: ["GCP_BIGQUERY"],
      trustScore: 96,
      reuseCount: 328,
      monthlySubscribers: 41,
      costPer1kQueriesUsd: 0.03,
      freshnessSla: "1h",
      availabilitySla: "99.90%",
      contextKeys: ["metric.active_customer"],
      sampleQueryResult: [
        {
          region: "North America",
          month: "2026-11",
          opening_active: 194100,
          churned_customers: 3105,
          monthly_churn_pct: 1.6,
        },
        {
          region: "Europe (EEA)",
          month: "2026-11",
          opening_active: 144200,
          churned_customers: 2018,
          monthly_churn_pct: 1.4,
        },
        {
          region: "Asia Pacific",
          month: "2026-11",
          opening_active: 117800,
          churned_customers: 2473,
          monthly_churn_pct: 2.1,
        },
        {
          region: "Latin America",
          month: "2026-11",
          opening_active: 48900,
          churned_customers: 1173,
          monthly_churn_pct: 2.4,
        },
      ],
      daysCertifiedAgo: 68,
    },
    {
      slug: "prd_fin_reg_liquidity_qtr_v1",
      name: "Quarterly Regulatory Liquidity Summary",
      domain: "Finance",
      description:
        "Basel III LCR and NSFR counterparty exposure and treasury liquidity buffer summary with PII-protected tax and IBAN fields.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_3_REGULATORY_PII,
      requiredClearance: ClearanceLevel.RESTRICTED_PII,
      sensitiveColumns: [
        "counterparty_tax_id",
        "beneficiary_iban",
        "treasury_contact_email",
      ],
      ownerName: "Elena Rostova",
      stewardEmail: "elena.rostova@meridian-group.com",
      sourceClouds: ["SNOWFLAKE", "AZURE_FABRIC"],
      trustScore: 97,
      reuseCount: 144,
      monthlySubscribers: 19,
      costPer1kQueriesUsd: 0.09,
      freshnessSla: "4h",
      availabilitySla: "99.99%",
      contextKeys: [
        "rule.sox_financial_signoff",
        "rule.gdpr_eu_pii_masking",
        "rule.cross_border_residency",
      ],
      sampleQueryResult: [
        {
          entity_code: "MFRG-EU-01",
          basel_lcr_ratio: 138.4,
          hqla_usd_millions: 4280.5,
          counterparty_tax_id: "DE-812904412",
          beneficiary_iban: "DE89370400440532013000",
          treasury_contact_email: "desk-frankfurt@meridian-group.com",
        },
        {
          entity_code: "MFRG-US-02",
          basel_lcr_ratio: 142.1,
          hqla_usd_millions: 6150.0,
          counterparty_tax_id: "US-94-3829104",
          beneficiary_iban: "US00CHASE991002841",
          treasury_contact_email: "desk-ny@meridian-group.com",
        },
        {
          entity_code: "MFRG-SG-03",
          basel_lcr_ratio: 131.8,
          hqla_usd_millions: 2890.2,
          counterparty_tax_id: "SG-201948210K",
          beneficiary_iban: "SG44DBSS0091284410",
          treasury_contact_email: "desk-singapore@meridian-group.com",
        },
      ],
      daysCertifiedAgo: 61,
    },
    {
      slug: "prd_risk_fraud_feature_vec_v1",
      name: "Real-Time Fraud Feature Vector",
      domain: "Risk & Compliance",
      description:
        "Low-latency behavioral risk features combining Databricks streaming card velocity scores and BigQuery session anomaly signals.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_2_ELEVATED,
      requiredClearance: ClearanceLevel.CONFIDENTIAL,
      sensitiveColumns: ["tokenized_pan_prefix"],
      ownerName: "Dr. Ananya Rao",
      stewardEmail: "ananya.rao@meridian-group.com",
      sourceClouds: ["DATABRICKS", "GCP_BIGQUERY"],
      trustScore: 95,
      reuseCount: 267,
      monthlySubscribers: 28,
      costPer1kQueriesUsd: 0.06,
      freshnessSla: "5m",
      availabilitySla: "99.98%",
      contextKeys: [
        "metric.high_risk_transaction",
        "rule.pci_dss_card_redaction",
      ],
      sampleQueryResult: [
        {
          merchant_category: "Cross-Border Digital Goods",
          velocity_1h_avg: 4.8,
          high_risk_rate_pct: 1.92,
          tokenized_pan_prefix: "tok_4111_992a",
          model_version: "risk_v4.0",
        },
        {
          merchant_category: "Luxury Retail POS",
          velocity_1h_avg: 1.4,
          high_risk_rate_pct: 0.68,
          tokenized_pan_prefix: "tok_5500_318b",
          model_version: "risk_v4.0",
        },
        {
          merchant_category: "Corporate Treasury Wire",
          velocity_1h_avg: 2.1,
          high_risk_rate_pct: 0.44,
          tokenized_pan_prefix: "tok_wire_774c",
          model_version: "risk_v4.0",
        },
      ],
      daysCertifiedAgo: 54,
    },
    {
      slug: "prd_risk_eu_kyc_audit_v2",
      name: "EU Customer Identity & KYC Audit",
      domain: "Risk & Compliance",
      description:
        "GDPR-governed identity verification ledger containing EU customer emails, KYC officer notes, and national ID hashes.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_3_REGULATORY_PII,
      requiredClearance: ClearanceLevel.RESTRICTED_PII,
      sensitiveColumns: [
        "customer_email",
        "national_id_hash",
        "kyc_officer_phone",
      ],
      ownerName: "Claire Dubois",
      stewardEmail: "claire.dubois@meridian-group.com",
      sourceClouds: ["GCP_BIGQUERY", "DATABRICKS"],
      trustScore: 96,
      reuseCount: 89,
      monthlySubscribers: 14,
      costPer1kQueriesUsd: 0.08,
      freshnessSla: "30m",
      availabilitySla: "99.95%",
      contextKeys: [
        "rule.gdpr_eu_pii_masking",
        "rule.cross_border_residency",
      ],
      sampleQueryResult: [
        {
          jurisdiction: "Germany (BaFin)",
          kyc_status: "VERIFIED",
          customer_email: "l.schmidt@rhein-handel.example",
          national_id_hash: "eu_id_9f82b1c40",
          kyc_officer_phone: "+49-69-555-0142",
        },
        {
          jurisdiction: "France (ACPR)",
          kyc_status: "VERIFIED",
          customer_email: "c.moreau@lumiere-finance.example",
          national_id_hash: "eu_id_4c10e8a19",
          kyc_officer_phone: "+33-1-555-0188",
        },
        {
          jurisdiction: "Netherlands (DNB)",
          kyc_status: "REVIEW_DUE",
          customer_email: "j.dekker@nordsea-logistics.example",
          national_id_hash: "eu_id_7d22a5e03",
          kyc_officer_phone: "+31-20-555-0193",
        },
      ],
      daysCertifiedAgo: 47,
    },
    {
      slug: "prd_sc_apac_lead_time_v2",
      name: "APAC Supply Chain Lead-Time Index",
      domain: "Supply Chain",
      description:
        "End-to-end supplier transit and warehouse turnaround index across Singapore, Tokyo, Mumbai, and Sydney hubs.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_1_LOW,
      requiredClearance: ClearanceLevel.INTERNAL,
      sensitiveColumns: [],
      ownerName: "Kenji Takahashi",
      stewardEmail: "kenji.takahashi@meridian-group.com",
      sourceClouds: ["AWS_REDSHIFT", "AZURE_FABRIC"],
      trustScore: 94,
      reuseCount: 205,
      monthlySubscribers: 31,
      costPer1kQueriesUsd: 0.03,
      freshnessSla: "1h",
      availabilitySla: "99.90%",
      contextKeys: [
        "metric.fulfillment_sla_breach",
        "memory.legacy_erp_null_sku",
        "rule.cross_border_residency",
      ],
      sampleQueryResult: [
        {
          hub_city: "Singapore",
          avg_lead_time_hours: 18.4,
          on_time_dispatch_pct: 97.8,
          active_skus: 14820,
        },
        {
          hub_city: "Tokyo",
          avg_lead_time_hours: 21.2,
          on_time_dispatch_pct: 96.4,
          active_skus: 11290,
        },
        {
          hub_city: "Mumbai",
          avg_lead_time_hours: 26.7,
          on_time_dispatch_pct: 94.1,
          active_skus: 16410,
        },
        {
          hub_city: "Sydney",
          avg_lead_time_hours: 24.5,
          on_time_dispatch_pct: 95.3,
          active_skus: 9380,
        },
      ],
      daysCertifiedAgo: 42,
    },
    {
      slug: "prd_sc_fulfillment_sla_v1",
      name: "Global Fulfillment SLA Breach Tracker",
      domain: "Supply Chain",
      description:
        "Daily operational exception ledger flagging orders exceeding the 48-hour warehouse promise window after legacy null-SKU cleanup.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_1_LOW,
      requiredClearance: ClearanceLevel.INTERNAL,
      sensitiveColumns: [],
      ownerName: "Kenji Takahashi",
      stewardEmail: "kenji.takahashi@meridian-group.com",
      sourceClouds: ["AWS_REDSHIFT"],
      trustScore: 93,
      reuseCount: 176,
      monthlySubscribers: 24,
      costPer1kQueriesUsd: 0.03,
      freshnessSla: "30m",
      availabilitySla: "99.90%",
      contextKeys: [
        "metric.fulfillment_sla_breach",
        "memory.legacy_erp_null_sku",
      ],
      sampleQueryResult: [
        {
          region: "North America",
          total_shipments: 48210,
          sla_breach_count: 612,
          breach_rate_pct: 1.27,
        },
        {
          region: "Europe (EEA)",
          total_shipments: 36940,
          sla_breach_count: 406,
          breach_rate_pct: 1.1,
        },
        {
          region: "Asia Pacific",
          total_shipments: 41500,
          sla_breach_count: 788,
          breach_rate_pct: 1.9,
        },
      ],
      daysCertifiedAgo: 35,
    },
    {
      slug: "prd_mkt_campaign_roi_v2",
      name: "Multi-Touch Marketing Attribution & ROI",
      domain: "Marketing",
      description:
        "Channel-level CAC, pipeline attribution, and 36-month Customer Lifetime Value ratio across paid, partner, and organic touchpoints.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_1_LOW,
      requiredClearance: ClearanceLevel.INTERNAL,
      sensitiveColumns: [],
      ownerName: "Meera Kapoor",
      stewardEmail: "meera.kapoor@meridian-group.com",
      sourceClouds: ["GCP_BIGQUERY"],
      trustScore: 92,
      reuseCount: 294,
      monthlySubscribers: 37,
      costPer1kQueriesUsd: 0.03,
      freshnessSla: "2h",
      availabilitySla: "99.90%",
      contextKeys: ["metric.customer_lifetime_value", "metric.active_customer"],
      sampleQueryResult: [
        {
          channel: "Enterprise Partner Referral",
          spend_usd: 420000,
          attributed_ltv_usd: 2940000,
          roas_multiple: 7.0,
        },
        {
          channel: "Executive Field Events",
          spend_usd: 310000,
          attributed_ltv_usd: 1798000,
          roas_multiple: 5.8,
        },
        {
          channel: "Paid Search & LinkedIn",
          spend_usd: 540000,
          attributed_ltv_usd: 2268000,
          roas_multiple: 4.2,
        },
      ],
      daysCertifiedAgo: 28,
    },
    {
      slug: "prd_mkt_nrr_cohort_v3",
      name: "Enterprise NRR & Cohort Expansion",
      domain: "Marketing",
      description:
        "Cohort expansion, cross-sell velocity, and Net Revenue Retention bridged between digital product usage and Snowflake billing.",
      status: ProductStatus.CERTIFIED,
      riskTier: RiskTier.TIER_2_ELEVATED,
      requiredClearance: ClearanceLevel.CONFIDENTIAL,
      sensitiveColumns: [],
      ownerName: "Marcus Vance",
      stewardEmail: "marcus.vance@meridian-group.com",
      sourceClouds: ["SNOWFLAKE", "GCP_BIGQUERY"],
      trustScore: 97,
      reuseCount: 241,
      monthlySubscribers: 33,
      costPer1kQueriesUsd: 0.04,
      freshnessSla: "1h",
      availabilitySla: "99.95%",
      contextKeys: [
        "metric.net_revenue_retention",
        "metric.customer_lifetime_value",
      ],
      sampleQueryResult: [
        {
          cohort_quarter: "2025-Q4",
          starting_arr_usd: 9400000,
          net_revenue_retention_pct: 116.4,
          cross_sell_attach_pct: 38.2,
        },
        {
          cohort_quarter: "2026-Q1",
          starting_arr_usd: 10850000,
          net_revenue_retention_pct: 118.9,
          cross_sell_attach_pct: 41.5,
        },
        {
          cohort_quarter: "2026-Q2",
          starting_arr_usd: 11620000,
          net_revenue_retention_pct: 114.7,
          cross_sell_attach_pct: 36.8,
        },
      ],
      daysCertifiedAgo: 19,
    },
  ];

  const products = [];
  for (const item of productsInput) {
    const cloudIds = item.sourceClouds.map(
      (provider) => adapterByProvider[provider as CloudProvider].id
    );
    const ctxIds = item.contextKeys.map((key) => nodeByKey[key].id);
    const contractYaml = buildContractYaml({
      slug: item.slug,
      name: item.name,
      domain: item.domain,
      owner: item.ownerName,
      stewardEmail: item.stewardEmail,
      riskTier: item.riskTier,
      freshnessSla: item.freshnessSla,
      availabilitySla: item.availabilitySla,
      costPer1k: item.costPer1kQueriesUsd,
      clouds: item.sourceClouds,
      contextKeys: item.contextKeys,
      sensitiveColumns: item.sensitiveColumns,
    });

    const created = await prisma.dataProduct.create({
      data: {
        slug: item.slug,
        name: item.name,
        domain: item.domain,
        description: item.description,
        status: item.status,
        riskTier: item.riskTier,
        requiredClearance: item.requiredClearance,
        sensitiveColumns: item.sensitiveColumns,
        ownerName: item.ownerName,
        stewardEmail: item.stewardEmail,
        sourceCloudIds: cloudIds,
        trustScore: item.trustScore,
        reuseCount: item.reuseCount,
        monthlySubscribers: item.monthlySubscribers,
        subscribedPersonaIds: [personaByRole[PersonaRole.ANALYST].id],
        costPer1kQueriesUsd: item.costPer1kQueriesUsd,
        freshnessSla: item.freshnessSla,
        availabilitySla: item.availabilitySla,
        contractYaml,
        contractHash: sha256(contractYaml),
        sampleQueryResult: item.sampleQueryResult,
        contextNodeIds: ctxIds,
        createdAt: daysAgo(item.daysCertifiedAgo + 2),
        certifiedAt: daysAgo(item.daysCertifiedAgo),
      },
    });
    products.push(created);
  }

  const productBySlug = Object.fromEntries(products.map((p) => [p.slug, p]));

  // 5. Pending Build Requests in Supervision Queue (4)
  await Promise.all([
    // 1 Tier-1 Low Risk (auto-approved, awaiting post-audit confirmation)
    prisma.buildRequest.create({
      data: {
        requesterId: personaByRole[PersonaRole.BUSINESS_USER].id,
        naturalLanguagePrompt:
          "Weekly warehouse SKU stockout rate across APAC hubs excluding null SKU adjustments",
        intentSummary:
          "Aggregate weekly out-of-stock SKU ratios across APAC fulfillment hubs using Legacy ERP Null-SKU memory rules.",
        proposedProductSlug: "prd_sc_apac_sku_stockout_v1",
        proposedProductName: "APAC Weekly SKU Stockout Rate",
        proposedDomain: "Supply Chain",
        resolutionPath: ResolutionPath.BUILD_NEW,
        targetCloudId: adapterByProvider[CloudProvider.AWS_REDSHIFT].id,
        riskTier: RiskTier.TIER_1_LOW,
        status: BuildRequestStatus.AWAITING_POST_AUDIT,
        estimatedCostPer1kUsd: 0.03,
        agentPlanSteps: {
          adapterRationale:
            "Executing on AWS Redshift via Redshift Q Adapter — 92% of APAC inventory ledger rows reside here; 0 GB copied.",
          generatedSql: `SELECT
  DATE_TRUNC('week', snapshot_date) AS stock_week,
  hub_city,
  COUNT(CASE WHEN on_hand_qty = 0 THEN sku_id END)::FLOAT / NULLIF(COUNT(sku_id), 0) AS stockout_rate
FROM supply_chain.inventory_daily
WHERE region = 'APAC' AND sku_id IS NOT NULL AND sku_id <> '-1'
GROUP BY 1, 2;`,
          checks: [
            {
              name: "Context Alignment Check",
              status: "PASSED",
              detail: "100% — Applied memory.legacy_erp_null_sku",
            },
            {
              name: "Duplicate Detection",
              status: "PASSED",
              detail: "Max overlap 42% (below 75% threshold)",
            },
            {
              name: "PII & Regulatory Classification",
              status: "PASSED",
              detail: "No personal or regulated fields detected",
            },
            {
              name: "Cross-Cloud Policy Parity",
              status: "PASSED",
              detail: "AWS Lake Formation region lock verified",
            },
            {
              name: "Data Quality & Freshness Simulation",
              status: "PASSED",
              detail: "0.00% null keys, 380ms execution",
            },
            {
              name: "Zero-Touch Tier 1 Auto-Approval",
              status: "PASSED",
              detail: "Eligible for automated post-audit confirmation",
            },
          ],
          steps: [
            { step: "Schema Discovery", state: "COMPLETED" },
            { step: "Context Binding", state: "COMPLETED" },
            { step: "SQL Generation", state: "COMPLETED" },
            { step: "Trust Engine Suite", state: "COMPLETED" },
          ],
        },
        engineerApproval: {
          mode: "AUTO_APPROVED_TIER_1",
          approvedAt: daysAgo(0, -3).toISOString(),
        },
        createdAt: daysAgo(0, -4),
      },
    }),

    // 2 Tier-2 Elevated (ready for Data Engineer diff review & publish)
    prisma.buildRequest.create({
      data: {
        requesterId: personaByRole[PersonaRole.ANALYST].id,
        naturalLanguagePrompt:
          "Cross-cloud B2B net revenue margin by industry vertical for Q4 executive review",
        intentSummary:
          "Join Snowflake net revenue tables with Azure Fabric ERP cost-of-goods records using ECB spot FX and fiscal 4-4-5 cutover memory.",
        proposedProductSlug: "prd_fin_b2b_vertical_margin_v1",
        proposedProductName: "B2B Net Revenue Margin by Industry Vertical",
        proposedDomain: "Finance",
        resolutionPath: ResolutionPath.BUILD_NEW,
        targetCloudId: adapterByProvider[CloudProvider.SNOWFLAKE].id,
        riskTier: RiskTier.TIER_2_ELEVATED,
        status: BuildRequestStatus.AWAITING_ENGINEER,
        estimatedCostPer1kUsd: 0.05,
        agentPlanSteps: {
          adapterRationale:
            "Executing on Snowflake via Snowflake CoWork Adapter — 86% of general ledger billing rows reside in FINANCE_CORE.",
          generatedSql: `SELECT
  c.industry_vertical,
  SUM(r.net_revenue_usd) AS net_revenue_usd,
  SUM(r.net_revenue_usd - g.direct_cogs_usd) / NULLIF(SUM(r.net_revenue_usd), 0) AS net_margin_ratio
FROM FINANCE_CORE.FACT_NET_REVENUE_DAILY r
JOIN FINANCE_CORE.DIM_B2B_ACCOUNTS c ON r.account_id = c.account_id
JOIN ERP_FEDERATED.COGS_SUMMARY g ON r.ledger_id = g.ledger_id
GROUP BY 1;`,
          checks: [
            {
              name: "Context Alignment Check",
              status: "PASSED",
              detail:
                "99% — Bound metric.net_revenue_retention & memory.fx_normalization_std",
            },
            {
              name: "Duplicate Detection",
              status: "PASSED",
              detail: "Max overlap 61% with prd_fin_net_revenue_daily_v2",
            },
            {
              name: "PII & Regulatory Classification",
              status: "PASSED",
              detail: "Aggregate commercial metrics only; Confidential tier",
            },
            {
              name: "Cross-Cloud Policy Parity",
              status: "PASSED",
              detail: "Snowflake + Azure Fabric RLS rules aligned",
            },
            {
              name: "Data Quality & Freshness Simulation",
              status: "PASSED",
              detail: "0.00% null keys, 410ms execution",
            },
            {
              name: "Contract SLA Verification",
              status: "PASSED",
              detail: "15m freshness SLA validated against upstream schedule",
            },
          ],
          steps: [
            { step: "Schema Discovery", state: "COMPLETED" },
            { step: "Context Binding", state: "COMPLETED" },
            { step: "SQL & dbt Generation", state: "COMPLETED" },
            { step: "Trust Engine Suite", state: "COMPLETED" },
          ],
        },
        createdAt: daysAgo(1, -2),
      },
    }),

    prisma.buildRequest.create({
      data: {
        requesterId: personaByRole[PersonaRole.DATA_SCIENTIST].id,
        naturalLanguagePrompt:
          "Mobile checkout conversion versus card-decline latency correlation by payment rail",
        intentSummary:
          "Build analytical feature mart on Databricks correlating mobile checkout completion with processor response latency.",
        proposedProductSlug: "prd_risk_checkout_latency_corr_v1",
        proposedProductName: "Mobile Checkout & Card-Decline Latency Index",
        proposedDomain: "Risk & Compliance",
        resolutionPath: ResolutionPath.BUILD_NEW,
        targetCloudId: adapterByProvider[CloudProvider.DATABRICKS].id,
        riskTier: RiskTier.TIER_2_ELEVATED,
        status: BuildRequestStatus.AWAITING_ENGINEER,
        estimatedCostPer1kUsd: 0.06,
        agentPlanSteps: {
          adapterRationale:
            "Executing on Databricks via Databricks Genie Adapter — streaming telemetry and tokenized card logs live in Unity Catalog.",
          generatedSql: `SELECT
  payment_rail,
  PERCENTILE_APPROX(auth_latency_ms, 0.95) AS p95_latency_ms,
  AVG(CASE WHEN auth_status = 'APPROVED' THEN 1.0 ELSE 0.0 END) AS approval_rate
FROM risk_catalog.silver.scored_transactions
WHERE channel = 'MOBILE_APP'
GROUP BY 1;`,
          checks: [
            {
              name: "Context Alignment Check",
              status: "PASSED",
              detail: "98% — Applied rule.pci_dss_card_redaction",
            },
            {
              name: "Duplicate Detection",
              status: "PASSED",
              detail: "Max overlap 54% with prd_risk_fraud_feature_vec_v1",
            },
            {
              name: "PII & Regulatory Classification",
              status: "PASSED",
              detail: "PAN pre-tokenized; zero raw cardholder fields",
            },
            {
              name: "Cross-Cloud Policy Parity",
              status: "PASSED",
              detail: "Unity Catalog + BigQuery DLP parity matched",
            },
            {
              name: "Data Quality & Freshness Simulation",
              status: "PASSED",
              detail: "0.00% null keys, 490ms execution",
            },
            {
              name: "Contract SLA Verification",
              status: "PASSED",
              detail: "15m freshness SLA confirmed",
            },
          ],
          steps: [
            { step: "Schema Discovery", state: "COMPLETED" },
            { step: "Context Binding", state: "COMPLETED" },
            { step: "Spark SQL Generation", state: "COMPLETED" },
            { step: "Trust Engine Suite", state: "COMPLETED" },
          ],
        },
        createdAt: daysAgo(1, -6),
      },
    }),

    // 1 Tier-3 Regulatory PII (requires dual sign-off from Engineer + Data Owner)
    prisma.buildRequest.create({
      data: {
        requesterId: personaByRole[PersonaRole.ANALYST].id,
        naturalLanguagePrompt:
          "EU customer email engagement and Basel III credit exposure cohort with residency controls",
        intentSummary:
          "Create GDPR-masked EU credit cohort view binding customer_email and Basel III exposure ratios with mandatory dual sign-off.",
        proposedProductSlug: "prd_risk_eu_basel_credit_cohort_v1",
        proposedProductName: "EU Customer Email & Basel III Exposure Cohort",
        proposedDomain: "Risk & Compliance",
        resolutionPath: ResolutionPath.BUILD_NEW,
        targetCloudId: adapterByProvider[CloudProvider.GCP_BIGQUERY].id,
        riskTier: RiskTier.TIER_3_REGULATORY_PII,
        status: BuildRequestStatus.AWAITING_DUAL_SIGNOFF,
        estimatedCostPer1kUsd: 0.09,
        agentPlanSteps: {
          adapterRationale:
            "Executing on GCP BigQuery (europe-west1) via BigQuery Data Agent — EU residency lock enforced; zero cross-border movement.",
          generatedSql: `SELECT
  cohort_tier,
  SAFE.MASK_EMAIL(customer_email) AS customer_email_masked,
  AVG(basel_exposure_ratio) AS avg_exposure_ratio,
  COUNT(DISTINCT account_id) AS verified_customers
FROM meridian_eu.basel_credit_exposure
WHERE kyc_status = 'VERIFIED'
GROUP BY 1, 2;`,
          checks: [
            {
              name: "Context Alignment Check",
              status: "PASSED",
              detail:
                "99% — Uses Active Customer v2.4 + GDPR EU PII Masking + Basel III",
            },
            {
              name: "Duplicate Detection",
              status: "PASSED",
              detail: "Max overlap 48% (no existing combined Basel+Email view)",
            },
            {
              name: "PII & Regulatory Classification",
              status: "PASSED",
              detail:
                "Detected customer_email + Basel III -> Auto-masked & escalated to TIER_3",
            },
            {
              name: "Cross-Cloud Policy Parity",
              status: "PASSED",
              detail: "BigQuery Policy Tags + Snowflake Dynamic Masking matched",
            },
            {
              name: "Data Quality & Freshness Simulation",
              status: "PASSED",
              detail: "0.00% null keys, 355ms execution in europe-west1",
            },
            {
              name: "Dual Governance Gate",
              status: "PASSED",
              detail:
                "Requires BOTH Data Engineer AND Data Owner sign-off before publish",
            },
          ],
          steps: [
            { step: "Schema Discovery", state: "COMPLETED" },
            { step: "Context & PII Binding", state: "COMPLETED" },
            { step: "Policy-Tagged SQL", state: "COMPLETED" },
            { step: "Dual Sign-Off Routing", state: "COMPLETED" },
          ],
        },
        createdAt: daysAgo(2, -1),
      },
    }),
  ]);

  // 6. 90 Days of Deterministic Realistic Metering Events (360 events: 4/day across 90 days)
  const productCycle = [
    productBySlug["prd_fin_net_revenue_daily_v2"],
    productBySlug["prd_rev_active_customers_v3"],
    productBySlug["prd_cust_regional_churn_v2"],
    productBySlug["prd_risk_fraud_feature_vec_v1"],
    productBySlug["prd_sc_apac_lead_time_v2"],
    productBySlug["prd_mkt_campaign_roi_v2"],
    productBySlug["prd_mkt_nrr_cohort_v3"],
    productBySlug["prd_sc_fulfillment_sla_v1"],
    productBySlug["prd_fin_reg_liquidity_qtr_v1"],
    productBySlug["prd_risk_eu_kyc_audit_v2"],
  ];

  const meteringRows = [];
  for (let day = 89; day >= 0; day--) {
    // Smooth adoption growth curve from day 89 (early) -> day 0 (current)
    const progress = (89 - day) / 89; // 0.0 -> 1.0
    const seasonalWave = Math.sin((89 - day) * 0.35) * 0.12;
    const volumeScale = 1 + progress * 1.45 + seasonalWave;

    const dailyProfiles = [
      {
        consumer: personaByRole[PersonaRole.BUSINESS_USER],
        consumerType: ConsumerType.HUMAN,
        action: MeteringAction.QUERY,
        baseCost: 0.48,
        baseLatency: 290,
        product: productCycle[day % 10],
      },
      {
        consumer: personaByRole[PersonaRole.ANALYST],
        consumerType: ConsumerType.BI_TOOL,
        action: MeteringAction.QUERY,
        baseCost: 0.72,
        baseLatency: 360,
        product: productCycle[(day * 3 + 2) % 10],
      },
      {
        consumer: personaByRole[PersonaRole.DATA_SCIENTIST],
        consumerType: ConsumerType.HUMAN,
        action: day % 5 === 0 ? MeteringAction.EXPORT : MeteringAction.QUERY,
        baseCost: 0.64,
        baseLatency: 430,
        product: productCycle[(day * 7 + 4) % 10],
      },
      {
        consumer: personaByRole[PersonaRole.AI_AGENT],
        consumerType: ConsumerType.AI_AGENT,
        action:
          day % 9 === 0
            ? MeteringAction.AGENT_BUILD
            : day % 7 === 0
              ? MeteringAction.SUBSCRIBE
              : MeteringAction.QUERY,
        baseCost: day % 9 === 0 ? 1.85 : 0.54 + progress * 0.55,
        baseLatency: 245,
        product: productCycle[(day * 5 + 1) % 10],
      },
    ];

    for (let idx = 0; idx < dailyProfiles.length; idx++) {
      const prof = dailyProfiles[idx];
      const costUsd = Number((prof.baseCost * volumeScale).toFixed(2));
      const latencyMs = Math.round(
        prof.baseLatency - progress * 45 + ((day + idx) % 4) * 14
      );
      const policyPassed = !(
        day % 19 === 0 &&
        prof.consumer.role === PersonaRole.BUSINESS_USER &&
        prof.product.requiredClearance === ClearanceLevel.RESTRICTED_PII
      );

      meteringRows.push({
        productId: prof.product.id,
        consumerId: prof.consumer.id,
        consumerType: prof.consumerType,
        action: prof.action,
        costUsd,
        latencyMs,
        policyCheckPassed: policyPassed,
        timestamp: daysAgo(day, idx * 3 + 2),
      });
    }
  }

  await prisma.meteringEvent.createMany({ data: meteringRows });

  // 7. Realistic Immutable Audit Log History across 90 days (48 entries)
  const auditTemplates = [
    {
      actor: personaByRole[PersonaRole.BUSINESS_USER],
      eventType: "CERTIFIED_QUERY",
      summary:
        "Resolved plain-language revenue question strictly via Certified Product prd_fin_net_revenue_daily_v2.",
      cloudAdapter: "Snowflake",
      productSlug: "prd_fin_net_revenue_daily_v2",
      contractVersion: "v2.0",
      policyOutcome: "ALLOWED",
    },
    {
      actor: personaByRole[PersonaRole.ANALYST],
      eventType: "DUPLICATE_FLAGGED",
      summary:
        "Blocked duplicate build for 'Monthly churn rate by region' — 91% overlap with prd_cust_regional_churn_v2.",
      cloudAdapter: "GCP BigQuery",
      productSlug: "prd_cust_regional_churn_v2",
      contractVersion: "v2.0",
      policyOutcome: "WARN_REUSED",
    },
    {
      actor: personaByRole[PersonaRole.BUSINESS_USER],
      eventType: "POLICY_REDACTION",
      summary:
        "Masked counterparty_tax_id, beneficiary_iban, and treasury_contact_email for INTERNAL clearance preview.",
      cloudAdapter: "Snowflake",
      productSlug: "prd_fin_reg_liquidity_qtr_v1",
      contractVersion: "v1.0",
      policyOutcome: "REDACTED_PII",
    },
    {
      actor: personaByRole[PersonaRole.AI_AGENT],
      eventType: "MCP_TOOL_QUERY",
      summary:
        "Autonomous copilot executed metered MCP query against Enterprise Active Customer 360.",
      cloudAdapter: "GCP BigQuery",
      productSlug: "prd_rev_active_customers_v3",
      contractVersion: "v3.0",
      policyOutcome: "ALLOWED",
    },
    {
      actor: personaByRole[PersonaRole.DATA_ENGINEER],
      eventType: "TIER_1_AUTO_APPROVED",
      summary:
        "Zero-touch Trust Engine approved Tier-1 APAC SKU Stockout build and routed to post-audit queue.",
      cloudAdapter: "AWS Redshift",
      productSlug: "prd_sc_apac_sku_stockout_v1",
      contractVersion: "v1.0",
      policyOutcome: "AUTO_APPROVED",
    },
    {
      actor: personaByRole[PersonaRole.DATA_ENGINEER],
      eventType: "TIER_3_DUAL_SIGNOFF_REQUIRED",
      summary:
        "Escalated EU Customer Email & Basel III Exposure Cohort to TIER_3_REGULATORY_PII; dual sign-off locked.",
      cloudAdapter: "GCP BigQuery",
      productSlug: "prd_risk_eu_basel_credit_cohort_v1",
      contractVersion: "v1.0",
      policyOutcome: "HOLD_DUAL_SIGNOFF",
    },
    {
      actor: personaByRole[PersonaRole.DATA_ENGINEER],
      eventType: "POLICY_DRIFT_DETECTED",
      summary:
        "Detected AWS Lake Formation drift on GDPR EU PII Masking rule in us-west-2 Redshift cluster.",
      cloudAdapter: "AWS Redshift",
      productSlug: "prd_sc_apac_lead_time_v2",
      contractVersion: "v2.0",
      policyOutcome: "DRIFT_DETECTED",
    },
    {
      actor: personaByRole[PersonaRole.DATA_SCIENTIST],
      eventType: "SUBSCRIPTION_CREATED",
      summary:
        "Subscribed Fraud & Risk Modeling workspace to Real-Time Fraud Feature Vector (5m SLA).",
      cloudAdapter: "Databricks",
      productSlug: "prd_risk_fraud_feature_vec_v1",
      contractVersion: "v1.0",
      policyOutcome: "ALLOWED",
    },
  ];

  // 7. Realistic Immutable Hash-Chained Audit Log History across 90 days (48 entries)
  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < 48; i++) {
      const tpl = auditTemplates[i % auditTemplates.length];
      // Chronological order from oldest (89 days ago, seqNumber=1) to newest (today, seqNumber=48)
      const dayOffset = Math.floor(((47 - i) * 89) / 47);
      const isDualGovernanceEvent = tpl.eventType === "TIER_3_DUAL_SIGNOFF_REQUIRED";
      const actor = isDualGovernanceEvent && i % 2 === 1 ? dataOwnerPersona : tpl.actor;

      await appendImmutableAuditLog(tx, {
        actorId: actor.id,
        actorName: actor.name,
        personaRole: isDualGovernanceEvent && i % 2 === 1 ? "DATA_OWNER" : actor.role,
        eventType: tpl.eventType,
        summary: tpl.summary,
        cloudAdapter: tpl.cloudAdapter,
        productSlug: tpl.productSlug,
        contractVersion: tpl.contractVersion,
        policyOutcome: tpl.policyOutcome,
        requestId: `req_seed_${String(i + 1).padStart(4, "0")}`,
        metadata: {
          enterprise: "Meridian Financial & Retail Group",
          zeroDataMovement: true,
          sequenceIndex: i + 1,
        },
        timestamp: daysAgo(dayOffset, (i % 6) * 2),
      });
    }
  });

  const auditChain = await verifyAuditChain(prisma);
  if (!auditChain.intact) {
    throw new Error(
      `Audit hash chain verification failed after seeding: broken=${auditChain.brokenEntryIds.join(",")}`
    );
  }

  const counts = {
    personas: await prisma.userPersona.count(),
    dataOwners: await prisma.userPersona.count({ where: { isDataOwner: true } }),
    cloudAdapters: await prisma.cloudAdapter.count(),
    contextNodes: await prisma.contextNode.count(),
    dataProducts: await prisma.dataProduct.count(),
    buildRequests: await prisma.buildRequest.count(),
    meteringEvents: await prisma.meteringEvent.count(),
    auditLogs: await prisma.auditLog.count(),
    auditChain,
  };

  console.log("Meridian Financial & Retail Group seed complete:", counts);
}

main()
  .catch((err) => {
    console.error("Seed error:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
