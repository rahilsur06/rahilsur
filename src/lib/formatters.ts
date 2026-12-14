export function formatRiskTierLabel(riskTier: string): string {
  switch (riskTier) {
    case "TIER_1_LOW":
      return "Tier 1 — Low Risk";
    case "TIER_2_ELEVATED":
      return "Tier 2 — Elevated";
    case "TIER_3_REGULATORY_PII":
      return "Tier 3 — Regulatory PII";
    default:
      return riskTier;
  }
}

export function formatStatusLabel(status: string): string {
  switch (status) {
    case "CERTIFIED":
      return "Certified";
    case "PENDING_APPROVAL":
      return "Pending Approval";
    case "BUILDING":
      return "Building";
    case "DEPRECATED":
      return "Deprecated";
    case "AWAITING_POST_AUDIT":
      return "Post-Audit Review";
    case "AWAITING_ENGINEER":
      return "Awaiting Engineer";
    case "AWAITING_DUAL_SIGNOFF":
      return "Dual Sign-Off";
    case "APPROVED_PUBLISHED":
      return "Published";
    case "REJECTED":
      return "Rejected";
    default:
      return status;
  }
}

export function formatProviderName(provider: string): string {
  switch (provider) {
    case "GCP_BIGQUERY":
      return "GCP BigQuery";
    case "SNOWFLAKE":
      return "Snowflake";
    case "DATABRICKS":
      return "Databricks";
    case "AWS_REDSHIFT":
      return "AWS Redshift";
    case "AZURE_FABRIC":
      return "Azure Fabric";
    case "SAP_DATASPHERE":
      return "SAP Datasphere";
    case "ORACLE_ADW":
      return "Oracle Autonomous DW";
    case "TRINO_ICEBERG":
      return "Trino Iceberg";
    default:
      return provider;
  }
}

export function formatColumnHeader(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatCellValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    const lowerKey = key.toLowerCase();
    if (lowerKey.includes("usd") && !lowerKey.includes("millions")) {
      return `$${value.toLocaleString("en-US", {
        minimumFractionDigits: value < 1000 ? 2 : 0,
        maximumFractionDigits: 2,
      })}`;
    }
    if (lowerKey.includes("pct") || lowerKey.includes("rate")) {
      return `${value.toFixed(2)}%`;
    }
    return value.toLocaleString("en-US");
  }
  return String(value);
}

export function formatUtcDate(iso: string | Date): string {
  const date = typeof iso === "string" ? new Date(iso) : iso;
  return date.toISOString().slice(0, 10);
}
