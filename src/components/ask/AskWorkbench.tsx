"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BrandIcon } from "@/components/brand/BrandIcon";
import { SUPERVISION_CHANGED_EVENT } from "@/components/shell/AppShell";
import { usePersona } from "@/components/shell/PersonaContext";
import { BRAND_CONFIG } from "@/config/brand";
import {
  formatCellValue,
  formatColumnHeader,
  formatRiskTierLabel,
  formatStatusLabel,
} from "@/lib/formatters";

type ContextNodeDto = {
  id: string;
  type: string;
  key: string;
  title: string;
  definition: string;
  domain: string;
  ownerName: string;
  version: string;
  conflictResolutionNote: string | null;
  linkedCloudMappings: Array<{
    cloud: string;
    expression: string;
    table: string;
  }>;
};

type CertifiedProductDto = {
  id: string;
  slug: string;
  name: string;
  domain: string;
  description: string;
  status: string;
  riskTier: string;
  requiredClearance: string;
  ownerName: string;
  stewardEmail: string;
  sourceClouds: string[];
  trustScore: number;
  reuseCount: number;
  monthlySubscribers: number;
  costPer1kQueriesUsd: number;
  freshnessSla: string;
  availabilitySla: string;
  contractYaml: string;
  sampleQueryResult: Array<Record<string, unknown>>;
  redactedColumns?: string[];
  wasRedacted?: boolean;
};

type BlueprintDto = {
  prompt: string;
  justification: string | null;
  proposedSlug: string;
  proposedName: string;
  domain: string;
  riskTier: string;
  requiresDualSignOff: boolean;
  targetCloud: {
    id: string;
    provider: string;
    displayName: string;
    region: string;
    nativeAgentName: string;
    avgLatencyMs: number;
    executionMode?: string;
    connectionMode?: string;
  };
  estimatedCostPer1kUsd: number;
  adapterRationale: string;
  generatedSql: string;
  checks: Array<{ name: string; status: string; detail: string }>;
  steps: Array<{ step: string; state: string }>;
  draftContractYaml: string;
};

type AskResponseDto = {
  resolutionPath: "REUSED_EXISTING" | "DUPLICATE_FLAGGED" | "BUILD_NEW";
  engineMode?: "LIVE_LLM" | "LOCAL_BM25_SEMANTIC" | string;
  executionMode?: "LIVE_WAREHOUSE" | "SANDBOX_SIMULATION" | string;
  trace: {
    contextMapped: ContextNodeDto[];
    policyChecked: {
      passed: boolean;
      wasRedacted?: boolean;
      redactedColumns?: string[];
      actorClearance: string;
      requiredClearance?: string;
      escalatedToTier3?: boolean;
      detectedSensitiveTerms?: string[];
      note?: string;
    };
    marketplaceScanCount: number;
    engineMode?: "LIVE_LLM" | "LOCAL_BM25_SEMANTIC" | string;
    executionMode?: "LIVE_WAREHOUSE" | "SANDBOX_SIMULATION" | string;
    llmProvider?: string;
    confidence?: number;
    semanticLatencyMs?: number;
  };
  product?: CertifiedProductDto;
  duplicateWarning?: {
    overlapPct: number;
    message: string;
    product: CertifiedProductDto;
  };
  blueprint?: BlueprintDto;
};

const DEMO_PROMPTS = [
  {
    id: "certified",
    label: "Certified Reuse",
    icon: "verified_user",
    prompt: "Show enterprise active customer 360",
  },
  {
    id: "duplicate",
    label: "Duplicate Guardrail",
    icon: "warning",
    prompt: "Monthly churn rate by region",
  },
  {
    id: "tier2",
    label: "Tier-2 New Build",
    icon: "engineering",
    prompt: "Cross-cloud B2B net revenue margin by partner segment",
  },
  {
    id: "tier3",
    label: "Tier-3 PII Build",
    icon: "shield",
    prompt: "EU customer email conversion and Basel III exposure",
  },
] as const;

type AskWorkbenchProps = {
  taglineAssetSrc?: string | null;
};

export function AskWorkbench({ taglineAssetSrc = null }: AskWorkbenchProps) {
  const { activePersona } = usePersona();
  const [promptInput, setPromptInput] = useState<string>(DEMO_PROMPTS[0].prompt);
  const [lastSubmitted, setLastSubmitted] = useState<{
    prompt: string;
    forceBuild?: boolean;
    useProductSlug?: string;
    justification?: string;
  } | null>(null);
  const [result, setResult] = useState<AskResponseDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedContextNode, setSelectedContextNode] =
    useState<ContextNodeDto | null>(null);
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");

  const [subscribedSlug, setSubscribedSlug] = useState<string | null>(null);
  const [subscribeLoading, setSubscribeLoading] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  const [showJustificationForm, setShowJustificationForm] = useState(false);
  const [justificationInput, setJustificationInput] = useState("");

  const [contractViewMode, setContractViewMode] = useState<"summary" | "yaml">(
    "summary"
  );
  const [dispatching, setDispatching] = useState(false);
  const [activeBuildStepIndex, setActiveBuildStepIndex] = useState<number>(-1);
  const [dispatchedRequest, setDispatchedRequest] = useState<{
    id: string;
    status: string;
    riskTier: string;
    proposedProductName: string;
  } | null>(null);

  const runAsk = useCallback(
    async (opts: {
      prompt: string;
      forceBuild?: boolean;
      useProductSlug?: string;
      justification?: string;
    }) => {
      setLoading(true);
      setErrorMsg(null);
      setSelectedContextNode(null);
      setDispatchedRequest(null);
      setActiveBuildStepIndex(-1);
      setShowJustificationForm(false);
      setSubscribedSlug(null);
      setCopiedEndpoint(false);

      try {
        const response = await fetch("/api/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: opts.prompt,
            personaId: activePersona.id,
            forceBuild: opts.forceBuild ?? false,
            useProductSlug: opts.useProductSlug,
            justification: opts.justification,
          }),
        });
        const data = await response.json();
        if (!response.ok) {
          setErrorMsg(data.error ?? "Unable to resolve your request.");
          setResult(null);
          return;
        }
        setResult(data as AskResponseDto);
        setLastSubmitted(opts);
        setSortColumn(null);
      } catch {
        setErrorMsg(
          `Network error communicating with ${BRAND_CONFIG.productName} control plane.`
        );
      } finally {
        setLoading(false);
      }
    },
    [activePersona.id]
  );

  // Re-run automatically when user switches Personas in top bar so PII masking reacts live
  useEffect(() => {
    const controller = new AbortController();
    const requestPayload = lastSubmitted ?? { prompt: DEMO_PROMPTS[0].prompt };

    async function syncForPersona() {
      try {
        const response = await fetch("/api/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            prompt: requestPayload.prompt,
            personaId: activePersona.id,
            forceBuild: requestPayload.forceBuild ?? false,
            useProductSlug: requestPayload.useProductSlug,
            justification: requestPayload.justification,
          }),
        });
        const data = await response.json();
        if (!response.ok) {
          setErrorMsg(data.error ?? "Unable to resolve your request.");
          setResult(null);
          return;
        }
        setResult(data as AskResponseDto);
        setLastSubmitted(requestPayload);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setErrorMsg(
            `Network error communicating with ${BRAND_CONFIG.productName} control plane.`
          );
        }
      } finally {
        setLoading(false);
      }
    }

    void syncForPersona();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePersona.id]);

  const sortedSampleRows = useMemo(() => {
    const rows = result?.product?.sampleQueryResult ?? [];
    if (!sortColumn) return rows;
    return [...rows].sort((a, b) => {
      const av = a[sortColumn];
      const bv = b[sortColumn];
      if (typeof av === "number" && typeof bv === "number") {
        return sortDirection === "asc" ? av - bv : bv - av;
      }
      const as = String(av ?? "");
      const bs = String(bv ?? "");
      return sortDirection === "asc"
        ? as.localeCompare(bs)
        : bs.localeCompare(as);
    });
  }, [result?.product?.sampleQueryResult, sortColumn, sortDirection]);

  const tableColumns = useMemo(() => {
    const first = sortedSampleRows[0];
    return first ? Object.keys(first) : [];
  }, [sortedSampleRows]);

  function handleSort(col: string) {
    if (sortColumn === col) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortColumn(col);
      setSortDirection("desc");
    }
  }

  async function handleSubscribe(slug: string) {
    setSubscribeLoading(true);
    try {
      const res = await fetch(`/api/products/${slug}/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personaId: activePersona.id }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErrorMsg(json.error ?? "Unable to subscribe to product.");
        return;
      }
      setSubscribedSlug(slug);
      setResult((prev) =>
        prev?.product
          ? {
              ...prev,
              product: {
                ...prev.product,
                monthlySubscribers: prev.product.monthlySubscribers + 1,
              },
            }
          : prev
      );
    } finally {
      setSubscribeLoading(false);
    }
  }

  async function handleCopyEndpoint(slug: string) {
    const endpoint = `${window.location.origin}/api/products/${slug}?personaId=${activePersona.id}`;
    try {
      await navigator.clipboard.writeText(endpoint);
    } catch {
      // Clipboard API may be restricted in headless mode; still show confirmation state
    }
    setCopiedEndpoint(true);
    setTimeout(() => setCopiedEndpoint(false), 2500);
  }

  async function handleDispatchAgent() {
    if (!result?.blueprint || dispatching) return;
    setDispatching(true);
    setErrorMsg(null);

    // Step through visual build progression cleanly before persisting to SQLite
    const stepCount = result.blueprint.steps.length;
    for (let i = 0; i < stepCount; i++) {
      setActiveBuildStepIndex(i);
      await new Promise((resolve) => setTimeout(resolve, 260));
    }

    try {
      const res = await fetch("/api/build-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: result.blueprint.prompt,
          personaId: activePersona.id,
          targetCloudId: result.blueprint.targetCloud.id,
          proposedName: result.blueprint.proposedName,
          proposedDomain: result.blueprint.domain,
          justification: result.blueprint.justification ?? undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error ?? "Failed to dispatch engineering agent.");
        return;
      }
      setDispatchedRequest({
        id: data.buildRequest.id,
        status: data.buildRequest.status,
        riskTier: data.buildRequest.riskTier,
        proposedProductName: data.buildRequest.proposedProductName,
      });
      window.dispatchEvent(new Event(SUPERVISION_CHANGED_EVENT));
    } catch {
      setErrorMsg("Failed to persist build request.");
    } finally {
      setDispatching(false);
    }
  }

  const outcomeLabel =
    result?.resolutionPath === "REUSED_EXISTING"
      ? "Certified Product Match"
      : result?.resolutionPath === "DUPLICATE_FLAGGED"
        ? "Duplicate Guardrail Flagged"
        : result?.resolutionPath === "BUILD_NEW"
          ? "Agent Build Blueprint"
          : "Awaiting Query";

  const traceEngineMode =
    result?.trace.engineMode ?? result?.engineMode ?? null;
  const traceExecutionMode =
    result?.trace.executionMode ??
    result?.executionMode ??
    result?.blueprint?.targetCloud?.executionMode ??
    result?.blueprint?.targetCloud?.connectionMode ??
    null;

  return (
    <>
      {/* Editorial Welcome Hero & Ask Input */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:p-8">
        {taglineAssetSrc ? (
          <div className="grid grid-cols-12 items-center gap-6">
            <div className="col-span-12 lg:col-span-7">
              <p className="text-xs font-semibold uppercase tracking-widest text-charcoal">
                {BRAND_CONFIG.productSubtitle}
              </p>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight text-charcoal">
                Information as a Utility, on Any Cloud
              </h1>
              <div className="accent-line-coral mt-4" />
              <p className="mt-4 max-w-2xl text-sm leading-relaxed text-charcoal">
                Ask a plain-language question or describe a new information
                product. Answers bind strictly to certified products under your
                active persona clearance, or route governed agent builds for
                engineering approval.
              </p>
            </div>

            <div className="col-span-12 lg:col-span-5">
              <div className="overflow-hidden rounded-lg border border-grey bg-white p-1.5">
                <img
                  src={taglineAssetSrc}
                  alt={BRAND_CONFIG.tagline}
                  className="h-auto w-full object-contain"
                />
              </div>
            </div>
          </div>
        ) : (
          <>
            <p className="text-xs font-semibold uppercase tracking-widest text-charcoal">
              {BRAND_CONFIG.tagline}
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight text-charcoal">
              Information as a Utility, on Any Cloud
            </h1>
            <div className="accent-line-coral mt-4" />
            <p className="mt-4 max-w-3xl text-sm leading-relaxed text-charcoal">
              Ask a plain-language question or describe a new information
              product. Answers bind strictly to certified products under your
              active persona clearance, or route governed agent builds for
              engineering approval.
            </p>
          </>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runAsk({ prompt: promptInput });
          }}
          className="mt-6 flex flex-col gap-3 sm:flex-row"
        >
          <div className="relative flex-1">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-charcoal">
              <BrandIcon name="manage_search" size={18} />
            </span>
            <input
              type="text"
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder="Ask a business question or describe an information product..."
              aria-label={`Ask ${BRAND_CONFIG.productName} prompt`}
              className="w-full rounded-md border border-grey bg-white py-3 pl-10 pr-4 text-sm text-charcoal placeholder:text-charcoal/60 focus:border-charcoal focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading || promptInput.trim().length < 3}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-coral px-5 py-3 text-sm font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <span>{loading ? "Resolving..." : `Ask ${BRAND_CONFIG.productName}`}</span>
            <BrandIcon name="arrow_forward" size={16} />
          </button>
        </form>

        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-charcoal">
            Executive Demos
          </span>
          {DEMO_PROMPTS.map((demo) => {
            const isSelected = promptInput === demo.prompt;
            return (
              <button
                key={demo.id}
                type="button"
                onClick={() => {
                  setPromptInput(demo.prompt);
                  void runAsk({ prompt: demo.prompt });
                }}
                className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium text-charcoal transition-colors ${
                  isSelected
                    ? "border-charcoal bg-white font-semibold"
                    : "border-grey bg-white hover:border-charcoal"
                }`}
              >
                <BrandIcon name={demo.icon} size={14} />
                <span>{demo.label}</span>
              </button>
            );
          })}
        </div>

        {errorMsg ? (
          <div className="mt-4 rounded-md border border-charcoal bg-white px-4 py-3 text-sm text-charcoal">
            {errorMsg}
          </div>
        ) : null}
      </section>

      {/* Horizontal 4-Step Resolution Trace Bar */}
      {result ? (
        <section className="col-span-12 rounded-lg border border-grey bg-white p-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            {/* Step 1: Context Mapped */}
            <div className="rounded-md border border-grey bg-white p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-charcoal tabular-nums">
                  1. Context Mapped
                </span>
                <BrandIcon name="check_circle" size={16} />
              </div>
              <div className="accent-line-coral mt-2" />
              <div className="mt-3 flex flex-wrap gap-1.5">
                {result.trace.contextMapped.map((node) => {
                  const active = selectedContextNode?.id === node.id;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() =>
                        setSelectedContextNode(active ? null : node)
                      }
                      className={`rounded-md border px-2 py-1 text-left text-xs text-charcoal transition-colors ${
                        active
                          ? "border-charcoal bg-coral font-semibold"
                          : "border-grey bg-white hover:border-charcoal"
                      }`}
                    >
                      {node.title}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 2: Policy Checked */}
            <div className="rounded-md border border-grey bg-white p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-charcoal tabular-nums">
                  2. Policy Checked
                </span>
                <BrandIcon
                  name={
                    result.trace.policyChecked.wasRedacted
                      ? "visibility_off"
                      : "verified_user"
                  }
                  size={16}
                />
              </div>
              <div className="accent-line-grey mt-2" />
              <p className="mt-3 text-sm font-semibold text-charcoal tabular-nums">
                {activePersona.label} ({result.trace.policyChecked.actorClearance})
              </p>
              <p className="mt-1 text-xs text-charcoal">
                {result.trace.policyChecked.wasRedacted
                  ? "Restricted columns masked in real time"
                  : result.trace.policyChecked.escalatedToTier3
                    ? "PII or regulatory context locked to Tier 3"
                    : "Clearance satisfied across source clouds"}
              </p>
            </div>

            {/* Step 3: Marketplace Check */}
            <div className="rounded-md border border-grey bg-white p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-charcoal tabular-nums">
                  3. Marketplace Check
                </span>
                <BrandIcon name="inventory_2" size={16} />
              </div>
              <div className="accent-line-grey mt-2" />
              <p className="mt-3 text-sm font-semibold text-charcoal tabular-nums">
                Scanned {result.trace.marketplaceScanCount} Certified Products
              </p>
              <p className="mt-1 text-xs text-charcoal">
                Uncertified draft tables excluded automatically
              </p>
            </div>

            {/* Step 4: Outcome */}
            <div className="rounded-md border border-charcoal bg-white p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-charcoal tabular-nums">
                  4. Outcome
                </span>
                <BrandIcon name="fact_check" size={16} />
              </div>
              <div className="accent-line-coral mt-2" />
              <p className="mt-3 text-sm font-semibold text-charcoal">
                {outcomeLabel}
              </p>
              <p className="mt-1 text-xs text-charcoal">
                {result.resolutionPath === "REUSED_EXISTING"
                  ? "Resolved from governed catalog"
                  : result.resolutionPath === "DUPLICATE_FLAGGED"
                    ? "Overlap detected prior to build"
                    : "Ready for agent execution"}
              </p>
            </div>
          </div>

          {traceEngineMode || traceExecutionMode ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-charcoal tabular-nums">
              <div className="flex flex-wrap items-center gap-2">
                {traceEngineMode ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-grey px-2.5 py-1 font-medium text-charcoal">
                    <BrandIcon name="hub" size={14} />
                    <span>
                      Semantic Engine:{" "}
                      {traceEngineMode === "LIVE_LLM"
                        ? "Live LLM"
                        : "Local BM25 Semantic"}
                    </span>
                  </span>
                ) : null}
                {traceExecutionMode ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-grey px-2.5 py-1 font-medium text-charcoal">
                    <BrandIcon name="cloud_sync" size={14} />
                    <span>
                      Execution Mode:{" "}
                      {traceExecutionMode === "LIVE_WAREHOUSE" ||
                      traceExecutionMode === "LIVE_CONNECTED"
                        ? "Live Connected"
                        : "Sandbox Simulation"}
                    </span>
                  </span>
                ) : null}
              </div>
              {typeof result.trace.semanticLatencyMs === "number" ? (
                <span>
                  Trace Latency: {result.trace.semanticLatencyMs}ms
                </span>
              ) : null}
            </div>
          ) : null}

          {/* Clickable Context Node Inspector */}
          {selectedContextNode ? (
            <div className="mt-4 rounded-md border border-charcoal bg-white p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                    Context Graph Node ({selectedContextNode.type})
                  </p>
                  <h3 className="mt-1 text-base font-semibold text-charcoal">
                    {selectedContextNode.title}
                  </h3>
                  <div className="accent-line-coral mt-2" />
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedContextNode(null)}
                  className="rounded-md border border-grey p-1.5 text-charcoal hover:border-charcoal"
                  aria-label="Close context inspector"
                >
                  <BrandIcon name="close" size={16} />
                </button>
              </div>
              <p className="mt-3 text-sm text-charcoal">
                {selectedContextNode.definition}
              </p>
              {selectedContextNode.conflictResolutionNote ? (
                <p className="mt-2 rounded-md border border-grey px-3 py-2 text-xs text-charcoal">
                  {selectedContextNode.conflictResolutionNote}
                </p>
              ) : null}
              <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-3">
                {(selectedContextNode.linkedCloudMappings ?? []).map((m, idx) => (
                  <div
                    key={`${m.cloud}-${idx}`}
                    className="rounded-md border border-grey p-3 text-xs text-charcoal"
                  >
                    <p className="font-semibold">{m.cloud}</p>
                    <p className="mt-1">{m.table}</p>
                    <p className="mt-1 break-all">{m.expression}</p>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* PATH A: Certified Product Match (8-col Answer Card + 4-col Contract Sidebar) */}
      {result?.resolutionPath === "REUSED_EXISTING" && result.product ? (
        <>
          <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-8">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                  Governed Answer Card
                </p>
                <h2 className="mt-1 text-xl font-semibold text-charcoal">
                  {result.product.name}
                </h2>
                <div className="accent-line-coral mt-2.5" />
                <p className="mt-3 text-sm text-charcoal">
                  {result.product.description}
                </p>
              </div>

              <div className="rounded-md border border-grey px-3.5 py-2.5 text-right">
                <p className="text-xs uppercase tracking-wider text-charcoal">
                  Rows Returned
                </p>
                <p className="mt-0.5 text-lg font-semibold text-charcoal tabular-nums">
                  {sortedSampleRows.length}
                </p>
              </div>
            </div>

            {/* Live PII Redaction Notice */}
            {result.product.wasRedacted ? (
              <div className="mt-5 rounded-md border border-charcoal bg-white p-4">
                <div className="flex items-start gap-3">
                  <BrandIcon name="visibility_off" size={18} />
                  <div>
                    <p className="text-sm font-semibold text-charcoal">
                      Policy-Enforced PII Redaction Active
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-charcoal">
                      Columns{" "}
                      {(result.product.redactedColumns ?? []).join(", ")} are
                      masked for {activePersona.label} (
                      {activePersona.clearanceLevel} clearance). Switch to Data
                      Engineer in the top bar to inspect unmasked values. This
                      redaction event was written to the Audit Ledger.
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            {/* Clean Sortable Data Table */}
            <div className="mt-6 overflow-x-auto">
              <table className="w-full border-separate border-spacing-y-1.5 text-left text-sm">
                <thead>
                  <tr className="bg-charcoal text-white">
                    {tableColumns.map((col, idx) => (
                      <th
                        key={col}
                        className={`px-3.5 py-2.5 font-medium ${
                          idx === 0 ? "rounded-l-md" : ""
                        } ${
                          idx === tableColumns.length - 1 ? "rounded-r-md" : ""
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSort(col)}
                          className="inline-flex items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-wider text-white"
                        >
                          <span>{formatColumnHeader(col)}</span>
                          <BrandIcon name="sort" size={14} />
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sortedSampleRows.map((row, rowIdx) => (
                    <tr key={rowIdx} className="bg-white">
                      {tableColumns.map((col, colIdx) => {
                        const rawVal = row[col];
                        const isRedactedCell = rawVal === "[REDACTED_PII]";
                        return (
                          <td
                            key={col}
                            className={`border-y border-grey px-3.5 py-3 text-sm text-charcoal tabular-nums ${
                              colIdx === 0 ? "rounded-l-md border-l font-medium" : ""
                            } ${
                              colIdx === tableColumns.length - 1
                                ? "rounded-r-md border-r"
                                : ""
                            }`}
                          >
                            {isRedactedCell ? (
                              <span className="inline-flex items-center gap-1.5 rounded-md border border-charcoal px-2 py-0.5 text-xs font-semibold text-charcoal">
                                <BrandIcon name="lock" size={14} />
                                <span>[REDACTED_PII]</span>
                              </span>
                            ) : (
                              formatCellValue(col, rawVal)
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

          {/* Right 4-Column Product Contract Sidebar */}
          <aside className="col-span-12 flex flex-col justify-between rounded-lg border border-grey bg-white p-6 lg:col-span-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-md bg-charcoal px-2.5 py-1 text-xs font-semibold uppercase tracking-wider text-white">
                  {formatStatusLabel(result.product.status)}
                </span>
                <span className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal">
                  {formatRiskTierLabel(result.product.riskTier)}
                </span>
              </div>

              <h3 className="mt-4 text-base font-semibold text-charcoal">
                Product Contract
              </h3>
              <p className="mt-1 text-xs text-charcoal">
                {result.product.slug}
              </p>
              <div className="accent-line-coral mt-3" />

              <div className="mt-5 grid grid-cols-2 gap-3">
                <div className="rounded-md border border-grey p-3">
                  <p className="text-xs text-charcoal">Trust Score</p>
                  <p className="mt-1 text-lg font-semibold text-charcoal tabular-nums">
                    {result.product.trustScore} / 100
                  </p>
                </div>
                <div className="rounded-md border border-grey p-3">
                  <p className="text-xs text-charcoal">Metered Cost</p>
                  <p className="mt-1 text-lg font-semibold text-charcoal tabular-nums">
                    ${result.product.costPer1kQueriesUsd.toFixed(2)} / 1k
                  </p>
                </div>
                <div className="rounded-md border border-grey p-3">
                  <p className="text-xs text-charcoal">Reuse Count</p>
                  <p className="mt-1 text-base font-semibold text-charcoal tabular-nums">
                    {result.product.reuseCount}
                  </p>
                </div>
                <div className="rounded-md border border-grey p-3">
                  <p className="text-xs text-charcoal">Subscribers</p>
                  <p className="mt-1 text-base font-semibold text-charcoal tabular-nums">
                    {result.product.monthlySubscribers}
                  </p>
                </div>
              </div>

              <div className="mt-5 space-y-3 text-sm text-charcoal">
                <div className="flex items-center justify-between gap-2">
                  <span>Named Owner</span>
                  <span className="font-semibold">{result.product.ownerName}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>Freshness SLA</span>
                  <span className="inline-flex items-center gap-1.5 font-semibold tabular-nums">
                    <BrandIcon name="schedule" size={16} />
                    <span>{result.product.freshnessSla}</span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>Availability SLA</span>
                  <span className="font-semibold tabular-nums">
                    {result.product.availabilitySla}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-2">
                  <span>Source Clouds</span>
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {result.product.sourceClouds.map((cloud) => (
                      <span
                        key={cloud}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-charcoal"
                      >
                        <BrandIcon name="public" size={14} />
                        <span>{cloud}</span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-6 flex flex-col gap-2.5">
              <button
                type="button"
                disabled={subscribeLoading}
                onClick={() => void handleSubscribe(result.product!.slug)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-coral px-4 py-2.5 text-sm font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                <BrandIcon
                  name={
                    subscribedSlug === result.product.slug
                      ? "check_circle"
                      : "playlist_add"
                  }
                  size={16}
                />
                <span>
                  {subscribedSlug === result.product.slug
                    ? "Subscribed to Product"
                    : subscribeLoading
                      ? "Subscribing..."
                      : "Subscribe"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopyEndpoint(result.product!.slug)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-grey bg-white px-4 py-2 text-xs font-semibold text-charcoal hover:border-charcoal"
              >
                <BrandIcon name="content_copy" size={14} />
                <span>
                  {copiedEndpoint
                    ? "API / MCP Endpoint Copied"
                    : "Copy API / MCP Endpoint"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const derivativePrompt = `Build derivative metric extending ${result.product!.name} for segment margin analysis`;
                  setPromptInput(derivativePrompt);
                  void runAsk({
                    prompt: derivativePrompt,
                    forceBuild: true,
                    justification: `Derivative extension of ${result.product!.slug}`,
                  });
                }}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-grey bg-white px-4 py-2 text-xs font-semibold text-charcoal hover:border-charcoal"
              >
                <BrandIcon name="account_tree" size={14} />
                <span>Compose Derivative Metric</span>
              </button>

              <Link
                href={`/marketplace/${result.product.slug}?tab=contract`}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-charcoal bg-white px-4 py-2 text-xs font-semibold text-charcoal hover:bg-charcoal hover:text-white"
              >
                <BrandIcon name="description" size={14} />
                <span>Inspect Full Contract</span>
              </Link>
            </div>
          </aside>
        </>
      ) : null}

      {/* PATH B (Variant 1): Duplicate Guardrail Warning */}
      {result?.resolutionPath === "DUPLICATE_FLAGGED" &&
      result.duplicateWarning ? (
        <section className="col-span-12 rounded-lg border border-charcoal bg-white p-6">
          <div className="grid grid-cols-12 items-start gap-6">
            <div className="col-span-12 lg:col-span-8">
              <div className="flex items-center gap-2.5 text-charcoal">
                <BrandIcon name="warning" size={20} />
                <h2 className="text-xl font-semibold text-charcoal">
                  Duplicate Guardrail Alert
                </h2>
              </div>
              <div className="accent-line-coral mt-3" />

              <p className="mt-4 text-sm leading-relaxed text-charcoal">
                {result.duplicateWarning.message}
              </p>

              <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="rounded-md border border-grey p-4">
                  <p className="text-xs uppercase tracking-wider text-charcoal">
                    Semantic Overlap
                  </p>
                  <p className="mt-1 text-2xl font-semibold text-charcoal tabular-nums">
                    {result.duplicateWarning.overlapPct}%
                  </p>
                </div>
                <div className="rounded-md border border-grey p-4">
                  <p className="text-xs uppercase tracking-wider text-charcoal">
                    Existing Product
                  </p>
                  <p className="mt-1 text-sm font-semibold text-charcoal">
                    {result.duplicateWarning.product.name}
                  </p>
                  <p className="mt-0.5 text-xs text-charcoal">
                    {result.duplicateWarning.product.slug}
                  </p>
                </div>
                <div className="rounded-md border border-grey p-4">
                  <p className="text-xs uppercase tracking-wider text-charcoal">
                    Trust & Reuse
                  </p>
                  <p className="mt-1 text-sm font-semibold text-charcoal tabular-nums">
                    {result.duplicateWarning.product.trustScore} / 100 ·{" "}
                    {result.duplicateWarning.product.reuseCount} reuses
                  </p>
                </div>
              </div>
            </div>

            <div className="col-span-12 flex flex-col gap-3 lg:col-span-4">
              <button
                type="button"
                onClick={() =>
                  void runAsk({
                    prompt: promptInput,
                    useProductSlug: result.duplicateWarning!.product.slug,
                  })
                }
                className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-coral px-4 py-3 text-sm font-semibold text-charcoal transition-opacity hover:opacity-90"
              >
                <BrandIcon name="verified_user" size={16} />
                <span>Use Existing Certified Product</span>
              </button>

              <Link
                href={`/marketplace/${result.duplicateWarning.product.slug}`}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-grey bg-white px-4 py-2.5 text-xs font-semibold text-charcoal hover:border-charcoal"
              >
                <BrandIcon name="inventory_2" size={14} />
                <span>Inspect Existing Product</span>
              </Link>

              <button
                type="button"
                onClick={() => setShowJustificationForm((prev) => !prev)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-charcoal bg-white px-4 py-2.5 text-xs font-semibold text-charcoal"
              >
                <span>Justify & Build New Anyway</span>
              </button>

              {showJustificationForm ? (
                <div className="rounded-md border border-grey p-3">
                  <label className="block text-xs font-semibold text-charcoal">
                    Business Justification Required
                  </label>
                  <input
                    type="text"
                    value={justificationInput}
                    onChange={(e) => setJustificationInput(e.target.value)}
                    placeholder="Explain why existing product cannot serve..."
                    className="mt-2 w-full rounded-md border border-grey px-3 py-2 text-xs text-charcoal focus:border-charcoal focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={justificationInput.trim().length < 5}
                    onClick={() =>
                      void runAsk({
                        prompt: promptInput,
                        forceBuild: true,
                        justification: justificationInput.trim(),
                      })
                    }
                    className="mt-2 w-full rounded-md bg-charcoal px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Proceed to Build Blueprint
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      {/* PATH B (Variant 2): Agent Build Blueprint Card */}
      {result?.resolutionPath === "BUILD_NEW" && result.blueprint ? (
        <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
          <div className="grid grid-cols-12 gap-6">
            {/* Left 7 Cols: Execution Plan & Risk Classification */}
            <div className="col-span-12 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                    Agent Build Blueprint
                  </p>
                  <h2 className="mt-1 text-xl font-semibold text-charcoal">
                    {result.blueprint.proposedName}
                  </h2>
                </div>
                <span className="rounded-md border border-charcoal px-3 py-1 text-xs font-semibold text-charcoal">
                  {formatRiskTierLabel(result.blueprint.riskTier)}
                </span>
              </div>
              <div className="accent-line-coral mt-3" />

              {result.blueprint.requiresDualSignOff ? (
                <div className="mt-4 rounded-md border border-charcoal bg-white p-4">
                  <div className="flex items-start gap-2.5">
                    <BrandIcon name="shield" size={18} />
                    <div>
                      <p className="text-sm font-semibold text-charcoal">
                        Tier-3 Dual Sign-Off Locked
                      </p>
                      <p className="mt-1 text-xs text-charcoal">
                        This request touches regulated PII or compliance rules.
                        Single-engineer publishing is disabled until both a Data
                        Engineer and a Data Owner approve it.
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="mt-5 rounded-md border border-grey p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-charcoal">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <BrandIcon name="public" size={16} />
                    <span>
                      {result.blueprint.targetCloud.displayName} (
                      {result.blueprint.targetCloud.region})
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-medium tabular-nums">
                    <BrandIcon name="schedule" size={16} />
                    <span>
                      {result.blueprint.targetCloud.avgLatencyMs}ms avg latency
                    </span>
                  </span>
                </div>
                <p className="mt-2.5 text-sm leading-relaxed text-charcoal">
                  {result.blueprint.adapterRationale}
                </p>
              </div>

              <div className="mt-5">
                <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                  Generated Governed SQL Blueprint
                </p>
                <pre className="mt-2 overflow-x-auto rounded-md bg-charcoal p-4 text-xs leading-relaxed text-white">
                  <code>{result.blueprint.generatedSql}</code>
                </pre>
              </div>

              <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {result.blueprint.checks.map((check) => (
                  <div
                    key={check.name}
                    className="rounded-md border border-grey p-3 text-xs text-charcoal"
                  >
                    <div className="flex items-center justify-between gap-2 font-semibold">
                      <span>{check.name}</span>
                      <span>{check.status}</span>
                    </div>
                    <p className="mt-1">{check.detail}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Right 5 Cols: Auto-Generated Contract Preview + Dispatch Action */}
            <div className="col-span-12 flex flex-col justify-between rounded-md border border-grey p-5 lg:col-span-5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-charcoal">
                    Auto-Generated Product Contract
                  </h3>
                  <div className="flex rounded-md border border-grey p-0.5">
                    <button
                      type="button"
                      onClick={() => setContractViewMode("summary")}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                        contractViewMode === "summary"
                          ? "bg-charcoal text-white"
                          : "text-charcoal"
                      }`}
                    >
                      SLA Summary
                    </button>
                    <button
                      type="button"
                      onClick={() => setContractViewMode("yaml")}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                        contractViewMode === "yaml"
                          ? "bg-charcoal text-white"
                          : "text-charcoal"
                      }`}
                    >
                      YAML
                    </button>
                  </div>
                </div>
                <div className="accent-line-grey mt-3" />

                {contractViewMode === "summary" ? (
                  <div className="mt-4 space-y-2.5 text-sm text-charcoal">
                    <div className="flex justify-between gap-2 rounded-md border border-grey px-3 py-2">
                      <span>Proposed Slug</span>
                      <span className="font-semibold">
                        {result.blueprint.proposedSlug}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 rounded-md border border-grey px-3 py-2">
                      <span>Domain</span>
                      <span className="font-semibold">
                        {result.blueprint.domain}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 rounded-md border border-grey px-3 py-2">
                      <span>Estimated Cost</span>
                      <span className="font-semibold tabular-nums">
                        ${result.blueprint.estimatedCostPer1kUsd.toFixed(2)} / 1k
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 rounded-md border border-grey px-3 py-2">
                      <span>Approval Gate</span>
                      <span className="font-semibold">
                        {result.blueprint.requiresDualSignOff
                          ? "Engineer + Data Owner"
                          : result.blueprint.riskTier === "TIER_1_LOW"
                            ? "Auto + Post-Audit"
                            : "Data Engineer"}
                      </span>
                    </div>
                  </div>
                ) : (
                  <pre className="mt-4 max-h-64 overflow-auto rounded-md bg-charcoal p-3.5 text-xs leading-relaxed text-white">
                    <code>{result.blueprint.draftContractYaml}</code>
                  </pre>
                )}

                {/* Visual Agent Build Steps */}
                <div className="mt-5">
                  <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                    Agent Execution Pipeline
                  </p>
                  <div className="mt-2.5 space-y-2">
                    {result.blueprint.steps.map((stepObj, idx) => {
                      const completed =
                        dispatchedRequest !== null ||
                        activeBuildStepIndex >= idx;
                      const running =
                        dispatching && activeBuildStepIndex === idx;
                      return (
                        <div
                          key={stepObj.step}
                          className="flex items-center justify-between rounded-md border border-grey px-3 py-2 text-xs text-charcoal"
                        >
                          <div className="flex items-center gap-2">
                            <BrandIcon
                              name={
                                completed
                                  ? "check_circle"
                                  : running
                                    ? "play_arrow"
                                    : "terminal"
                              }
                              size={16}
                            />
                            <span className={completed ? "font-semibold" : ""}>
                              {stepObj.step}
                            </span>
                          </div>
                          <span className="tabular-nums">
                            {dispatchedRequest
                              ? "Done"
                              : running
                                ? "Running"
                                : completed
                                  ? "Verified"
                                  : "Ready"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="mt-6">
                {dispatchedRequest ? (
                  <div className="rounded-md border border-charcoal p-4">
                    <p className="text-sm font-semibold text-charcoal">
                      Dispatched to Supervision Queue
                    </p>
                    <p className="mt-1 text-xs text-charcoal tabular-nums">
                      Request {dispatchedRequest.id} saved as{" "}
                      {formatStatusLabel(dispatchedRequest.status)} (
                      {formatRiskTierLabel(dispatchedRequest.riskTier)}).
                    </p>
                    <Link
                      href="/supervision"
                      className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md bg-coral px-4 py-2.5 text-xs font-semibold text-charcoal"
                    >
                      <span>Open Agent Supervision Queue</span>
                      <BrandIcon name="arrow_forward" size={14} />
                    </Link>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={dispatching}
                    onClick={() => void handleDispatchAgent()}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-coral px-4 py-3 text-sm font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-60"
                  >
                    <BrandIcon name="engineering" size={18} />
                    <span>
                      {dispatching
                        ? "Executing Build Steps..."
                        : "Dispatch Engineering Agent"}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
