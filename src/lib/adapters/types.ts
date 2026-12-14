import type { CloudProvider, RiskTier } from "@prisma/client";

/**
 * Indicates whether a cloud warehouse adapter is communicating with a live
 * enterprise warehouse REST endpoint or running deterministic local simulation.
 */
export type ExecutionMode = "LIVE_WAREHOUSE" | "SANDBOX_SIMULATION";

/**
 * Diagnostic summary describing credential presence for a warehouse adapter
 * without ever exposing secret values.
 */
export interface WarehouseCredentialsConfig {
  provider: CloudProvider;
  executionMode: ExecutionMode;
  configuredEnvVars: string[];
  missingEnvVars: string[];
  endpointHost: string;
}

/**
 * Result returned when verifying connectivity and auth to a cloud warehouse.
 */
export interface ConnectionTestResult {
  provider: CloudProvider;
  executionMode: ExecutionMode;
  connected: boolean;
  latencyMs: number;
  endpoint: string;
  authMethod: string;
  message: string;
  checkedAt: string;
  zeroDataMovedGb: number;
  details?: Record<string, string | number | boolean>;
}

/**
 * Result of executing or dry-run validating a SQL statement on a cloud warehouse.
 */
export interface QueryExecutionResult {
  provider: CloudProvider;
  executionMode: ExecutionMode;
  success: boolean;
  sqlDialect: string;
  executedSql: string;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  latencyMs: number;
  bytesProcessed: number;
  zeroDataMovedGb: number;
  message: string;
  error?: string;
}

/**
 * Canonical governance policy rule passed to cloud warehouse adapters.
 */
export interface PolicyRuleSpec {
  ruleKey: string;
  ruleTitle?: string;
  targetTable?: string;
  columnName?: string;
  expression?: string;
  expectedMechanism?: string;
}

/**
 * Result of compiling and pushing a federated governance policy rule to a cloud warehouse.
 */
export interface PolicyPushResult {
  provider: CloudProvider;
  executionMode: ExecutionMode;
  ruleKey: string;
  nativeMechanism: string;
  appliedDdlOrApiCall: string;
  status: "IN_SYNC" | "PENDING_PROPAGATION" | "FAILED";
  latencyMs: number;
  pushedAt: string;
  message: string;
}

/**
 * Per-rule drift evaluation entry comparing expected vs observed native enforcement.
 */
export interface PolicyDriftItem {
  ruleKey: string;
  nativeMechanism: string;
  expectedState: string;
  observedState: string;
  status: "IN_SYNC" | "DRIFT_DETECTED";
  remediationSql?: string;
}

/**
 * Aggregate policy drift audit result for a cloud warehouse adapter.
 */
export interface PolicyDriftCheckResult {
  provider: CloudProvider;
  executionMode: ExecutionMode;
  checkedAt: string;
  latencyMs: number;
  driftCount: number;
  overallStatus: "IN_SYNC" | "DRIFT_DETECTED";
  rules: PolicyDriftItem[];
  message: string;
}

/**
 * Input contract for dispatching a governed product build to a native warehouse agent.
 */
export interface NativeBuildDispatchInput {
  buildRequestId?: string;
  productSlug: string;
  productName: string;
  domain: string;
  naturalLanguagePrompt: string;
  riskTier: RiskTier;
  sql: string;
  contextKeys: string[];
  sensitiveColumns: string[];
  region?: string;
}

/**
 * Result returned after dispatching or dry-run validating a build on a native agent.
 */
export interface NativeBuildDispatchResult {
  provider: CloudProvider;
  executionMode: ExecutionMode;
  nativeAgentName: string;
  jobId: string;
  status: "DISPATCHED" | "VALIDATED_DRY_RUN" | "COMPLETED" | "FAILED";
  sqlDialect: string;
  compiledSql: string;
  adapterRationale: string;
  estimatedCostUsd: number;
  latencyMs: number;
  zeroDataMovedGb: number;
  dispatchedAt: string;
  message: string;
}

/**
 * Input used to compile dialect-accurate governed SQL for a specific warehouse engine.
 */
export interface SqlDialectGenerationInput {
  domain: string;
  riskTier: RiskTier;
  contextKeys?: string[];
  sensitiveColumns?: string[];
  prompt?: string;
}

/**
 * Unified orchestration driver interface implemented by every multi-cloud warehouse adapter.
 */
export interface CloudWarehouseDriver {
  readonly provider: CloudProvider;
  readonly displayName: string;
  readonly nativeAgentName: string;
  readonly sqlDialect: string;
  getExecutionMode(): ExecutionMode;
  getCredentialDiagnostics(): WarehouseCredentialsConfig;
  generateDialectSql(input: SqlDialectGenerationInput): string;
  testConnection(region?: string): Promise<ConnectionTestResult>;
  executeQuery(
    sql: string,
    options?: { dryRun?: boolean; limit?: number; region?: string }
  ): Promise<QueryExecutionResult>;
  pushPolicy(rule: PolicyRuleSpec): Promise<PolicyPushResult>;
  checkPolicyDrift(
    expectedRules: PolicyRuleSpec[],
    currentPolicyStatusByRule?: Record<
      string,
      { mechanism: string; status: string }
    >
  ): Promise<PolicyDriftCheckResult>;
  dispatchNativeBuild(
    input: NativeBuildDispatchInput
  ): Promise<NativeBuildDispatchResult>;
}
