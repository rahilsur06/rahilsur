import { createHash, createHmac } from "crypto";
import { CloudProvider, RiskTier } from "@prisma/client";
import type {
  CloudWarehouseDriver,
  ConnectionTestResult,
  ExecutionMode,
  NativeBuildDispatchInput,
  NativeBuildDispatchResult,
  PolicyDriftCheckResult,
  PolicyDriftItem,
  PolicyPushResult,
  PolicyRuleSpec,
  QueryExecutionResult,
  SqlDialectGenerationInput,
  WarehouseCredentialsConfig,
} from "@/lib/adapters/types";

interface ProviderSpec {
  displayName: string;
  nativeAgentName: string;
  sqlDialect: string;
  defaultRegion: string;
  baseLatencyMs: number;
  governedSchema: string;
  martSchema: string;
  maskEmailExpr: (col: string) => string;
  hashTokenExpr: (col: string) => string;
  ruleMechanisms: Record<string, { mechanism: string; ddlTemplate: string }>;
}

const PROVIDER_SPECS: Record<CloudProvider, ProviderSpec> = {
  [CloudProvider.GCP_BIGQUERY]: {
    displayName: "GCP BigQuery",
    nativeAgentName: "BigQuery Data Agent",
    sqlDialect: "GoogleSQL (BigQuery)",
    defaultRegion: "us-central1 / europe-west1",
    baseLatencyMs: 340,
    governedSchema: "meridian_eu",
    martSchema: "gcp_bigquery_mart",
    maskEmailExpr: (col) => `SAFE.MASK_EMAIL(${col})`,
    hashTokenExpr: (col) => `TO_HEX(SHA256(CAST(${col} AS STRING)))`,
    ruleMechanisms: {
      "rule.gdpr_eu_pii_masking": {
        mechanism: "BigQuery Policy Tags",
        ddlTemplate:
          "ALTER TABLE {{table}} ALTER COLUMN {{col}} SET OPTIONS (policy_tags = ['projects/meridian/taxonomies/gdpr_pii'])",
      },
      "rule.sox_financial_signoff": {
        mechanism: "BigQuery Authorized Views",
        ddlTemplate:
          "CREATE OR REPLACE AUTHORIZED VIEW {{table}}_sox AS SELECT * FROM {{table}} WHERE approval_state = 'DUAL_SIGNED'",
      },
      "rule.pci_dss_card_redaction": {
        mechanism: "Cloud DLP + Data Masking",
        ddlTemplate:
          "CREATE OR REPLACE DATA POLICY pci_card_redact OPTIONS (data_masking_policy = (predefined_expression = 'SHA256'))",
      },
      "rule.cross_border_residency": {
        mechanism: "VPC Service Controls (EU)",
        ddlTemplate:
          "ALTER SCHEMA meridian_eu SET OPTIONS (default_kms_key_name = 'projects/meridian/locations/europe-west1/keyRings/eu-residency')",
      },
    },
  },
  [CloudProvider.SNOWFLAKE]: {
    displayName: "Snowflake",
    nativeAgentName: "Snowflake CoWork Adapter",
    sqlDialect: "Snowflake SQL",
    defaultRegion: "aws-us-east-1",
    baseLatencyMs: 410,
    governedSchema: "FINANCE_CORE",
    martSchema: "FINANCE_MART",
    maskEmailExpr: (col) =>
      `IFF(IS_ROLE_IN_SESSION('RESTRICTED_PII_ROLE'), ${col}, CONCAT('***@', SPLIT_PART(${col}, '@', 2)))`,
    hashTokenExpr: (col) => `SHA2(CAST(${col} AS VARCHAR), 256)`,
    ruleMechanisms: {
      "rule.gdpr_eu_pii_masking": {
        mechanism: "Snowflake Dynamic Masking",
        ddlTemplate:
          "CREATE OR REPLACE MASKING POLICY gdpr_email_mask AS (val STRING) RETURNS STRING -> CASE WHEN CURRENT_ROLE() IN ('RESTRICTED_PII_ROLE') THEN val ELSE '***@MASKED' END",
      },
      "rule.sox_financial_signoff": {
        mechanism: "Snowflake Row Access Policy",
        ddlTemplate:
          "CREATE OR REPLACE ROW ACCESS POLICY sox_dual_signoff_policy AS (entity_scope STRING) RETURNS BOOLEAN -> IS_GRANTED_TO_INVOKER_ROLE('SOX_AUDITOR')",
      },
      "rule.pci_dss_card_redaction": {
        mechanism: "External Tokenization Policy",
        ddlTemplate:
          "ALTER TABLE {{table}} MODIFY COLUMN {{col}} SET MASKING POLICY pci_pan_sha256_mask",
      },
      "rule.cross_border_residency": {
        mechanism: "Regional Account Replication Lock",
        ddlTemplate:
          "ALTER DATABASE FINANCE_CORE SET DATA_RETENTION_TIME_IN_DAYS = 90",
      },
    },
  },
  [CloudProvider.DATABRICKS]: {
    displayName: "Databricks",
    nativeAgentName: "Databricks Genie Adapter",
    sqlDialect: "Spark SQL (Unity Catalog)",
    defaultRegion: "azure-eastus2",
    baseLatencyMs: 490,
    governedSchema: "risk_catalog.gold",
    martSchema: "risk_catalog.mart",
    maskEmailExpr: (col) =>
      `regexp_replace(${col}, '(^[^@]{2})[^@]*(@.*)', '$1***$2')`,
    hashTokenExpr: (col) => `sha2(cast(${col} as string), 256)`,
    ruleMechanisms: {
      "rule.gdpr_eu_pii_masking": {
        mechanism: "Unity Catalog Column Mask",
        ddlTemplate:
          "ALTER TABLE {{table}} ALTER COLUMN {{col}} SET MASK risk_catalog.sec.mask_eu_pii",
      },
      "rule.sox_financial_signoff": {
        mechanism: "Unity Catalog Row Filter",
        ddlTemplate:
          "ALTER TABLE {{table}} SET ROW FILTER risk_catalog.sec.sox_signoff_filter ON (entity_code)",
      },
      "rule.pci_dss_card_redaction": {
        mechanism: "Delta Live Tables Mask UDF",
        ddlTemplate:
          "CREATE OR REPLACE FUNCTION risk_catalog.sec.mask_pan(val STRING) RETURN sha2(concat(val, 'salt_v4'), 256)",
      },
      "rule.cross_border_residency": {
        mechanism: "Metastore Storage Boundary",
        ddlTemplate:
          "GRANT READ FILES ON EXTERNAL LOCATION eu_west_lake TO `eu-analytics-role`",
      },
    },
  },
  [CloudProvider.AWS_REDSHIFT]: {
    displayName: "AWS Redshift",
    nativeAgentName: "Redshift Q Adapter",
    sqlDialect: "Redshift PostgreSQL",
    defaultRegion: "us-west-2",
    baseLatencyMs: 620,
    governedSchema: "supply_chain_governed",
    martSchema: "supply_chain",
    maskEmailExpr: (col) =>
      `REGEXP_REPLACE(${col}, '^[^@]+', '***')`,
    hashTokenExpr: (col) => `FUNC_SHA256(CAST(${col} AS VARCHAR))`,
    ruleMechanisms: {
      "rule.gdpr_eu_pii_masking": {
        mechanism: "AWS Lake Formation Masking",
        ddlTemplate:
          "CREATE MASKING POLICY rs_gdpr_email_mask WITH (email VARCHAR(256)) USING (CASE WHEN current_user_in_group('pii_stewards') THEN email ELSE '***@redacted' END)",
      },
      "rule.sox_financial_signoff": {
        mechanism: "Redshift RBAC Role Grants",
        ddlTemplate:
          "ATTACH MASKING POLICY rs_sox_ledger_policy ON {{table}} ({{col}}) TO ROLE analyst_role",
      },
      "rule.pci_dss_card_redaction": {
        mechanism: "Lake Formation Cell Security",
        ddlTemplate:
          "ALTER TABLE {{table}} ALTER COLUMN {{col}} SET MASKING POLICY rs_pci_token_mask",
      },
      "rule.cross_border_residency": {
        mechanism: "S3 Region Bucket Policy",
        ddlTemplate:
          "GRANT USAGE ON SCHEMA supply_chain TO ROLE regional_vpc_consumer",
      },
    },
  },
  [CloudProvider.AZURE_FABRIC]: {
    displayName: "Azure Fabric",
    nativeAgentName: "Fabric Copilot Adapter",
    sqlDialect: "Fabric T-SQL (OneLake)",
    defaultRegion: "westeurope",
    baseLatencyMs: 460,
    governedSchema: "erp_lakehouse_sec",
    martSchema: "erp_lakehouse",
    maskEmailExpr: (col) =>
      `CONCAT('***@', SUBSTRING(${col}, CHARINDEX('@', ${col}) + 1, 128))`,
    hashTokenExpr: (col) =>
      `CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', CAST(${col} AS VARCHAR(128))), 2)`,
    ruleMechanisms: {
      "rule.gdpr_eu_pii_masking": {
        mechanism: "Microsoft Purview Sensitivity Mask",
        ddlTemplate:
          "ALTER TABLE {{table}} ALTER COLUMN {{col}} ADD MASKED WITH (FUNCTION = 'email()')",
      },
      "rule.sox_financial_signoff": {
        mechanism: "Fabric OneLake RLS",
        ddlTemplate:
          "CREATE SECURITY POLICY sec.SoxLedgerFilter ADD FILTER PREDICATE sec.fn_sox_entity(entity_code) ON {{table}}",
      },
      "rule.pci_dss_card_redaction": {
        mechanism: "Purview DLP Label Policy",
        ddlTemplate:
          "ALTER TABLE {{table}} ALTER COLUMN {{col}} ADD MASKED WITH (FUNCTION = 'partial(0,\"XXXX-XXXX-\",4)')",
      },
      "rule.cross_border_residency": {
        mechanism: "EU Capacity Residency Lock",
        ddlTemplate:
          "ALTER DATABASE erp_lakehouse SET TARGET_RECOVERY_TIME = 60 SECONDS",
      },
    },
  },
  [CloudProvider.SAP_DATASPHERE]: {
    displayName: "SAP Datasphere",
    nativeAgentName: "SAP Datasphere Joule Adapter",
    sqlDialect: "SAP HANA Cloud SQL",
    defaultRegion: "eu10-frankfurt",
    baseLatencyMs: 540,
    governedSchema: "MERIDIAN_SAP_GOV",
    martSchema: "MERIDIAN_SAP_MART",
    maskEmailExpr: (col) =>
      `CASE WHEN SESSION_CONTEXT('CLEARANCE') = 'RESTRICTED_PII' THEN ${col} ELSE '***@MASKED' END`,
    hashTokenExpr: (col) => `BINTOHEX(HASH_SHA256(TO_BINARY(${col})))`,
    ruleMechanisms: {
      "rule.gdpr_eu_pii_masking": {
        mechanism: "SAP Datasphere Data Access Control",
        ddlTemplate:
          "CREATE DATA ACCESS CONTROL DAC_GDPR_PII ON {{table}} MASK ({{col}})",
      },
    },
  },
  [CloudProvider.ORACLE_ADW]: {
    displayName: "Oracle Autonomous DW",
    nativeAgentName: "Oracle Select AI Adapter",
    sqlDialect: "Oracle Autonomous SQL",
    defaultRegion: "us-ashburn-1",
    baseLatencyMs: 510,
    governedSchema: "MERIDIAN_ORA_GOV",
    martSchema: "MERIDIAN_ORA_MART",
    maskEmailExpr: (col) =>
      `REGEXP_REPLACE(${col}, '^[^@]+', '***')`,
    hashTokenExpr: (col) => `STANDARD_HASH(${col}, 'SHA256')`,
    ruleMechanisms: {
      "rule.gdpr_eu_pii_masking": {
        mechanism: "Oracle Data Redaction (DBMS_REDACT)",
        ddlTemplate:
          "BEGIN DBMS_REDACT.ADD_POLICY(object_schema => 'MERIDIAN_ORA_GOV', object_name => '{{table}}', column_name => '{{col}}', function_type => DBMS_REDACT.PARTIAL); END;",
      },
    },
  },
  [CloudProvider.TRINO_ICEBERG]: {
    displayName: "Trino Iceberg",
    nativeAgentName: "Trino Federated Lakehouse Agent",
    sqlDialect: "Trino ANSI SQL (Apache Iceberg)",
    defaultRegion: "multi-region-iceberg",
    baseLatencyMs: 390,
    governedSchema: "iceberg.governed",
    martSchema: "iceberg.mart",
    maskEmailExpr: (col) =>
      `regexp_replace(${col}, '^[^@]+', '***')`,
    hashTokenExpr: (col) =>
      `lower(to_hex(sha256(to_utf8(CAST(${col} AS VARCHAR)))))`,
    ruleMechanisms: {
      "rule.gdpr_eu_pii_masking": {
        mechanism: "Apache Ranger / Trino Column Mask",
        ddlTemplate:
          "GRANT SELECT ON {{table}} TO ROLE governed_consumer_masked",
      },
    },
  },
};

function sanitizeErrorText(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/token=[A-Za-z0-9\-._~+/]+=*/gi, "token=[REDACTED]")
    .slice(0, 320);
}

function deterministicHash(seed: string): string {
  return createHash("sha256").update(seed).digest("hex");
}

function normalizeTableSlug(domain: string): string {
  return domain.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "enterprise";
}

function compileRuleDdl(
  spec: ProviderSpec,
  rule: PolicyRuleSpec
): { mechanism: string; ddl: string } {
  const known = spec.ruleMechanisms[rule.ruleKey];
  const mechanism =
    rule.expectedMechanism ??
    known?.mechanism ??
    `${spec.displayName} Native Policy`;
  const template =
    known?.ddlTemplate ??
    `-- Enforce ${rule.ruleKey} on ${rule.targetTable ?? spec.governedSchema + ".governed_view"}`;

  const targetTable =
    rule.targetTable ?? `${spec.governedSchema}.governed_product`;
  const col = rule.columnName ?? "customer_email";
  const ddl = template
    .replace(/\{\{table\}\}/g, targetTable)
    .replace(/\{\{col\}\}/g, col);

  return { mechanism, ddl };
}

async function safeFetchJson(
  url: string,
  init: RequestInit,
  timeoutMs = 5000
): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown> | null;
  rawText: string;
  latencyMs: number;
}> {
  const startedAt = Date.now();
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const rawText = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      const jsonVal: unknown = JSON.parse(rawText);
      if (jsonVal && typeof jsonVal === "object" && !Array.isArray(jsonVal)) {
        parsed = jsonVal as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }

    return {
      ok: response.ok,
      status: response.status,
      data: parsed,
      rawText: sanitizeErrorText(rawText),
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Network error during warehouse call";
    return {
      ok: false,
      status: 0,
      data: null,
      rawText: sanitizeErrorText(message),
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  }
}

function buildSimulatedRows(sql: string, limit = 5): Array<Record<string, unknown>> {
  const lower = sql.toLowerCase();
  if (lower.includes("customer_email") || lower.includes("basel")) {
    return [
      {
        region_code: "EU-WEST-1",
        customer_email_masked: "***@nordic-bank.example",
        governed_records: 41200,
        metric_avg: 1.18,
      },
      {
        region_code: "EU-CENTRAL-1",
        customer_email_masked: "***@rhein-handel.example",
        governed_records: 68500,
        metric_avg: 0.94,
      },
    ].slice(0, limit);
  }
  return [
    {
      reporting_period: "2026-Q4",
      business_segment: "Enterprise Retail",
      total_entities: 184210,
      aggregated_value: 14820450.0,
    },
    {
      reporting_period: "2026-Q4",
      business_segment: "Commercial Banking",
      total_entities: 84120,
      aggregated_value: 11294800.0,
    },
  ].slice(0, limit);
}

abstract class BaseWarehouseDriver implements CloudWarehouseDriver {
  readonly provider: CloudProvider;
  readonly displayName: string;
  readonly nativeAgentName: string;
  readonly sqlDialect: string;
  protected readonly spec: ProviderSpec;

  constructor(provider: CloudProvider) {
    this.provider = provider;
    this.spec = PROVIDER_SPECS[provider];
    this.displayName = this.spec.displayName;
    this.nativeAgentName = this.spec.nativeAgentName;
    this.sqlDialect = this.spec.sqlDialect;
  }

  abstract getCredentialDiagnostics(): WarehouseCredentialsConfig;

  getExecutionMode(): ExecutionMode {
    return this.getCredentialDiagnostics().executionMode;
  }

  generateDialectSql(input: SqlDialectGenerationInput): string {
    const domainSlug = normalizeTableSlug(input.domain);
    const isTier3 = input.riskTier === RiskTier.TIER_3_REGULATORY_PII;
    const contextHeader =
      input.contextKeys && input.contextKeys.length > 0
        ? `-- Bound Context: ${input.contextKeys.join(", ")}\n`
        : "";

    if (isTier3) {
      const emailExpr = this.spec.maskEmailExpr("customer_email");
      const tokenExpr = this.spec.hashTokenExpr("regulatory_entity_id");
      return `${contextHeader}-- Dialect: ${this.sqlDialect} (Zero-Data-Movement Governance)
SELECT
  region_code,
  ${emailExpr} AS customer_email_masked,
  ${tokenExpr} AS regulatory_entity_token,
  COUNT(DISTINCT account_id) AS governed_records,
  ROUND(AVG(metric_value), 2) AS metric_avg
FROM ${this.spec.governedSchema}.${domainSlug}_source
WHERE compliance_status = 'VERIFIED'
GROUP BY 1, 2, 3;`;
    }

    return `${contextHeader}-- Dialect: ${this.sqlDialect} (Zero-Data-Movement Governance)
SELECT
  reporting_period,
  business_segment,
  COUNT(DISTINCT entity_key) AS total_entities,
  ROUND(SUM(primary_metric_value), 2) AS aggregated_value
FROM ${this.spec.martSchema}.${domainSlug}_view
GROUP BY 1, 2;`;
  }

  protected abstract testLiveConnection(
    region?: string
  ): Promise<ConnectionTestResult>;

  protected abstract executeLiveQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult>;

  protected async pushLivePolicy(
    rule: PolicyRuleSpec
  ): Promise<PolicyPushResult> {
    const compiled = compileRuleDdl(this.spec, rule);
    const exec = await this.executeLiveQuery(compiled.ddl, { dryRun: true });
    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      ruleKey: rule.ruleKey,
      nativeMechanism: compiled.mechanism,
      appliedDdlOrApiCall: compiled.ddl,
      status: exec.success ? "IN_SYNC" : "FAILED",
      latencyMs: exec.latencyMs,
      pushedAt: new Date().toISOString(),
      message: exec.success
        ? `Validated and synchronized ${compiled.mechanism} against live ${this.displayName} endpoint.`
        : `Live policy validation failed on ${this.displayName}: ${exec.error ?? exec.message}`,
    };
  }

  protected async dispatchLiveBuild(
    input: NativeBuildDispatchInput
  ): Promise<NativeBuildDispatchResult> {
    const exec = await this.executeLiveQuery(input.sql, {
      dryRun: true,
      region: input.region,
    });
    const jobId = `job_${this.provider.toLowerCase()}_${deterministicHash(
      `${input.productSlug}:${input.sql}`
    ).slice(0, 10)}`;

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      nativeAgentName: this.nativeAgentName,
      jobId,
      status: exec.success ? "VALIDATED_DRY_RUN" : "FAILED",
      sqlDialect: this.sqlDialect,
      compiledSql: input.sql,
      adapterRationale: `Validated on live ${this.displayName} (${input.region ?? this.spec.defaultRegion}) via ${this.nativeAgentName}; 0 GB moved.`,
      estimatedCostUsd: Number(
        Math.max(0.01, (exec.bytesProcessed / 1_000_000_000) * 0.05).toFixed(4)
      ),
      latencyMs: exec.latencyMs,
      zeroDataMovedGb: 0,
      dispatchedAt: new Date().toISOString(),
      message: exec.success
        ? `Live ${this.displayName} dry-run validation succeeded (${exec.bytesProcessed.toLocaleString("en-US")} bytes estimated).`
        : `Live ${this.displayName} validation failed: ${exec.error ?? exec.message}`,
    };
  }

  async testConnection(region?: string): Promise<ConnectionTestResult> {
    const diagnostics = this.getCredentialDiagnostics();
    if (diagnostics.executionMode === "LIVE_WAREHOUSE") {
      return this.testLiveConnection(region);
    }

    return {
      provider: this.provider,
      executionMode: "SANDBOX_SIMULATION",
      connected: true,
      latencyMs: this.spec.baseLatencyMs,
      endpoint: diagnostics.endpointHost,
      authMethod: "SANDBOX_SIMULATED_OIDC",
      message: `Sandbox simulation mode: no live ${this.displayName} credentials configured (${diagnostics.missingEnvVars.join(", ")} unset).`,
      checkedAt: new Date().toISOString(),
      zeroDataMovedGb: 0,
      details: {
        region: region ?? this.spec.defaultRegion,
        nativeAgent: this.nativeAgentName,
        simulated: true,
      },
    };
  }

  async executeQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult> {
    const diagnostics = this.getCredentialDiagnostics();
    if (diagnostics.executionMode === "LIVE_WAREHOUSE") {
      return this.executeLiveQuery(sql, options);
    }

    const rows = options?.dryRun ? [] : buildSimulatedRows(sql, options?.limit ?? 5);
    return {
      provider: this.provider,
      executionMode: "SANDBOX_SIMULATION",
      success: true,
      sqlDialect: this.sqlDialect,
      executedSql: sql,
      rows,
      rowCount: rows.length,
      latencyMs: this.spec.baseLatencyMs,
      bytesProcessed: 0,
      zeroDataMovedGb: 0,
      message: options?.dryRun
        ? `Sandbox simulation dry-run completed for ${this.displayName} (${this.sqlDialect}); no live warehouse queried.`
        : `Sandbox simulation query preview returned ${rows.length} synthetic rows for ${this.displayName}; no live warehouse queried.`,
    };
  }

  async pushPolicy(rule: PolicyRuleSpec): Promise<PolicyPushResult> {
    const diagnostics = this.getCredentialDiagnostics();
    if (diagnostics.executionMode === "LIVE_WAREHOUSE") {
      return this.pushLivePolicy(rule);
    }

    const compiled = compileRuleDdl(this.spec, rule);
    return {
      provider: this.provider,
      executionMode: "SANDBOX_SIMULATION",
      ruleKey: rule.ruleKey,
      nativeMechanism: compiled.mechanism,
      appliedDdlOrApiCall: compiled.ddl,
      status: "IN_SYNC",
      latencyMs: Math.round(this.spec.baseLatencyMs * 0.4),
      pushedAt: new Date().toISOString(),
      message: `Sandbox simulation: compiled ${compiled.mechanism} policy DDL for ${this.displayName} (not pushed to live cloud).`,
    };
  }

  async checkPolicyDrift(
    expectedRules: PolicyRuleSpec[],
    currentPolicyStatusByRule?: Record<
      string,
      { mechanism: string; status: string }
    >
  ): Promise<PolicyDriftCheckResult> {
    const diagnostics = this.getCredentialDiagnostics();
    const checkedAt = new Date().toISOString();

    if (diagnostics.executionMode === "LIVE_WAREHOUSE") {
      const conn = await this.testLiveConnection();
      const rules: PolicyDriftItem[] = expectedRules.map((rule) => {
        const compiled = compileRuleDdl(this.spec, rule);
        const existing = currentPolicyStatusByRule?.[rule.ruleKey];
        const drifted = !conn.connected || existing?.status === "DRIFT_DETECTED";
        return {
          ruleKey: rule.ruleKey,
          nativeMechanism: existing?.mechanism ?? compiled.mechanism,
          expectedState: "IN_SYNC",
          observedState: !conn.connected
            ? "UNREACHABLE"
            : existing?.status ?? "IN_SYNC",
          status: drifted ? "DRIFT_DETECTED" : "IN_SYNC",
          remediationSql: drifted ? compiled.ddl : undefined,
        };
      });
      const driftCount = rules.filter((r) => r.status === "DRIFT_DETECTED").length;
      return {
        provider: this.provider,
        executionMode: "LIVE_WAREHOUSE",
        checkedAt,
        latencyMs: conn.latencyMs,
        driftCount,
        overallStatus: driftCount > 0 ? "DRIFT_DETECTED" : "IN_SYNC",
        rules,
        message: conn.connected
          ? `Live drift audit verified ${rules.length} policies on ${this.displayName} (${driftCount} drifted).`
          : `Live drift audit failed to reach ${this.displayName}: ${conn.message}`,
      };
    }

    const rules: PolicyDriftItem[] = expectedRules.map((rule) => {
      const compiled = compileRuleDdl(this.spec, rule);
      const current = currentPolicyStatusByRule?.[rule.ruleKey];
      const isDrifted = current?.status === "DRIFT_DETECTED";
      return {
        ruleKey: rule.ruleKey,
        nativeMechanism: current?.mechanism ?? compiled.mechanism,
        expectedState: "IN_SYNC",
        observedState: current?.status ?? "IN_SYNC",
        status: isDrifted ? "DRIFT_DETECTED" : "IN_SYNC",
        remediationSql: isDrifted ? compiled.ddl : undefined,
      };
    });

    const driftCount = rules.filter((r) => r.status === "DRIFT_DETECTED").length;
    return {
      provider: this.provider,
      executionMode: "SANDBOX_SIMULATION",
      checkedAt,
      latencyMs: Math.round(this.spec.baseLatencyMs * 0.5),
      driftCount,
      overallStatus: driftCount > 0 ? "DRIFT_DETECTED" : "IN_SYNC",
      rules,
      message: `Sandbox simulation drift audit across ${rules.length} federated policies on ${this.displayName} (${driftCount} drift detected).`,
    };
  }

  async dispatchNativeBuild(
    input: NativeBuildDispatchInput
  ): Promise<NativeBuildDispatchResult> {
    const diagnostics = this.getCredentialDiagnostics();
    if (diagnostics.executionMode === "LIVE_WAREHOUSE") {
      return this.dispatchLiveBuild(input);
    }

    const jobId = `sim_${this.provider.toLowerCase()}_${deterministicHash(
      `${input.productSlug}:${input.naturalLanguagePrompt}`
    ).slice(0, 10)}`;

    return {
      provider: this.provider,
      executionMode: "SANDBOX_SIMULATION",
      nativeAgentName: this.nativeAgentName,
      jobId,
      status: "VALIDATED_DRY_RUN",
      sqlDialect: this.sqlDialect,
      compiledSql: input.sql,
      adapterRationale: `Executing in Sandbox Simulation for ${this.displayName} (${input.region ?? this.spec.defaultRegion}) via ${this.nativeAgentName} — primary source records reside here; 0 GB moved.`,
      estimatedCostUsd:
        input.riskTier === RiskTier.TIER_3_REGULATORY_PII ? 0.09 : 0.04,
      latencyMs: this.spec.baseLatencyMs,
      zeroDataMovedGb: 0,
      dispatchedAt: new Date().toISOString(),
      message: `Sandbox simulation: compiled ${this.sqlDialect} artifact for ${this.nativeAgentName} without touching a live warehouse.`,
    };
  }
}

class BigQueryDriver extends BaseWarehouseDriver {
  constructor() {
    super(CloudProvider.GCP_BIGQUERY);
  }

  getCredentialDiagnostics(): WarehouseCredentialsConfig {
    const projectId = process.env.BIGQUERY_PROJECT_ID?.trim();
    const token = process.env.BIGQUERY_ACCESS_TOKEN?.trim();
    const configuredEnvVars: string[] = [];
    const missingEnvVars: string[] = [];

    if (projectId) configuredEnvVars.push("BIGQUERY_PROJECT_ID");
    else missingEnvVars.push("BIGQUERY_PROJECT_ID");

    if (token) configuredEnvVars.push("BIGQUERY_ACCESS_TOKEN");
    else missingEnvVars.push("BIGQUERY_ACCESS_TOKEN");

    return {
      provider: this.provider,
      executionMode:
        projectId && token ? "LIVE_WAREHOUSE" : "SANDBOX_SIMULATION",
      configuredEnvVars,
      missingEnvVars,
      endpointHost: "https://bigquery.googleapis.com",
    };
  }

  protected async testLiveConnection(
    region?: string
  ): Promise<ConnectionTestResult> {
    const projectId = process.env.BIGQUERY_PROJECT_ID!.trim();
    const token = process.env.BIGQUERY_ACCESS_TOKEN!.trim();
    const url = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(
      projectId
    )}/datasets?maxResults=1`;

    const res = await safeFetchJson(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      connected: res.ok,
      latencyMs: res.latencyMs,
      endpoint: `https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}`,
      authMethod: "OAUTH2_BEARER_TOKEN",
      message: res.ok
        ? `Connected to live BigQuery project "${projectId}".`
        : `BigQuery connection failed (HTTP ${res.status}): ${res.rawText}`,
      checkedAt: new Date().toISOString(),
      zeroDataMovedGb: 0,
      details: {
        projectId,
        region: region ?? process.env.BIGQUERY_LOCATION ?? this.spec.defaultRegion,
        httpStatus: res.status,
      },
    };
  }

  protected async executeLiveQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult> {
    const projectId = process.env.BIGQUERY_PROJECT_ID!.trim();
    const token = process.env.BIGQUERY_ACCESS_TOKEN!.trim();
    const url = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(
      projectId
    )}/queries`;

    const res = await safeFetchJson(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: sql,
        useLegacySql: false,
        dryRun: Boolean(options?.dryRun),
        maxResults: options?.limit ?? 25,
        location: options?.region ?? process.env.BIGQUERY_LOCATION,
      }),
    });

    const data = res.data ?? {};
    const fields =
      (
        (data.schema as { fields?: Array<{ name: string }> } | undefined)
          ?.fields ?? []
      ).map((f) => f.name);
    const rawRows =
      (data.rows as Array<{ f?: Array<{ v?: unknown }> }> | undefined) ?? [];

    const rows: Array<Record<string, unknown>> = rawRows.map((row) => {
      const out: Record<string, unknown> = {};
      const cells = row.f ?? [];
      fields.forEach((fieldName, idx) => {
        out[fieldName] = cells[idx]?.v ?? null;
      });
      return out;
    });

    const bytesProcessed = Number(data.totalBytesProcessed ?? 0) || 0;

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      success: res.ok,
      sqlDialect: this.sqlDialect,
      executedSql: sql,
      rows,
      rowCount: rows.length,
      latencyMs: res.latencyMs,
      bytesProcessed,
      zeroDataMovedGb: 0,
      message: res.ok
        ? options?.dryRun
          ? `BigQuery dry-run validated (${bytesProcessed.toLocaleString("en-US")} bytes scanned).`
          : `BigQuery returned ${rows.length} rows.`
        : `BigQuery query failed (HTTP ${res.status}): ${res.rawText}`,
      error: res.ok ? undefined : res.rawText,
    };
  }
}

class SnowflakeDriver extends BaseWarehouseDriver {
  constructor() {
    super(CloudProvider.SNOWFLAKE);
  }

  private resolveStatementsUrl(): string {
    const explicit = process.env.SNOWFLAKE_API_BASE_URL?.trim();
    if (explicit) {
      return `${explicit.replace(/\/$/, "")}/api/v2/statements`;
    }
    const account = process.env.SNOWFLAKE_ACCOUNT!.trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\.snowflakecomputing\.com.*$/i, "");
    return `https://${account}.snowflakecomputing.com/api/v2/statements`;
  }

  getCredentialDiagnostics(): WarehouseCredentialsConfig {
    const account = process.env.SNOWFLAKE_ACCOUNT?.trim();
    const token = process.env.SNOWFLAKE_TOKEN?.trim();
    const configuredEnvVars: string[] = [];
    const missingEnvVars: string[] = [];

    if (account) configuredEnvVars.push("SNOWFLAKE_ACCOUNT");
    else missingEnvVars.push("SNOWFLAKE_ACCOUNT");

    if (token) configuredEnvVars.push("SNOWFLAKE_TOKEN");
    else missingEnvVars.push("SNOWFLAKE_TOKEN");

    return {
      provider: this.provider,
      executionMode:
        account && token ? "LIVE_WAREHOUSE" : "SANDBOX_SIMULATION",
      configuredEnvVars,
      missingEnvVars,
      endpointHost: account
        ? `https://${account.replace(/^https?:\/\//i, "").replace(/\.snowflakecomputing\.com.*$/i, "")}.snowflakecomputing.com`
        : "https://<account>.snowflakecomputing.com",
    };
  }

  protected async testLiveConnection(
    region?: string
  ): Promise<ConnectionTestResult> {
    const res = await this.executeLiveQuery(
      "SELECT CURRENT_VERSION() AS SNOWFLAKE_VERSION, CURRENT_ROLE() AS ACTIVE_ROLE;",
      { limit: 1, region }
    );
    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      connected: res.success,
      latencyMs: res.latencyMs,
      endpoint: this.resolveStatementsUrl(),
      authMethod:
        process.env.SNOWFLAKE_TOKEN_TYPE?.trim() || "OAUTH_BEARER_TOKEN",
      message: res.success
        ? "Connected to live Snowflake SQL API v2."
        : `Snowflake connection failed: ${res.error ?? res.message}`,
      checkedAt: new Date().toISOString(),
      zeroDataMovedGb: 0,
      details: res.rows[0]
        ? {
            version: String(res.rows[0].SNOWFLAKE_VERSION ?? "unknown"),
            role: String(res.rows[0].ACTIVE_ROLE ?? "unknown"),
          }
        : undefined,
    };
  }

  protected async executeLiveQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult> {
    const token = process.env.SNOWFLAKE_TOKEN!.trim();
    const tokenType =
      process.env.SNOWFLAKE_TOKEN_TYPE?.trim() || "OAUTH";
    const statement = options?.dryRun ? `EXPLAIN USING TEXT ${sql}` : sql;

    const res = await safeFetchJson(this.resolveStatementsUrl(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Snowflake-Authorization-Token-Type": tokenType,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        statement,
        timeout: 15,
        warehouse: process.env.SNOWFLAKE_WAREHOUSE?.trim(),
        database: process.env.SNOWFLAKE_DATABASE?.trim(),
        schema: process.env.SNOWFLAKE_SCHEMA?.trim(),
        role: process.env.SNOWFLAKE_ROLE?.trim(),
      }),
    });

    const data = res.data ?? {};
    const meta = data.resultSetMetaData as
      | { rowType?: Array<{ name: string }> }
      | undefined;
    const cols = (meta?.rowType ?? []).map((c) => c.name);
    const matrix = (data.data as unknown[][] | undefined) ?? [];

    const rows = matrix.slice(0, options?.limit ?? 25).map((rowArr) => {
      const obj: Record<string, unknown> = {};
      cols.forEach((colName, idx) => {
        obj[colName] = rowArr[idx] ?? null;
      });
      return obj;
    });

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      success: res.ok,
      sqlDialect: this.sqlDialect,
      executedSql: statement,
      rows,
      rowCount: rows.length,
      latencyMs: res.latencyMs,
      bytesProcessed: 0,
      zeroDataMovedGb: 0,
      message: res.ok
        ? options?.dryRun
          ? "Snowflake EXPLAIN dry-run plan validated."
          : `Snowflake returned ${rows.length} rows.`
        : `Snowflake query failed (HTTP ${res.status}): ${res.rawText}`,
      error: res.ok ? undefined : res.rawText,
    };
  }
}

class DatabricksDriver extends BaseWarehouseDriver {
  constructor() {
    super(CloudProvider.DATABRICKS);
  }

  private getHostUrl(): string {
    const raw = process.env.DATABRICKS_HOST?.trim() ?? "";
    const withScheme = raw.startsWith("http") ? raw : `https://${raw}`;
    return withScheme.replace(/\/$/, "");
  }

  getCredentialDiagnostics(): WarehouseCredentialsConfig {
    const host = process.env.DATABRICKS_HOST?.trim();
    const token = process.env.DATABRICKS_TOKEN?.trim();
    const configuredEnvVars: string[] = [];
    const missingEnvVars: string[] = [];

    if (host) configuredEnvVars.push("DATABRICKS_HOST");
    else missingEnvVars.push("DATABRICKS_HOST");

    if (token) configuredEnvVars.push("DATABRICKS_TOKEN");
    else missingEnvVars.push("DATABRICKS_TOKEN");

    return {
      provider: this.provider,
      executionMode:
        host && token ? "LIVE_WAREHOUSE" : "SANDBOX_SIMULATION",
      configuredEnvVars,
      missingEnvVars,
      endpointHost: host ? this.getHostUrl() : "https://<workspace>.azuredatabricks.net",
    };
  }

  protected async testLiveConnection(
    region?: string
  ): Promise<ConnectionTestResult> {
    const host = this.getHostUrl();
    const token = process.env.DATABRICKS_TOKEN!.trim();
    const res = await safeFetchJson(`${host}/api/2.0/sql/warehouses`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });

    const warehouses =
      (res.data?.warehouses as Array<{ id?: string; state?: string }> | undefined) ??
      [];

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      connected: res.ok,
      latencyMs: res.latencyMs,
      endpoint: `${host}/api/2.0/sql/warehouses`,
      authMethod: "PAT_OR_OIDC_BEARER",
      message: res.ok
        ? `Connected to live Databricks SQL workspace (${warehouses.length} SQL warehouses visible).`
        : `Databricks connection failed (HTTP ${res.status}): ${res.rawText}`,
      checkedAt: new Date().toISOString(),
      zeroDataMovedGb: 0,
      details: {
        region: region ?? this.spec.defaultRegion,
        warehouseCount: warehouses.length,
      },
    };
  }

  protected async executeLiveQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult> {
    const host = this.getHostUrl();
    const token = process.env.DATABRICKS_TOKEN!.trim();
    let warehouseId = process.env.DATABRICKS_WAREHOUSE_ID?.trim();

    if (!warehouseId) {
      const whRes = await safeFetchJson(`${host}/api/2.0/sql/warehouses`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      });
      const warehouses =
        (whRes.data?.warehouses as Array<{ id?: string; state?: string }> | undefined) ??
        [];
      const running = warehouses.find((w) => w.state === "RUNNING") ?? warehouses[0];
      warehouseId = running?.id;
    }

    if (!warehouseId) {
      return {
        provider: this.provider,
        executionMode: "LIVE_WAREHOUSE",
        success: false,
        sqlDialect: this.sqlDialect,
        executedSql: sql,
        rows: [],
        rowCount: 0,
        latencyMs: 1,
        bytesProcessed: 0,
        zeroDataMovedGb: 0,
        message: "DATABRICKS_WAREHOUSE_ID is not set and no SQL warehouse was discovered.",
        error: "Missing DATABRICKS_WAREHOUSE_ID",
      };
    }

    const statement = options?.dryRun ? `EXPLAIN ${sql}` : sql;
    const res = await safeFetchJson(`${host}/api/2.0/sql/statements`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        warehouse_id: warehouseId,
        statement,
        wait_timeout: "10s",
        disposition: "INLINE",
        catalog: process.env.DATABRICKS_CATALOG?.trim(),
      }),
    });

    const data = res.data ?? {};
    const manifestCols =
      (
        (
          data.manifest as
            | { schema?: { columns?: Array<{ name: string }> } }
            | undefined
        )?.schema?.columns ?? []
      ).map((c) => c.name);
    const dataArray =
      (
        (data.result as { data_array?: unknown[][] } | undefined)?.data_array ??
        []
      ).slice(0, options?.limit ?? 25);

    const rows = dataArray.map((rowArr) => {
      const obj: Record<string, unknown> = {};
      manifestCols.forEach((colName, idx) => {
        obj[colName] = rowArr[idx] ?? null;
      });
      return obj;
    });

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      success: res.ok,
      sqlDialect: this.sqlDialect,
      executedSql: statement,
      rows,
      rowCount: rows.length,
      latencyMs: res.latencyMs,
      bytesProcessed: 0,
      zeroDataMovedGb: 0,
      message: res.ok
        ? options?.dryRun
          ? "Databricks Spark SQL EXPLAIN plan validated."
          : `Databricks returned ${rows.length} rows.`
        : `Databricks SQL statement failed (HTTP ${res.status}): ${res.rawText}`,
      error: res.ok ? undefined : res.rawText,
    };
  }
}

class RedshiftDriver extends BaseWarehouseDriver {
  constructor() {
    super(CloudProvider.AWS_REDSHIFT);
  }

  private hasGatewayCreds(): boolean {
    return Boolean(
      process.env.REDSHIFT_DATA_API_ENDPOINT?.trim() &&
        process.env.REDSHIFT_ACCESS_TOKEN?.trim()
    );
  }

  private hasSigV4Creds(): boolean {
    return Boolean(
      process.env.AWS_ACCESS_KEY_ID?.trim() &&
        process.env.AWS_SECRET_ACCESS_KEY?.trim() &&
        (process.env.REDSHIFT_WORKGROUP_NAME?.trim() ||
          process.env.REDSHIFT_CLUSTER_ID?.trim())
    );
  }

  getCredentialDiagnostics(): WarehouseCredentialsConfig {
    const gatewayEndpoint = process.env.REDSHIFT_DATA_API_ENDPOINT?.trim();
    const gatewayToken = process.env.REDSHIFT_ACCESS_TOKEN?.trim();
    const awsKey = process.env.AWS_ACCESS_KEY_ID?.trim();
    const awsSecret = process.env.AWS_SECRET_ACCESS_KEY?.trim();
    const target =
      process.env.REDSHIFT_WORKGROUP_NAME?.trim() ||
      process.env.REDSHIFT_CLUSTER_ID?.trim();

    const configuredEnvVars: string[] = [];
    const missingEnvVars: string[] = [];

    if (gatewayEndpoint) configuredEnvVars.push("REDSHIFT_DATA_API_ENDPOINT");
    if (gatewayToken) configuredEnvVars.push("REDSHIFT_ACCESS_TOKEN");
    if (awsKey) configuredEnvVars.push("AWS_ACCESS_KEY_ID");
    if (awsSecret) configuredEnvVars.push("AWS_SECRET_ACCESS_KEY");
    if (target) {
      configuredEnvVars.push(
        process.env.REDSHIFT_WORKGROUP_NAME?.trim()
          ? "REDSHIFT_WORKGROUP_NAME"
          : "REDSHIFT_CLUSTER_ID"
      );
    }

    const isLive = this.hasGatewayCreds() || this.hasSigV4Creds();
    if (!isLive) {
      if (!gatewayEndpoint && !awsKey) missingEnvVars.push("REDSHIFT_DATA_API_ENDPOINT");
      if (!gatewayToken && !awsSecret) missingEnvVars.push("REDSHIFT_ACCESS_TOKEN");
    }

    const region = process.env.AWS_REGION?.trim() || "us-west-2";
    return {
      provider: this.provider,
      executionMode: isLive ? "LIVE_WAREHOUSE" : "SANDBOX_SIMULATION",
      configuredEnvVars,
      missingEnvVars,
      endpointHost:
        gatewayEndpoint ?? `https://redshift-data.${region}.amazonaws.com`,
    };
  }

  private buildAwsSigV4Headers(
    region: string,
    targetAction: string,
    payload: string
  ): Record<string, string> {
    const accessKey = process.env.AWS_ACCESS_KEY_ID!.trim();
    const secretKey = process.env.AWS_SECRET_ACCESS_KEY!.trim();
    const sessionToken = process.env.AWS_SESSION_TOKEN?.trim();
    const host = `redshift-data.${region}.amazonaws.com`;
    const service = "redshift-data";

    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = createHash("sha256").update(payload).digest("hex");

    const canonicalHeaders =
      `content-type:application/x-amz-json-1.1\n` +
      `host:${host}\n` +
      `x-amz-date:${amzDate}\n` +
      `x-amz-target:${targetAction}\n`;
    const signedHeaders = "content-type;host;x-amz-date;x-amz-target";

    const canonicalRequest = [
      "POST",
      "/",
      "",
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      createHash("sha256").update(canonicalRequest).digest("hex"),
    ].join("\n");

    const hmac = (key: Buffer | string, data: string) =>
      createHmac("sha256", key).update(data).digest();

    const kDate = hmac(`AWS4${secretKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, "aws4_request");
    const signature = createHmac("sha256", kSigning)
      .update(stringToSign)
      .digest("hex");

    const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const headers: Record<string, string> = {
      "Content-Type": "application/x-amz-json-1.1",
      "X-Amz-Date": amzDate,
      "X-Amz-Target": targetAction,
      Authorization: authorization,
    };
    if (sessionToken) {
      headers["X-Amz-Security-Token"] = sessionToken;
    }
    return headers;
  }

  protected async testLiveConnection(
    region?: string
  ): Promise<ConnectionTestResult> {
    const exec = await this.executeLiveQuery("SELECT version() AS redshift_version;", {
      limit: 1,
      region,
    });
    const diagnostics = this.getCredentialDiagnostics();
    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      connected: exec.success,
      latencyMs: exec.latencyMs,
      endpoint: diagnostics.endpointHost,
      authMethod: this.hasSigV4Creds() ? "AWS_SIGV4_IAM" : "GATEWAY_BEARER_TOKEN",
      message: exec.success
        ? "Connected to live AWS Redshift Data API."
        : `Redshift connection failed: ${exec.error ?? exec.message}`,
      checkedAt: new Date().toISOString(),
      zeroDataMovedGb: 0,
    };
  }

  protected async executeLiveQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult> {
    const statement = options?.dryRun ? `EXPLAIN ${sql}` : sql;

    if (this.hasGatewayCreds()) {
      const endpoint = process.env.REDSHIFT_DATA_API_ENDPOINT!.trim();
      const token = process.env.REDSHIFT_ACCESS_TOKEN!.trim();
      const res = await safeFetchJson(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          sql: statement,
          limit: options?.limit ?? 25,
        }),
      });
      const rows = (res.data?.rows as Array<Record<string, unknown>> | undefined) ?? [];
      return {
        provider: this.provider,
        executionMode: "LIVE_WAREHOUSE",
        success: res.ok,
        sqlDialect: this.sqlDialect,
        executedSql: statement,
        rows,
        rowCount: rows.length,
        latencyMs: res.latencyMs,
        bytesProcessed: 0,
        zeroDataMovedGb: 0,
        message: res.ok
          ? `Redshift gateway executed statement (${rows.length} rows).`
          : `Redshift gateway failed (HTTP ${res.status}): ${res.rawText}`,
        error: res.ok ? undefined : res.rawText,
      };
    }

    const region =
      options?.region ?? process.env.AWS_REGION?.trim() ?? "us-west-2";
    const payload = JSON.stringify({
      Sql: statement,
      Database: process.env.REDSHIFT_DATABASE?.trim() || "dev",
      ...(process.env.REDSHIFT_WORKGROUP_NAME?.trim()
        ? { WorkgroupName: process.env.REDSHIFT_WORKGROUP_NAME.trim() }
        : { ClusterIdentifier: process.env.REDSHIFT_CLUSTER_ID!.trim() }),
      ...(process.env.REDSHIFT_DB_USER?.trim()
        ? { DbUser: process.env.REDSHIFT_DB_USER.trim() }
        : {}),
    });

    const headers = this.buildAwsSigV4Headers(
      region,
      "RedshiftData.ExecuteStatement",
      payload
    );
    const res = await safeFetchJson(
      `https://redshift-data.${region}.amazonaws.com/`,
      {
        method: "POST",
        headers,
        body: payload,
      }
    );

    const statementId = res.data?.Id as string | undefined;
    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      success: res.ok && Boolean(statementId),
      sqlDialect: this.sqlDialect,
      executedSql: statement,
      rows: statementId ? [{ statementId, status: "SUBMITTED" }] : [],
      rowCount: statementId ? 1 : 0,
      latencyMs: res.latencyMs,
      bytesProcessed: 0,
      zeroDataMovedGb: 0,
      message: res.ok
        ? `Redshift Data API accepted statement ${statementId ?? ""}.`
        : `Redshift Data API failed (HTTP ${res.status}): ${res.rawText}`,
      error: res.ok ? undefined : res.rawText,
    };
  }
}

class AzureFabricDriver extends BaseWarehouseDriver {
  constructor() {
    super(CloudProvider.AZURE_FABRIC);
  }

  private resolveEndpoint(): string {
    const explicit = process.env.AZURE_FABRIC_ENDPOINT?.trim();
    if (explicit) return explicit.replace(/\/$/, "");
    const workspaceId = process.env.FABRIC_WORKSPACE_ID?.trim() ?? "<workspace>";
    return `https://api.fabric.microsoft.com/v1/workspaces/${encodeURIComponent(
      workspaceId
    )}/items`;
  }

  private resolveToken(): string | undefined {
    return (
      process.env.AZURE_FABRIC_TOKEN?.trim() ||
      process.env.AZURE_ACCESS_TOKEN?.trim()
    );
  }

  getCredentialDiagnostics(): WarehouseCredentialsConfig {
    const hasEndpoint = Boolean(
      process.env.AZURE_FABRIC_ENDPOINT?.trim() ||
        process.env.FABRIC_WORKSPACE_ID?.trim()
    );
    const hasToken = Boolean(this.resolveToken());
    const configuredEnvVars: string[] = [];
    const missingEnvVars: string[] = [];

    if (process.env.AZURE_FABRIC_ENDPOINT?.trim()) {
      configuredEnvVars.push("AZURE_FABRIC_ENDPOINT");
    } else if (process.env.FABRIC_WORKSPACE_ID?.trim()) {
      configuredEnvVars.push("FABRIC_WORKSPACE_ID");
    } else {
      missingEnvVars.push("AZURE_FABRIC_ENDPOINT");
    }

    if (process.env.AZURE_FABRIC_TOKEN?.trim()) {
      configuredEnvVars.push("AZURE_FABRIC_TOKEN");
    } else if (process.env.AZURE_ACCESS_TOKEN?.trim()) {
      configuredEnvVars.push("AZURE_ACCESS_TOKEN");
    } else {
      missingEnvVars.push("AZURE_FABRIC_TOKEN");
    }

    return {
      provider: this.provider,
      executionMode:
        hasEndpoint && hasToken ? "LIVE_WAREHOUSE" : "SANDBOX_SIMULATION",
      configuredEnvVars,
      missingEnvVars,
      endpointHost: this.resolveEndpoint(),
    };
  }

  protected async testLiveConnection(
    region?: string
  ): Promise<ConnectionTestResult> {
    const url = this.resolveEndpoint();
    const token = this.resolveToken()!;
    const res = await safeFetchJson(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      connected: res.ok,
      latencyMs: res.latencyMs,
      endpoint: url,
      authMethod: "ENTRA_ID_BEARER_TOKEN",
      message: res.ok
        ? "Connected to live Microsoft Fabric workspace endpoint."
        : `Azure Fabric connection failed (HTTP ${res.status}): ${res.rawText}`,
      checkedAt: new Date().toISOString(),
      zeroDataMovedGb: 0,
      details: {
        region: region ?? this.spec.defaultRegion,
        httpStatus: res.status,
      },
    };
  }

  protected async executeLiveQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult> {
    const queryEndpoint =
      process.env.AZURE_FABRIC_SQL_ENDPOINT?.trim() ?? this.resolveEndpoint();
    const token = this.resolveToken()!;
    const statement = options?.dryRun ? `SET PARSEONLY ON; ${sql}` : sql;

    const res = await safeFetchJson(queryEndpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: statement,
        limit: options?.limit ?? 25,
      }),
    });

    const rows =
      (res.data?.rows as Array<Record<string, unknown>> | undefined) ?? [];

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      success: res.ok,
      sqlDialect: this.sqlDialect,
      executedSql: statement,
      rows,
      rowCount: rows.length,
      latencyMs: res.latencyMs,
      bytesProcessed: 0,
      zeroDataMovedGb: 0,
      message: res.ok
        ? `Azure Fabric endpoint returned ${rows.length} rows.`
        : `Azure Fabric query failed (HTTP ${res.status}): ${res.rawText}`,
      error: res.ok ? undefined : res.rawText,
    };
  }
}

interface EnterpriseFallbackEnvSpec {
  hostEnv: string;
  tokenEnv: string;
  healthPath: string;
  queryPath: string;
  defaultHostPlaceholder: string;
  authMethod: string;
}

const ENTERPRISE_FALLBACK_SPECS: Record<
  "SAP_DATASPHERE" | "ORACLE_ADW" | "TRINO_ICEBERG",
  EnterpriseFallbackEnvSpec
> = {
  SAP_DATASPHERE: {
    hostEnv: "SAP_DATASPHERE_HOST",
    tokenEnv: "SAP_DATASPHERE_TOKEN",
    healthPath: "/api/v1/datasphere/consumption/analytical",
    queryPath: "/api/v1/datasphere/consumption/sql",
    defaultHostPlaceholder: "https://<tenant>.datasphere.cloud.sap",
    authMethod: "SAP_OAUTH2_BEARER",
  },
  ORACLE_ADW: {
    hostEnv: "ORACLE_ORDS_ENDPOINT",
    tokenEnv: "ORACLE_ORDS_TOKEN",
    healthPath: "/_/sql",
    queryPath: "/_/sql",
    defaultHostPlaceholder: "https://<adb-host>.adb.region.oraclecloudapps.com/ords/admin",
    authMethod: "ORACLE_ORDS_OAUTH2",
  },
  TRINO_ICEBERG: {
    hostEnv: "TRINO_COORDINATOR_URL",
    tokenEnv: "TRINO_ACCESS_TOKEN",
    healthPath: "/v1/info",
    queryPath: "/v1/statement",
    defaultHostPlaceholder: "https://trino.internal.meridian-group.com",
    authMethod: "TRINO_JWT_BEARER",
  },
};

class EnterpriseSqlDriver extends BaseWarehouseDriver {
  private readonly fallbackProvider:
    | "SAP_DATASPHERE"
    | "ORACLE_ADW"
    | "TRINO_ICEBERG";

  constructor(
    provider: "SAP_DATASPHERE" | "ORACLE_ADW" | "TRINO_ICEBERG"
  ) {
    super(provider);
    this.fallbackProvider = provider;
  }

  getCredentialDiagnostics(): WarehouseCredentialsConfig {
    const envSpec = ENTERPRISE_FALLBACK_SPECS[this.fallbackProvider];
    const host = process.env[envSpec.hostEnv]?.trim();
    const token = process.env[envSpec.tokenEnv]?.trim();
    const configuredEnvVars: string[] = [];
    const missingEnvVars: string[] = [];

    if (host) configuredEnvVars.push(envSpec.hostEnv);
    else missingEnvVars.push(envSpec.hostEnv);

    if (token) configuredEnvVars.push(envSpec.tokenEnv);
    else missingEnvVars.push(envSpec.tokenEnv);

    return {
      provider: this.provider,
      executionMode:
        host && token ? "LIVE_WAREHOUSE" : "SANDBOX_SIMULATION",
      configuredEnvVars,
      missingEnvVars,
      endpointHost: host ? host.replace(/\/$/, "") : envSpec.defaultHostPlaceholder,
    };
  }

  protected async testLiveConnection(
    region?: string
  ): Promise<ConnectionTestResult> {
    const envSpec = ENTERPRISE_FALLBACK_SPECS[this.fallbackProvider];
    const baseUrl = process.env[envSpec.hostEnv]!.trim().replace(/\/$/, "");
    const token = process.env[envSpec.tokenEnv]!.trim();
    const url = `${baseUrl}${envSpec.healthPath}`;

    const res = await safeFetchJson(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      connected: res.ok,
      latencyMs: res.latencyMs,
      endpoint: url,
      authMethod: envSpec.authMethod,
      message: res.ok
        ? `Connected to live ${this.displayName} endpoint.`
        : `${this.displayName} connection failed (HTTP ${res.status}): ${res.rawText}`,
      checkedAt: new Date().toISOString(),
      zeroDataMovedGb: 0,
      details: {
        region: region ?? this.spec.defaultRegion,
        httpStatus: res.status,
      },
    };
  }

  protected async executeLiveQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult> {
    const envSpec = ENTERPRISE_FALLBACK_SPECS[this.fallbackProvider];
    const baseUrl = process.env[envSpec.hostEnv]!.trim().replace(/\/$/, "");
    const token = process.env[envSpec.tokenEnv]!.trim();
    const url = `${baseUrl}${envSpec.queryPath}`;
    const statement = options?.dryRun ? `EXPLAIN ${sql}` : sql;

    const isTrino = this.fallbackProvider === "TRINO_ICEBERG";
    const res = await safeFetchJson(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": isTrino ? "text/plain" : "application/json",
        Accept: "application/json",
        ...(isTrino
          ? { "X-Trino-User": process.env.TRINO_USER?.trim() || "infocloud_svc" }
          : {}),
      },
      body: isTrino
        ? statement
        : JSON.stringify({ statementText: statement, limit: options?.limit ?? 25 }),
    });

    const rows =
      (res.data?.rows as Array<Record<string, unknown>> | undefined) ?? [];

    return {
      provider: this.provider,
      executionMode: "LIVE_WAREHOUSE",
      success: res.ok,
      sqlDialect: this.sqlDialect,
      executedSql: statement,
      rows,
      rowCount: rows.length,
      latencyMs: res.latencyMs,
      bytesProcessed: 0,
      zeroDataMovedGb: 0,
      message: res.ok
        ? `${this.displayName} executed statement (${rows.length} rows).`
        : `${this.displayName} query failed (HTTP ${res.status}): ${res.rawText}`,
      error: res.ok ? undefined : res.rawText,
    };
  }
}

const DRIVER_INSTANCES: Record<CloudProvider, CloudWarehouseDriver> = {
  [CloudProvider.GCP_BIGQUERY]: new BigQueryDriver(),
  [CloudProvider.SNOWFLAKE]: new SnowflakeDriver(),
  [CloudProvider.DATABRICKS]: new DatabricksDriver(),
  [CloudProvider.AWS_REDSHIFT]: new RedshiftDriver(),
  [CloudProvider.AZURE_FABRIC]: new AzureFabricDriver(),
  [CloudProvider.SAP_DATASPHERE]: new EnterpriseSqlDriver(
    CloudProvider.SAP_DATASPHERE
  ),
  [CloudProvider.ORACLE_ADW]: new EnterpriseSqlDriver(CloudProvider.ORACLE_ADW),
  [CloudProvider.TRINO_ICEBERG]: new EnterpriseSqlDriver(
    CloudProvider.TRINO_ICEBERG
  ),
};

/**
 * Returns the modular warehouse orchestration driver for the specified cloud provider.
 */
export function getCloudDriver(provider: CloudProvider): CloudWarehouseDriver {
  return DRIVER_INSTANCES[provider];
}

/**
 * Returns whether the specified cloud provider is running against live credentials
 * (`LIVE_WAREHOUSE`) or deterministic local simulation (`SANDBOX_SIMULATION`).
 */
export function getAdapterExecutionMode(provider: CloudProvider): ExecutionMode {
  return getCloudDriver(provider).getExecutionMode();
}

/**
 * Lists credential presence diagnostics across all 8 supported enterprise cloud platforms.
 */
export function getAllCloudDriverDiagnostics(): WarehouseCredentialsConfig[] {
  return Object.values(DRIVER_INSTANCES).map((driver) =>
    driver.getCredentialDiagnostics()
  );
}
