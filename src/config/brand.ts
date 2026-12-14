export type NavItem = {
  id: string;
  label: string;
  href: string;
  icon: string;
  summary: string;
};

export type PersonaRoleId =
  | "BUSINESS_USER"
  | "ANALYST"
  | "DATA_SCIENTIST"
  | "DATA_ENGINEER"
  | "AI_AGENT";

export type ClearanceLevel =
  | "PUBLIC"
  | "INTERNAL"
  | "CONFIDENTIAL"
  | "RESTRICTED_PII";

export type PersonaProfile = {
  id: PersonaRoleId;
  label: string;
  memberName: string;
  department: string;
  clearanceLevel: ClearanceLevel;
  clearanceSummary: string;
};

export const BRAND_CONFIG = {
  productName: "Info Cloud",
  productSubtitle: "Governed DIY Information Utility",
  controlPlaneLabel: "Multi-Cloud Control Plane",
  tagline: "It's time to Outcreate",
  endorsement: "A Larsen & Toubro Group Company",
  logoAssets: {
    lightSvgPath: "/brand/ltm-logo-light.svg",
    darkSvgPath: "/brand/ltm-logo-dark.svg",
    rasterLogoPath: "/brand/ltm-logo.jpg",
    taglineImagePath: "/brand/ltm-tagline.jpg",
    directoryHint: "/public/brand/",
  },
  navigation: [
    {
      id: "ask",
      label: "Ask & Resolve",
      href: "/",
      icon: "manage_search",
      summary:
        "Plain-language Query & Resolution Workbench that binds strictly to certified information products or routes governed builds.",
    },
    {
      id: "marketplace",
      label: "Information Marketplace",
      href: "/marketplace",
      icon: "inventory_2",
      summary:
        "Contract-backed catalog of certified enterprise information products spanning BigQuery, Snowflake, Databricks, Redshift, and Fabric.",
    },
    {
      id: "context-graph",
      label: "Context Graph",
      href: "/context",
      icon: "hub",
      summary:
        "Portable Meaning, Rules, and Memory layer mapping canonical business definitions across every cloud data platform.",
    },
    {
      id: "supervision",
      label: "Agent Supervision",
      href: "/supervision",
      icon: "fact_check",
      summary:
        "Engineer review and risk-tiered approval cockpit for automated builds, trust checks, and dual sign-off on PII products.",
    },
    {
      id: "adapters",
      label: "Cloud Adapters",
      href: "/adapters",
      icon: "cloud_sync",
      summary:
        "Zero-data-movement multi-cloud control plane and policy federation matrix keeping enterprise data in place.",
    },
    {
      id: "metering",
      label: "Metering & Impact",
      href: "/metering",
      icon: "monitoring",
      summary:
        "Consumption utility telemetry tracking time to trusted answer, product reuse rate, zero-touch share, cost, and trust score.",
    },
    {
      id: "audit",
      label: "Audit Ledger",
      href: "/audit",
      icon: "receipt_long",
      summary:
        "Immutable governance ledger recording every query, duplicate flag, policy evaluation, redaction event, and approval signature.",
    },
  ] satisfies NavItem[],
  personas: [
    {
      id: "BUSINESS_USER",
      label: "Business User",
      memberName: "Priya Nair",
      department: "Global Retail Operations",
      clearanceLevel: "INTERNAL",
      clearanceSummary:
        "Receives certified answers only; PII columns are automatically redacted.",
    },
    {
      id: "ANALYST",
      label: "Analyst",
      memberName: "Marcus Vance",
      department: "Financial Planning & Analysis",
      clearanceLevel: "CONFIDENTIAL",
      clearanceSummary:
        "Queries certified finance products and proposes derivative metrics.",
    },
    {
      id: "DATA_SCIENTIST",
      label: "Data Scientist",
      memberName: "Dr. Ananya Rao",
      department: "Fraud & Risk Modeling",
      clearanceLevel: "CONFIDENTIAL",
      clearanceSummary:
        "Consumes governed feature vectors and requests cross-cloud model builds.",
    },
    {
      id: "DATA_ENGINEER",
      label: "Data Engineer",
      memberName: "David Chen",
      department: "Enterprise Data Platform",
      clearanceLevel: "RESTRICTED_PII",
      clearanceSummary:
        "Reviews agent SQL/dbt diffs, verifies trust checks, and approves publishing.",
    },
    {
      id: "AI_AGENT",
      label: "AI Agent",
      memberName: "Meridian Copilot Service",
      department: "Autonomous Analytics",
      clearanceLevel: "INTERNAL",
      clearanceSummary:
        "Executes metered MCP tool queries restricted strictly to certified contracts.",
    },
  ] satisfies PersonaProfile[],
} as const;
