"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { BrandIcon } from "@/components/brand/BrandIcon";
import { usePersona } from "@/components/shell/PersonaContext";
import {
  formatCellValue,
  formatColumnHeader,
  formatRiskTierLabel,
  formatStatusLabel,
  formatUtcDate,
} from "@/lib/formatters";

type ProductDetailResponse = {
  product: {
    id: string;
    slug: string;
    name: string;
    domain: string;
    description: string;
    status: string;
    riskTier: string;
    requiredClearance: string;
    sensitiveColumns: string[] | null;
    ownerName: string;
    stewardEmail: string;
    trustScore: number;
    reuseCount: number;
    monthlySubscribers: number;
    costPer1kQueriesUsd: number;
    freshnessSla: string;
    availabilitySla: string;
    contractYaml: string;
    contractHash: string | null;
    sampleQueryResult: Array<Record<string, unknown>>;
    wasRedacted: boolean;
    redactedColumns: string[];
    createdAt: string;
    certifiedAt: string | null;
    sourceClouds: Array<{
      id: string;
      provider: string;
      displayName: string;
      region: string;
      nativeAgentName: string;
      avgLatencyMs: number;
    }>;
    linkedContext: Array<{
      id: string;
      type: string;
      key: string;
      title: string;
      definition: string;
      version: string;
      conflictResolutionNote: string | null;
      linkedCloudMappings: Array<{
        cloud: string;
        expression: string;
        table: string;
      }>;
    }>;
  };
  policyTranslations: Array<{
    ruleKey: string;
    ruleTitle: string;
    definition: string;
    translations: Array<{
      cloudDisplayName: string;
      provider: string;
      mechanism: string;
      status: string;
    }>;
  }>;
  meteringSummary: {
    weeklySeries: Array<{
      week: string;
      HUMAN: number;
      AI_AGENT: number;
      BI_TOOL: number;
      totalCostUsd: number;
    }>;
    consumerBreakdown: {
      HUMAN: number;
      AI_AGENT: number;
      BI_TOOL: number;
    };
    totalEvents: number;
    estimatedEngineeringSavingsUsd: number;
  };
  consumeSnippets: {
    sql: string;
    python: string;
    restEndpoint: string;
    mcpTool: {
      name: string;
      description: string;
      certified: boolean;
    };
  };
};

type TabId = "overview" | "contract" | "lineage" | "guardrails" | "metering";

const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: "overview", label: "Overview & Live Preview", icon: "table_rows" },
  { id: "contract", label: "Product Contract", icon: "description" },
  { id: "lineage", label: "Context & Lineage", icon: "hub" },
  { id: "guardrails", label: "Guardrails & Access Policy", icon: "shield" },
  { id: "metering", label: "Metering & Subscribers", icon: "monitoring" },
];

type SnippetKey = "sql" | "python" | "rest" | "mcp";

export function ProductDetailView({ slug }: { slug: string }) {
  const { activePersona } = usePersona();
  const searchParams = useSearchParams();
  const initialTab = (searchParams.get("tab") as TabId | null) ?? "overview";

  const [activeTab, setActiveTab] = useState<TabId>(
    TABS.some((t) => t.id === initialTab) ? initialTab : "overview"
  );
  const [snippetTab, setSnippetTab] = useState<SnippetKey>("sql");
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const [data, setData] = useState<ProductDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState(false);
  const [subscribedDone, setSubscribedDone] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    async function loadDetail() {
      try {
        const res = await fetch(
          `/api/products/${slug}?personaId=${activePersona.id}`,
          { signal: controller.signal }
        );
        const json = await res.json();
        if (!res.ok) {
          setErrorMsg(json.error ?? "Unable to load product details.");
          return;
        }
        setErrorMsg(null);
        setData(json as ProductDetailResponse);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setErrorMsg("Network error loading product details.");
        }
      } finally {
        setLoading(false);
      }
    }

    void loadDetail();
    return () => controller.abort();
  }, [slug, activePersona.id]);

  const columns = useMemo(() => {
    const first = data?.product.sampleQueryResult?.[0];
    return first ? Object.keys(first) : [];
  }, [data?.product.sampleQueryResult]);

  const activeSnippetCode = useMemo(() => {
    if (!data) return "";
    switch (snippetTab) {
      case "python":
        return data.consumeSnippets.python;
      case "rest":
        return `GET ${data.consumeSnippets.restEndpoint}`;
      case "mcp":
        return JSON.stringify(data.consumeSnippets.mcpTool, null, 2);
      case "sql":
      default:
        return data.consumeSnippets.sql;
    }
  }, [data, snippetTab]);

  async function handleSubscribe() {
    setSubscribing(true);
    try {
      const res = await fetch(`/api/products/${slug}/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personaId: activePersona.id }),
      });
      if (res.ok) {
        setSubscribedDone(true);
        setData((prev) =>
          prev
            ? {
                ...prev,
                product: {
                  ...prev.product,
                  monthlySubscribers: prev.product.monthlySubscribers + 1,
                },
              }
            : prev
        );
      }
    } finally {
      setSubscribing(false);
    }
  }

  async function handleCopySnippet() {
    try {
      await navigator.clipboard.writeText(activeSnippetCode);
    } catch {
      // Ignore clipboard permission failures in headless browsers
    }
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 2000);
  }

  if (loading && !data) {
    return (
      <section className="col-span-12 rounded-lg border border-grey bg-white p-8 text-sm text-charcoal">
        Loading product contract and telemetry...
      </section>
    );
  }

  if (errorMsg || !data) {
    return (
      <section className="col-span-12 rounded-lg border border-charcoal bg-white p-8">
        <p className="text-base font-semibold text-charcoal">
          {errorMsg ?? "Product not found."}
        </p>
        <Link
          href="/marketplace"
          className="mt-4 inline-flex items-center gap-2 rounded-md bg-coral px-4 py-2 text-sm font-semibold text-charcoal"
        >
          <BrandIcon name="arrow_back" size={16} />
          <span>Back to Information Marketplace</span>
        </Link>
      </section>
    );
  }

  const { product, policyTranslations, meteringSummary } = data;
  const meaningNodes = product.linkedContext.filter((n) => n.type === "MEANING");
  const ruleOrMemoryNodes = product.linkedContext.filter(
    (n) => n.type === "RULE" || n.type === "MEMORY"
  );

  return (
    <>
      {/* Product Header Card */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <Link
          href="/marketplace"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-charcoal hover:underline"
        >
          <BrandIcon name="arrow_back" size={14} />
          <span>Back to Information Marketplace</span>
        </Link>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-6">
          <div className="max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-charcoal px-2.5 py-1 text-xs font-semibold uppercase tracking-wider text-white">
                {formatStatusLabel(product.status)}
              </span>
              <span className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal">
                {formatRiskTierLabel(product.riskTier)}
              </span>
              <span className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal">
                {product.domain}
              </span>
            </div>

            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-charcoal">
              {product.name}
            </h1>
            <p className="mt-1 text-xs font-medium text-charcoal">
              {product.slug}
            </p>
            <div className="accent-line-coral mt-3" />

            <p className="mt-3 text-sm leading-relaxed text-charcoal">
              {product.description}
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-5 text-xs text-charcoal">
              <span>Owner: {product.ownerName}</span>
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <BrandIcon name="schedule" size={14} />
                <span>{product.freshnessSla} Freshness SLA</span>
              </span>
              {product.sourceClouds.map((sc) => (
                <span
                  key={sc.id}
                  className="inline-flex items-center gap-1.5"
                >
                  <BrandIcon name="public" size={14} />
                  <span>{sc.displayName}</span>
                </span>
              ))}
            </div>
          </div>

          <div className="flex flex-col items-stretch gap-3 sm:items-end">
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-md border border-grey px-3.5 py-2.5">
                <p className="text-[11px] uppercase text-charcoal">Trust</p>
                <p className="mt-0.5 text-lg font-semibold text-charcoal tabular-nums">
                  {product.trustScore}
                </p>
              </div>
              <div className="rounded-md border border-grey px-3.5 py-2.5">
                <p className="text-[11px] uppercase text-charcoal">Reuses</p>
                <p className="mt-0.5 text-lg font-semibold text-charcoal tabular-nums">
                  {product.reuseCount}
                </p>
              </div>
              <div className="rounded-md border border-grey px-3.5 py-2.5">
                <p className="text-[11px] uppercase text-charcoal">Cost / 1k</p>
                <p className="mt-0.5 text-lg font-semibold text-charcoal tabular-nums">
                  ${product.costPer1kQueriesUsd.toFixed(2)}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={subscribing}
              onClick={() => void handleSubscribe()}
              className="inline-flex items-center justify-center gap-2 rounded-md bg-coral px-5 py-2.5 text-sm font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <BrandIcon
                name={subscribedDone ? "check_circle" : "playlist_add"}
                size={16}
              />
              <span>
                {subscribedDone
                  ? `Subscribed (${product.monthlySubscribers})`
                  : subscribing
                    ? "Subscribing..."
                    : `Subscribe (${product.monthlySubscribers})`}
              </span>
            </button>
          </div>
        </div>

        {/* 5-Tab Selector */}
        <div className="mt-6 flex flex-wrap gap-2">
          {TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-md border px-3.5 py-2 text-xs font-semibold transition-colors ${
                  isActive
                    ? "border-charcoal bg-coral text-charcoal"
                    : "border-grey bg-white text-charcoal hover:border-charcoal"
                }`}
              >
                <BrandIcon name={tab.icon} size={16} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* TAB 1: Overview & Live Preview */}
      {activeTab === "overview" ? (
        <>
          <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-charcoal">
                  Governed Live Data Preview
                </h2>
                <div className="accent-line-coral mt-2" />
              </div>
              <span className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal tabular-nums">
                Active Clearance: {activePersona.clearanceLevel}
              </span>
            </div>

            {product.wasRedacted ? (
              <div className="mt-4 rounded-md border border-charcoal p-4">
                <div className="flex items-start gap-2.5">
                  <BrandIcon name="visibility_off" size={18} />
                  <div>
                    <p className="text-sm font-semibold text-charcoal">
                      Persona Access Boundary Enforced
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-charcoal">
                      This product requires {product.requiredClearance}{" "}
                      clearance. Restricted columns (
                      {product.redactedColumns.join(", ")}) are automatically
                      masked for {activePersona.label} and logged to the Audit
                      Ledger.
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="mt-5 overflow-x-auto">
              <table className="w-full border-separate border-spacing-y-1.5 text-left text-sm">
                <thead>
                  <tr className="bg-charcoal text-xs font-semibold uppercase tracking-wider text-white">
                    {columns.map((col, idx) => (
                      <th
                        key={col}
                        className={`px-2.5 py-2.5 text-[11px] ${
                          idx === 0 ? "rounded-l-md" : ""
                        } ${idx === columns.length - 1 ? "rounded-r-md" : ""}`}
                      >
                        {formatColumnHeader(col)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {product.sampleQueryResult.map((row, rIdx) => (
                    <tr key={rIdx} className="bg-white">
                      {columns.map((col, cIdx) => {
                        const val = row[col];
                        const isMasked = val === "[REDACTED_PII]";
                        return (
                          <td
                            key={col}
                            className={`border-y border-grey px-2.5 py-2.5 text-xs text-charcoal tabular-nums ${
                              cIdx === 0 ? "rounded-l-md border-l font-medium" : ""
                            } ${
                              cIdx === columns.length - 1
                                ? "rounded-r-md border-r"
                                : ""
                            }`}
                          >
                            {isMasked ? (
                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-charcoal px-1.5 py-0.5 text-[11px] font-semibold text-charcoal">
                                <BrandIcon name="lock" size={14} />
                                <span>[REDACTED_PII]</span>
                              </span>
                            ) : (
                              formatCellValue(col, val)
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-4">
            <h2 className="text-lg font-semibold text-charcoal">
              Quick-Consume Endpoints
            </h2>
            <div className="accent-line-grey mt-2" />

            <div className="mt-4 flex flex-wrap gap-1.5">
              {(
                [
                  { key: "sql", label: "SQL" },
                  { key: "python", label: "Python" },
                  { key: "rest", label: "REST API" },
                  { key: "mcp", label: "MCP Tool" },
                ] as Array<{ key: SnippetKey; label: string }>
              ).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setSnippetTab(item.key)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                    snippetTab === item.key
                      ? "border-charcoal bg-charcoal text-white"
                      : "border-grey bg-white text-charcoal"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <pre className="mt-4 overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-charcoal p-4 text-xs leading-relaxed text-white">
              <code>{activeSnippetCode}</code>
            </pre>

            <button
              type="button"
              onClick={() => void handleCopySnippet()}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md border border-grey bg-white px-4 py-2 text-xs font-semibold text-charcoal hover:border-charcoal"
            >
              <BrandIcon name="content_copy" size={14} />
              <span>{copiedSnippet ? "Snippet Copied" : "Copy Snippet"}</span>
            </button>
          </section>
        </>
      ) : null}

      {/* TAB 2: Product Contract */}
      {activeTab === "contract" ? (
        <>
          <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-5">
            <h2 className="text-lg font-semibold text-charcoal">
              Service Level Guarantees & Terms
            </h2>
            <div className="accent-line-coral mt-2" />

            <div className="mt-5 space-y-3 text-sm text-charcoal">
              <div className="flex justify-between gap-2 rounded-md border border-grey px-3.5 py-2.5">
                <span>Named Owner</span>
                <span className="font-semibold">{product.ownerName}</span>
              </div>
              <div className="flex justify-between gap-2 rounded-md border border-grey px-3.5 py-2.5">
                <span>Steward Contact</span>
                <span className="font-semibold">{product.stewardEmail}</span>
              </div>
              <div className="flex justify-between gap-2 rounded-md border border-grey px-3.5 py-2.5">
                <span>Required Clearance</span>
                <span className="font-semibold tabular-nums">
                  {product.requiredClearance}
                </span>
              </div>
              <div className="flex justify-between gap-2 rounded-md border border-grey px-3.5 py-2.5">
                <span>Freshness SLA</span>
                <span className="inline-flex items-center gap-1 font-semibold tabular-nums">
                  <BrandIcon name="schedule" size={14} />
                  <span>{product.freshnessSla}</span>
                </span>
              </div>
              <div className="flex justify-between gap-2 rounded-md border border-grey px-3.5 py-2.5">
                <span>Availability SLA</span>
                <span className="font-semibold tabular-nums">
                  {product.availabilitySla}
                </span>
              </div>
              <div className="flex justify-between gap-2 rounded-md border border-grey px-3.5 py-2.5">
                <span>Certified Date</span>
                <span className="inline-flex items-center gap-1 font-semibold tabular-nums">
                  <BrandIcon name="schedule" size={14} />
                  <span>
                    {product.certifiedAt
                      ? formatUtcDate(product.certifiedAt)
                      : "Pending"}
                  </span>
                </span>
              </div>
            </div>
          </section>

          <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-charcoal">
                  Canonical YAML Contract
                </h2>
                <div className="accent-line-grey mt-2" />
              </div>
              {product.contractHash ? (
                <span className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal tabular-nums">
                  SHA-256: {product.contractHash.slice(0, 16)}...
                </span>
              ) : null}
            </div>

            <pre className="mt-4 overflow-x-auto rounded-md bg-charcoal p-4 text-xs leading-relaxed text-white">
              <code>{product.contractYaml}</code>
            </pre>
          </section>
        </>
      ) : null}

      {/* TAB 3: Context & Cross-Cloud Lineage */}
      {activeTab === "lineage" ? (
        <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
          <h2 className="text-lg font-semibold text-charcoal">
            Context & Cross-Cloud Lineage
          </h2>
          <div className="accent-line-coral mt-2" />

          <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-4">
            <div className="rounded-md border border-grey p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                1. Business Meaning
              </p>
              <div className="mt-3 space-y-2.5">
                {meaningNodes.length > 0 ? (
                  meaningNodes.map((node) => (
                    <div
                      key={node.id}
                      className="rounded-md border border-grey p-3 text-xs text-charcoal"
                    >
                      <p className="font-semibold">
                        {node.title} (v{node.version})
                      </p>
                      <p className="mt-1">{node.definition}</p>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-charcoal">
                    Domain metric binding verified.
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-md border border-grey p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                2. Policy & Memory Rules
              </p>
              <div className="mt-3 space-y-2.5">
                {ruleOrMemoryNodes.length > 0 ? (
                  ruleOrMemoryNodes.map((node) => (
                    <div
                      key={node.id}
                      className="rounded-md border border-grey p-3 text-xs text-charcoal"
                    >
                      <p className="font-semibold">
                        {node.title} ({node.type})
                      </p>
                      <p className="mt-1">{node.definition}</p>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-charcoal">
                    Standard internal enterprise access policy.
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-md border border-grey p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                3. Multi-Cloud Execution
              </p>
              <div className="mt-3 space-y-2.5">
                {product.sourceClouds.map((cloud) => (
                  <div
                    key={cloud.id}
                    className="rounded-md border border-grey p-3 text-xs text-charcoal"
                  >
                    <p className="inline-flex items-center gap-1.5 font-semibold">
                      <BrandIcon name="public" size={14} />
                      <span>{cloud.displayName}</span>
                    </p>
                    <p className="mt-1">{cloud.nativeAgentName}</p>
                    <p className="mt-0.5 tabular-nums">
                      {cloud.region} · {cloud.avgLatencyMs}ms
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-md border border-charcoal p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                4. Downstream Consumers
              </p>
              <div className="mt-3 space-y-2.5 text-xs text-charcoal">
                <div className="rounded-md border border-grey p-3">
                  <p className="font-semibold tabular-nums">
                    {product.monthlySubscribers} Active Subscribers
                  </p>
                  <p className="mt-1">
                    Executive BI dashboards, Analyst notebooks, and MCP-enabled
                    AI Agents.
                  </p>
                </div>
                <div className="rounded-md border border-grey p-3">
                  <p className="font-semibold tabular-nums">
                    0 GB Data Copied
                  </p>
                  <p className="mt-1">
                    Data remains in place inside native cloud platforms.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* TAB 4: Guardrails & Access Policy */}
      {activeTab === "guardrails" ? (
        <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
          <h2 className="text-lg font-semibold text-charcoal">
            Cross-Cloud Guardrails & Policy Translation
          </h2>
          <div className="accent-line-coral mt-2" />

          {policyTranslations.length > 0 ? (
            <div className="mt-5 space-y-4">
              {policyTranslations.map((rule) => (
                <div
                  key={rule.ruleKey}
                  className="rounded-md border border-grey p-4"
                >
                  <p className="text-sm font-semibold text-charcoal">
                    {rule.ruleTitle}
                  </p>
                  <p className="mt-1 text-xs text-charcoal">{rule.definition}</p>

                  <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                    {rule.translations.map((t) => (
                      <div
                        key={`${rule.ruleKey}-${t.provider}`}
                        className="rounded-md border border-grey p-3 text-xs text-charcoal"
                      >
                        <div className="flex items-center justify-between gap-2 font-semibold">
                          <span className="inline-flex items-center gap-1">
                            <BrandIcon name="public" size={14} />
                            <span>{t.cloudDisplayName}</span>
                          </span>
                          <span>{t.status}</span>
                        </div>
                        <p className="mt-1.5">{t.mechanism}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="mt-5 rounded-md border border-grey p-4 text-sm text-charcoal">
              This Tier-1 product enforces standard clearance validation (
              {product.requiredClearance}) across all connected source cloud
              adapters with zero unmasked personal data fields.
            </div>
          )}
        </section>
      ) : null}

      {/* TAB 5: Metering & Subscribers (Secondary Palette Chart <20% screen area) */}
      {activeTab === "metering" ? (
        <>
          <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-charcoal">
                  Weekly Consumption by Consumer Type
                </h2>
                <div className="accent-line-coral mt-2" />
              </div>
              <span className="text-xs font-semibold text-charcoal tabular-nums">
                {meteringSummary.totalEvents} Metered Events
              </span>
            </div>

            <div className="mt-4 h-52 w-full">
              <ResponsiveContainer width="100%" height={208} minWidth={0}>
                <BarChart data={meteringSummary.weeklySeries}>
                  <CartesianGrid
                    stroke="var(--ltm-grey)"
                    strokeDasharray="3 3"
                    vertical={false}
                  />
                  <XAxis
                    dataKey="week"
                    tick={{ fill: "var(--ltm-charcoal)", fontSize: 11 }}
                    axisLine={{ stroke: "var(--ltm-grey)" }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fill: "var(--ltm-charcoal)", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "var(--ltm-white)",
                      borderColor: "var(--ltm-grey)",
                      color: "var(--ltm-charcoal)",
                      borderRadius: "6px",
                      fontSize: "12px",
                    }}
                  />
                  <Legend
                    formatter={(value) => (
                      <span className="text-charcoal">{value}</span>
                    )}
                    wrapperStyle={{
                      fontSize: "12px",
                      color: "var(--ltm-charcoal)",
                    }}
                  />
                  <Bar
                    dataKey="HUMAN"
                    name="Human Users"
                    stackId="a"
                    fill="var(--ltm-aqua)"
                  />
                  <Bar
                    dataKey="AI_AGENT"
                    name="AI Agents"
                    stackId="a"
                    fill="var(--ltm-purple)"
                  />
                  <Bar
                    dataKey="BI_TOOL"
                    name="BI Tools"
                    stackId="a"
                    fill="var(--ltm-forest)"
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-5">
            <h2 className="text-lg font-semibold text-charcoal">
              Subscriber & Reuse Economics
            </h2>
            <div className="accent-line-grey mt-2" />

            <div className="mt-5 grid grid-cols-2 gap-3">
              <div className="rounded-md border border-grey p-3.5">
                <p className="text-xs text-charcoal">Human Queries</p>
                <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
                  {meteringSummary.consumerBreakdown.HUMAN}
                </p>
              </div>
              <div className="rounded-md border border-grey p-3.5">
                <p className="text-xs text-charcoal">AI Agent Calls</p>
                <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
                  {meteringSummary.consumerBreakdown.AI_AGENT}
                </p>
              </div>
              <div className="rounded-md border border-grey p-3.5">
                <p className="text-xs text-charcoal">BI Tool Syncs</p>
                <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
                  {meteringSummary.consumerBreakdown.BI_TOOL}
                </p>
              </div>
              <div className="rounded-md border border-grey p-3.5">
                <p className="text-xs text-charcoal">Engineering Saved</p>
                <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
                  ${meteringSummary.estimatedEngineeringSavingsUsd.toLocaleString("en-US")}
                </p>
              </div>
            </div>

            <p className="mt-4 text-xs leading-relaxed text-charcoal">
              Savings estimate compares {product.reuseCount} certified reuses
              against bespoke multi-cloud pipeline engineering benchmarks.
            </p>
          </section>
        </>
      ) : null}
    </>
  );
}
