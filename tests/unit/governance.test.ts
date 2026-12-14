import {
  ClearanceLevel,
  CloudProvider,
  ContextNodeType,
  ProductStatus,
  RiskTier,
  type ContextNode,
  type DataProduct,
} from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  CLEARANCE_RANK,
  buildContractYaml,
  classifyPromptRisk,
  evaluateProductMatch,
  hasClearance,
  maskSampleRows,
  matchContextNodesForPrompt,
  sha256,
  slugifyProductName,
} from "@/lib/governance";

function makeProduct(overrides: Partial<DataProduct> = {}): DataProduct {
  const now = new Date("2026-12-01T00:00:00.000Z");
  return {
    id: "prd_test_1",
    slug: "prd_rev_active_customers_v3",
    name: "Enterprise Active Customer 360",
    domain: "Customer",
    description:
      "Unified active customer golden record combining GCP BigQuery digital sessions and Snowflake settled accounts.",
    status: ProductStatus.CERTIFIED,
    riskTier: RiskTier.TIER_2_ELEVATED,
    requiredClearance: ClearanceLevel.CONFIDENTIAL,
    sensitiveColumns: ["primary_contact_email"],
    ownerName: "Elena Rostova",
    stewardEmail: "elena.rostova@meridian-group.com",
    sourceCloudIds: ["adapter_bq", "adapter_sf"],
    trustScore: 98,
    reuseCount: 412,
    monthlySubscribers: 53,
    subscribedPersonaIds: [],
    costPer1kQueriesUsd: 0.05,
    freshnessSla: "15m",
    availabilitySla: "99.95%",
    contractYaml: "apiVersion: infocloud.io/v1alpha1",
    contractHash: null,
    sampleQueryResult: [],
    contextNodeIds: ["ctx_active_customer"],
    createdAt: now,
    certifiedAt: now,
    ...overrides,
  };
}

function makeContextNode(overrides: Partial<ContextNode> = {}): ContextNode {
  return {
    id: "ctx_1",
    type: ContextNodeType.MEANING,
    key: "metric.active_customer",
    title: "Active Customer v2.4",
    definition:
      "Account with settled billing or verified session activity within rolling 45-day window.",
    domain: "Customer",
    ownerName: "Elena Rostova",
    version: "v2.4",
    conflictResolutionNote: "Unified 30-day Marketing and 90-day Finance definitions.",
    linkedCloudMappings: [],
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

describe("governance: clearance & PII redaction", () => {
  it("enforces monotonic clearance rank ordering", () => {
    expect(CLEARANCE_RANK.PUBLIC).toBeLessThan(CLEARANCE_RANK.INTERNAL);
    expect(CLEARANCE_RANK.INTERNAL).toBeLessThan(CLEARANCE_RANK.CONFIDENTIAL);
    expect(CLEARANCE_RANK.CONFIDENTIAL).toBeLessThan(CLEARANCE_RANK.RESTRICTED_PII);

    expect(hasClearance(ClearanceLevel.INTERNAL, ClearanceLevel.INTERNAL)).toBe(true);
    expect(hasClearance(ClearanceLevel.INTERNAL, ClearanceLevel.RESTRICTED_PII)).toBe(false);
    expect(hasClearance(ClearanceLevel.RESTRICTED_PII, ClearanceLevel.CONFIDENTIAL)).toBe(true);
  });

  it("masks sensitive PII columns when actor clearance is insufficient", () => {
    const sampleRows = [
      {
        jurisdiction: "Germany (BaFin)",
        customer_email: "l.schmidt@rhein-handel.example",
        national_id_hash: "eu_id_9f82b1c40",
        kyc_status: "VERIFIED",
      },
      {
        jurisdiction: "France (ACPR)",
        customer_email: "c.moreau@lumiere-finance.example",
        national_id_hash: "eu_id_4c10e8a19",
        kyc_status: "VERIFIED",
      },
    ];

    const result = maskSampleRows(
      sampleRows,
      ["customer_email", "national_id_hash"],
      ClearanceLevel.INTERNAL,
      ClearanceLevel.RESTRICTED_PII
    );

    expect(result.wasRedacted).toBe(true);
    expect(result.redactedColumns).toEqual(["customer_email", "national_id_hash"]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.customer_email).toBe("[REDACTED_PII]");
    expect(result.rows[0]?.national_id_hash).toBe("[REDACTED_PII]");
    expect(result.rows[0]?.jurisdiction).toBe("Germany (BaFin)");
    expect(result.rows[0]?.kyc_status).toBe("VERIFIED");
  });

  it("returns unmasked rows when actor meets or exceeds required clearance", () => {
    const sampleRows = [
      {
        jurisdiction: "Germany (BaFin)",
        customer_email: "l.schmidt@rhein-handel.example",
      },
    ];

    const result = maskSampleRows(
      sampleRows,
      ["customer_email"],
      ClearanceLevel.RESTRICTED_PII,
      ClearanceLevel.RESTRICTED_PII
    );

    expect(result.wasRedacted).toBe(false);
    expect(result.redactedColumns).toEqual([]);
    expect(result.rows[0]?.customer_email).toBe("l.schmidt@rhein-handel.example");
  });

  it("handles empty sensitive columns and invalid row payloads safely", () => {
    const noSensitive = maskSampleRows(
      [{ metric: 42 }],
      [],
      ClearanceLevel.PUBLIC,
      ClearanceLevel.RESTRICTED_PII
    );
    expect(noSensitive.wasRedacted).toBe(false);
    expect(noSensitive.rows).toEqual([{ metric: 42 }]);

    const nonArrayRows = maskSampleRows(
      null,
      ["customer_email"],
      ClearanceLevel.INTERNAL,
      ClearanceLevel.RESTRICTED_PII
    );
    expect(nonArrayRows.wasRedacted).toBe(true);
    expect(nonArrayRows.rows).toEqual([]);
  });
});

describe("governance: Tier-3 escalation & domain routing", () => {
  it("escalates PII and regulatory prompts to TIER_3_REGULATORY_PII", () => {
    const result = classifyPromptRisk(
      "EU customer email conversion and Basel III exposure"
    );

    expect(result.riskTier).toBe(RiskTier.TIER_3_REGULATORY_PII);
    expect(result.detectedSensitiveTerms.length).toBeGreaterThan(0);
    expect(result.detectedSensitiveTerms).toEqual(
      expect.arrayContaining(["email", "basel"])
    );
  });

  it("escalates GDPR, SSN, KYC, and PCI prompts to Tier 3", () => {
    const kyc = classifyPromptRisk("GDPR KYC verification ledger with SSN check");
    expect(kyc.riskTier).toBe(RiskTier.TIER_3_REGULATORY_PII);
    expect(kyc.detectedSensitiveTerms).toEqual(
      expect.arrayContaining(["gdpr", "kyc", "ssn"])
    );

    const pci = classifyPromptRisk("Cardholder PCI decline rate by merchant");
    expect(pci.riskTier).toBe(RiskTier.TIER_3_REGULATORY_PII);
    expect(pci.detectedSensitiveTerms).toEqual(
      expect.arrayContaining(["pci", "cardholder"])
    );
  });

  it("classifies financial margin prompts as TIER_2_ELEVATED on Snowflake", () => {
    const result = classifyPromptRisk(
      "Cross-cloud B2B net revenue margin by partner segment"
    );

    expect(result.riskTier).toBe(RiskTier.TIER_2_ELEVATED);
    expect(result.domain).toBe("Finance");
    expect(result.preferredProvider).toBe(CloudProvider.SNOWFLAKE);
    expect(result.detectedSensitiveTerms).toEqual([]);
  });

  it("classifies benign operational queries as TIER_1_LOW", () => {
    const result = classifyPromptRisk(
      "Warehouse pallet fulfillment throughput by depot"
    );

    expect(result.riskTier).toBe(RiskTier.TIER_1_LOW);
    expect(result.domain).toBe("Supply Chain");
    expect(result.preferredProvider).toBe(CloudProvider.AWS_REDSHIFT);
  });
});

describe("governance: Data Product Contracts & SHA-256 hashing", () => {
  it("builds valid YAML contracts and deterministic SHA-256 hashes", () => {
    const baseContract = buildContractYaml({
      slug: "prd_risk_eu_kyc_audit_v2",
      name: "EU Customer Identity & KYC Audit",
      domain: "Risk & Compliance",
      ownerName: "Elena Rostova",
      stewardEmail: "elena.rostova@meridian-group.com",
      riskTier: RiskTier.TIER_3_REGULATORY_PII,
      freshnessSla: "30m",
      availabilitySla: "99.95%",
      costPer1kQueriesUsd: 0.08,
      sourceClouds: ["GCP_BIGQUERY", "DATABRICKS"],
      contextKeys: ["rule.gdpr_eu_pii_masking", "rule.cross_border_residency"],
      sensitiveColumns: ["customer_email", "national_id_hash"],
    });

    expect(baseContract).toContain("apiVersion: infocloud.io/v1alpha1");
    expect(baseContract).toContain("kind: DataProductContract");
    expect(baseContract).toContain("zeroDataMovement: true");
    expect(baseContract).toContain("riskTier: TIER_3_REGULATORY_PII");
    expect(baseContract).toContain("    - customer_email");
    expect(baseContract).toContain("    - GCP_BIGQUERY");

    const hashA = sha256(baseContract);
    const hashB = sha256(baseContract);
    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);

    const modifiedContract = buildContractYaml({
      slug: "prd_risk_eu_kyc_audit_v2",
      name: "EU Customer Identity & KYC Audit",
      domain: "Risk & Compliance",
      ownerName: "Elena Rostova",
      stewardEmail: "elena.rostova@meridian-group.com",
      riskTier: RiskTier.TIER_3_REGULATORY_PII,
      freshnessSla: "15m",
      availabilitySla: "99.95%",
      costPer1kQueriesUsd: 0.08,
      sourceClouds: ["GCP_BIGQUERY", "DATABRICKS"],
      contextKeys: ["rule.gdpr_eu_pii_masking", "rule.cross_border_residency"],
      sensitiveColumns: [],
    });

    expect(modifiedContract).toContain("    - none");
    expect(sha256(modifiedContract)).not.toBe(hashA);
  });

  it("generates standardized product slugs", () => {
    expect(slugifyProductName("B2B Net Revenue Margin")).toBe(
      "prd_b2b_net_revenue_margin_v1"
    );
    expect(slugifyProductName("!!!")).toBe("prd_custom_metric_v1");
  });
});

describe("governance: product overlap & context binding", () => {
  const certifiedCatalog: DataProduct[] = [
    makeProduct({
      id: "prd_active_cust",
      slug: "prd_rev_active_customers_v3",
      name: "Enterprise Active Customer 360",
      domain: "Customer",
    }),
    makeProduct({
      id: "prd_churn",
      slug: "prd_cust_regional_churn_v2",
      name: "Regional Customer Churn Rate",
      domain: "Customer",
      description:
        "Monthly and rolling 45-day active customer churn rate segmented by geographic region.",
      riskTier: RiskTier.TIER_1_LOW,
      requiredClearance: ClearanceLevel.INTERNAL,
      sensitiveColumns: [],
    }),
    makeProduct({
      id: "prd_net_rev",
      slug: "prd_fin_net_revenue_daily_v2",
      name: "Daily Net Revenue by Region",
      domain: "Finance",
      description:
        "Canonical daily net revenue reconciled across Snowflake billing and Azure Fabric ERP.",
    }),
  ];

  it("triggers duplicate guardrail for overlapping regional churn prompt", () => {
    const evaluation = evaluateProductMatch(
      "Monthly churn rate by region",
      certifiedCatalog
    );

    expect(evaluation.exactMatch).toBeNull();
    expect(evaluation.duplicateCandidate).not.toBeNull();
    expect(evaluation.duplicateCandidate?.product.slug).toBe(
      "prd_cust_regional_churn_v2"
    );
    expect(evaluation.duplicateCandidate?.overlapPct).toBeGreaterThanOrEqual(80);
  });

  it("matches certified Active Customer 360 for reuse prompts", () => {
    const evaluation = evaluateProductMatch(
      "Show enterprise active customer 360",
      certifiedCatalog
    );

    expect(evaluation.duplicateCandidate).toBeNull();
    expect(evaluation.exactMatch?.slug).toBe("prd_rev_active_customers_v3");
  });

  it("returns no match for genuinely novel product requests", () => {
    const evaluation = evaluateProductMatch(
      "Supplier carbon emissions across APAC ocean freight lanes",
      certifiedCatalog
    );

    expect(evaluation.exactMatch).toBeNull();
    expect(evaluation.duplicateCandidate).toBeNull();
  });

  it("binds relevant Context Graph nodes to governance prompts", () => {
    const nodes: ContextNode[] = [
      makeContextNode({
        id: "ctx_1",
        key: "metric.active_customer",
        title: "Active Customer v2.4",
      }),
      makeContextNode({
        id: "ctx_2",
        type: ContextNodeType.RULE,
        key: "rule.gdpr_eu_pii_masking",
        title: "GDPR EU PII Masking",
        definition: "Mask customer_email and personal identifiers across EU tables.",
        domain: "Risk & Compliance",
      }),
      makeContextNode({
        id: "ctx_3",
        key: "metric.net_revenue_retention",
        title: "Net Revenue Retention",
        definition: "Enterprise cohort net revenue retention ratio.",
        domain: "Finance",
      }),
    ];

    const matchedPii = matchContextNodesForPrompt(
      "EU customer email conversion audit under GDPR",
      nodes
    );
    expect(matchedPii.some((n) => n.key === "rule.gdpr_eu_pii_masking")).toBe(true);

    const matchedFinance = matchContextNodesForPrompt(
      "Quarterly net revenue retention cohort",
      nodes
    );
    expect(
      matchedFinance.some((n) => n.key === "metric.net_revenue_retention")
    ).toBe(true);
  });
});
