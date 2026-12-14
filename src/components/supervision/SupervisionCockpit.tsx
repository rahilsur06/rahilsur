"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BrandIcon } from "@/components/brand/BrandIcon";
import { SUPERVISION_CHANGED_EVENT } from "@/components/shell/AppShell";
import { usePersona } from "@/components/shell/PersonaContext";
import {
  formatRiskTierLabel,
  formatStatusLabel,
  formatUtcDate,
} from "@/lib/formatters";

type TrustCheck = {
  name: string;
  status: string;
  detail: string;
};

type AgentStep = {
  step: string;
  state: string;
};

type ApprovalRecord = {
  approvedBy?: string;
  role?: string;
  signedAt?: string;
  mode?: string;
};

type BuildRequestDto = {
  id: string;
  naturalLanguagePrompt: string;
  intentSummary: string;
  proposedProductSlug: string | null;
  proposedProductName: string | null;
  proposedDomain: string | null;
  resolutionPath: string;
  riskTier: string;
  status: string;
  estimatedCostPer1kUsd: number;
  revisionFeedback: string | null;
  createdAt: string;
  requester: {
    id: string;
    name: string;
    email: string;
    role: string;
    department: string;
  };
  targetCloud: {
    id: string;
    provider: string;
    displayName: string;
    region: string;
    nativeAgentName: string;
    avgLatencyMs: number;
  };
  agentPlanSteps: {
    adapterRationale?: string;
    generatedSql?: string;
    checks?: TrustCheck[];
    steps?: AgentStep[];
    sensitiveColumns?: string[];
    lastRevisionFeedback?: string;
  } | null;
  engineerApproval: ApprovalRecord | null;
  dataOwnerApproval: ApprovalRecord | null;
};

type QueueFilter =
  | "needs_signoff"
  | "tier_3"
  | "tier_1_post_audit"
  | "completed"
  | "all";

type ReviewTab = "plan" | "checks" | "contract";

const QUEUE_FILTERS: Array<{ id: QueueFilter; label: string }> = [
  { id: "needs_signoff", label: "Needs My Sign-Off" },
  { id: "tier_3", label: "Tier 3 Dual Sign-Off" },
  { id: "tier_1_post_audit", label: "Tier 1 Post-Audit" },
  { id: "completed", label: "Completed" },
  { id: "all", label: "All Requests" },
];

export function SupervisionCockpit() {
  const { activePersona, authStatus } = usePersona();
  const [filter, setFilter] = useState<QueueFilter>("needs_signoff");
  const [requests, setRequests] = useState<BuildRequestDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ReviewTab>("plan");

  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState<{
    kind: "info" | "error" | "rbac";
    text: string;
    publishedSlug?: string;
  } | null>(null);

  const [showRevisionInput, setShowRevisionInput] = useState(false);
  const [revisionNote, setRevisionNote] = useState(
    "Add explicit partition pruning filter and verify 0.00% null primary keys."
  );

  // Editable contract draft overrides keyed by buildRequest id (zero useEffect setState)
  const [contractEditsById, setContractEditsById] = useState<
    Record<
      string,
      {
        owner?: string;
        freshness?: string;
        availability?: string;
        cost?: string;
      }
    >
  >({});

  const loadQueue = useCallback(
    async (activeFilter: QueueFilter, preserveSelectedId?: string | null) => {
      try {
        const res = await fetch(`/api/build-requests?filter=${activeFilter}`, {
          cache: "no-store",
        });
        const json = await res.json();
        if (!res.ok) return;
        const list = (json.buildRequests ?? []) as BuildRequestDto[];
        setRequests(list);

        const nextSelected =
          (preserveSelectedId &&
            list.find((item) => item.id === preserveSelectedId)) ??
          list[0] ??
          null;
        setSelectedId(nextSelected ? nextSelected.id : null);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadQueue(filter);
  }, [filter, loadQueue]);

  const selected = useMemo(
    () => requests.find((r) => r.id === selectedId) ?? requests[0] ?? null,
    [requests, selectedId]
  );

  const selectedDraft = selected ? contractEditsById[selected.id] : undefined;
  const contractOwner =
    selectedDraft?.owner ??
    (selected
      ? selected.riskTier === "TIER_3_REGULATORY_PII"
        ? "Elena Rostova"
        : selected.requester.name
      : "");
  const contractFreshness =
    selectedDraft?.freshness ??
    (selected?.riskTier === "TIER_3_REGULATORY_PII" ? "30m" : "15m");
  const contractAvailability = selectedDraft?.availability ?? "99.95%";
  const contractCost =
    selectedDraft?.cost ??
    (selected ? selected.estimatedCostPer1kUsd.toFixed(2) : "0.05");

  function updateSelectedContractField(
    field: "owner" | "freshness" | "availability" | "cost",
    value: string
  ) {
    if (!selected) return;
    setContractEditsById((prev) => ({
      ...prev,
      [selected.id]: {
        ...prev[selected.id],
        [field]: value,
      },
    }));
  }

  const liveYamlPreview = useMemo(() => {
    if (!selected) return "";
    const slug = selected.proposedProductSlug ?? "prd_custom_governed_v1";
    const name = selected.proposedProductName ?? selected.intentSummary;
    const domain = selected.proposedDomain ?? "Customer";
    const sensitiveCols = selected.agentPlanSteps?.sensitiveColumns ?? [];
    return `apiVersion: infocloud.io/v1alpha1
kind: DataProductContract
metadata:
  slug: ${slug}
  name: "${name}"
  domain: "${domain}"
  riskTier: ${selected.riskTier}
ownership:
  ownerName: "${contractOwner || selected.requester.name}"
  stewardEmail: "${selected.requester.email}"
execution:
  targetCloud: ${selected.targetCloud.provider}
  zeroDataMovement: true
serviceLevels:
  freshnessSla: "${contractFreshness}"
  availabilitySla: "${contractAvailability}"
  meteringCostPer1kQueriesUsd: ${contractCost}
governance:
  maskedSensitiveColumns:
${
  sensitiveCols.length > 0
    ? sensitiveCols.map((c) => `    - ${c}`).join("\n")
    : "    - none"
}`;
  }, [
    selected,
    contractOwner,
    contractFreshness,
    contractAvailability,
    contractCost,
  ]);

  const dbtModelSnippet = useMemo(() => {
    if (!selected) return "";
    const slug = selected.proposedProductSlug ?? "prd_custom_governed_v1";
    const sql = selected.agentPlanSteps?.generatedSql ?? "";
    return `-- models/governed/${slug}.sql
{{ config(
    materialized='table',
    tags=['${selected.riskTier}', '${selected.proposedDomain ?? "Enterprise"}'],
    meta={'owner': '${contractOwner || selected.requester.name}', 'zero_data_movement': true}
) }}

${sql}`;
  }, [selected, contractOwner]);

  async function submitReviewAction(params: {
    action: "APPROVE" | "REQUEST_REVISION" | "REJECT";
    signOffRole?: "DATA_ENGINEER" | "DATA_OWNER";
    feedback?: string;
  }) {
    if (!selected || actionBusy) return;
    setActionBusy(true);
    setFeedbackMessage(null);

    const parsedCost = Number.parseFloat(contractCost);

    try {
      const res = await fetch(`/api/build-requests/${selected.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: params.action,
          signOffRole: params.signOffRole,
          actorId: activePersona.id,
          feedback: params.feedback,
          freshnessSla: contractFreshness,
          availabilitySla: contractAvailability,
          estimatedCostPer1kUsd:
            !Number.isNaN(parsedCost) && parsedCost > 0
              ? parsedCost
              : selected.estimatedCostPer1kUsd,
          ownerName: contractOwner || selected.requester.name,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        published?: boolean;
        message?: string;
        product?: { name?: string; slug?: string };
      };

      if (res.status === 401 || res.status === 403) {
        setFeedbackMessage({
          kind: "rbac",
          text: json.error
            ? `RBAC Enforcement (HTTP ${res.status}): ${json.error}`
            : `RBAC Enforcement (HTTP ${res.status}): Active session (${activePersona.memberName} · ${activePersona.label}) is not authorized for this sign-off role.`,
        });
        return;
      }

      if (!res.ok) {
        setFeedbackMessage({
          kind: "error",
          text: json.error ?? "Review action was blocked by governance rules.",
        });
        return;
      }

      window.dispatchEvent(new Event(SUPERVISION_CHANGED_EVENT));

      if (params.action === "APPROVE") {
        if (json.published) {
          setFeedbackMessage({
            kind: "info",
            text: `Certified and published "${json.product?.name ?? selected.proposedProductName}" (${json.product?.slug}) to the Information Marketplace and logged in the Audit Ledger.`,
            publishedSlug: json.product?.slug,
          });
          await loadQueue(filter);
        } else {
          setFeedbackMessage({
            kind: "info",
            text:
              json.message ??
              "First sign-off recorded. Waiting for second signature before publishing.",
          });
          await loadQueue(filter, selected.id);
        }
      } else if (params.action === "REQUEST_REVISION") {
        setFeedbackMessage({
          kind: "info",
          text: "Revision feedback sent to engineering agent and recorded in the Audit Ledger.",
        });
        setShowRevisionInput(false);
        await loadQueue(filter, selected.id);
      } else {
        setFeedbackMessage({
          kind: "info",
          text: "Build request rejected and logged in the Audit Ledger.",
        });
        await loadQueue(filter);
      }
    } catch {
      setFeedbackMessage({
        kind: "error",
        text: "Network error communicating with supervision API.",
      });
    } finally {
      setActionBusy(false);
    }
  }

  const isTier3 = selected?.riskTier === "TIER_3_REGULATORY_PII";
  const hasEngineerSignOff = Boolean(
    selected?.engineerApproval &&
      (selected.engineerApproval.approvedBy ||
        selected.engineerApproval.mode === "AUTO_APPROVED_TIER_1")
  );
  const hasExplicitEngineerSignOff = Boolean(
    selected?.engineerApproval?.approvedBy
  );
  const hasOwnerSignOff = Boolean(selected?.dataOwnerApproval?.approvedBy);
  const isCompleted =
    selected?.status === "APPROVED_PUBLISHED" ||
    selected?.status === "REJECTED";

  const isDataEngineerSession = activePersona.role === "DATA_ENGINEER";
  const isDataOwnerSession = Boolean(activePersona.isDataOwner);

  // Determine footer sign-off behavior based on verified session identity
  const footerSignOffRole: "DATA_ENGINEER" | "DATA_OWNER" =
    isTier3 && isDataOwnerSession && !isDataEngineerSession
      ? "DATA_OWNER"
      : "DATA_ENGINEER";

  const canApproveFromFooter = isTier3
    ? (isDataEngineerSession && !hasExplicitEngineerSignOff) ||
      (isDataOwnerSession && !hasOwnerSignOff)
    : isDataEngineerSession;

  const footerApproveLabel = (() => {
    if (actionBusy) return "Processing...";
    if (!isTier3) {
      return isDataEngineerSession
        ? "Approve & Publish to Marketplace"
        : "Data Engineer Session Required";
    }
    if (isDataEngineerSession) {
      if (hasExplicitEngineerSignOff) {
        return hasOwnerSignOff
          ? "Dual Sign-Off Complete"
          : "Awaiting Data Owner Sign-Off";
      }
      return hasOwnerSignOff
        ? "Approve & Publish to Marketplace"
        : "Record Data Engineer Sign-Off";
    }
    if (isDataOwnerSession) {
      if (hasOwnerSignOff) {
        return hasExplicitEngineerSignOff
          ? "Dual Sign-Off Complete"
          : "Awaiting Data Engineer Sign-Off";
      }
      return hasExplicitEngineerSignOff
        ? "Approve & Publish to Marketplace"
        : "Record Data Owner Sign-Off";
    }
    return "Engineer or Data Owner Required";
  })();

  return (
    <>
      {/* Header & Queue Filters */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
              Data Engineer Cockpit
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-charcoal">
              Agent Supervision & Risk Approval Queue
            </h1>
            <div className="accent-line-coral mt-3" />
            <p className="mt-3 text-sm leading-relaxed text-charcoal">
              Review agent-generated SQL and dbt pipelines, inspect automated
              Trust Engine verification checks, edit contract SLAs, and enforce
              dual sign-off before certifying products into the Marketplace.
            </p>
          </div>

          <div className="rounded-md border border-grey px-4 py-3 text-right">
            <p className="text-xs uppercase tracking-wider text-charcoal">
              Queue Items Shown
            </p>
            <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
              {requests.length}
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          {QUEUE_FILTERS.map((item) => {
            const isActive = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setLoading(true);
                  setFeedbackMessage(null);
                  setFilter(item.id);
                }}
                className={`rounded-md border px-3.5 py-2 text-xs font-semibold transition-colors ${
                  isActive
                    ? "border-charcoal bg-coral text-charcoal"
                    : "border-grey bg-white text-charcoal hover:border-charcoal"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </section>

      {feedbackMessage ? (
        <section
          role={feedbackMessage.kind === "info" ? "status" : "alert"}
          className="col-span-12 rounded-lg border border-charcoal bg-white p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <BrandIcon
                name={
                  feedbackMessage.kind === "rbac"
                    ? "lock"
                    : feedbackMessage.kind === "error"
                      ? "warning"
                      : "check_circle"
                }
                size={18}
              />
              <p className="text-sm font-medium text-charcoal">
                {feedbackMessage.text}
              </p>
            </div>
            {feedbackMessage.publishedSlug ? (
              <Link
                href={`/marketplace/${feedbackMessage.publishedSlug}`}
                className="inline-flex items-center gap-1.5 rounded-md bg-coral px-3.5 py-2 text-xs font-semibold text-charcoal"
              >
                <span>View in Information Marketplace</span>
                <BrandIcon name="arrow_forward" size={14} />
              </Link>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* 12-Column Master-Detail Cockpit */}
      <section className="col-span-12 lg:col-span-4">
        <div className="space-y-3">
          {loading ? (
            <div className="rounded-lg border border-grey bg-white p-6 text-sm text-charcoal">
              Loading supervision queue...
            </div>
          ) : requests.length === 0 ? (
            <div className="rounded-lg border border-grey bg-white p-6 text-sm text-charcoal">
              No build requests match this queue filter.
            </div>
          ) : (
            requests.map((item) => {
              const isSelected = selected?.id === item.id;
              const checks = item.agentPlanSteps?.checks ?? [];
              const passedChecks = checks.filter(
                (c) => c.status === "PASSED"
              ).length;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(item.id);
                    setShowRevisionInput(false);
                    setFeedbackMessage(null);
                  }}
                  className={`flex w-full items-start gap-3 rounded-lg border bg-white p-4 text-left transition-colors ${
                    isSelected
                      ? "border-charcoal"
                      : "border-grey hover:border-charcoal"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`mt-1 h-12 w-1 shrink-0 rounded-md ${
                      isSelected ? "bg-coral" : "bg-transparent"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded-md bg-charcoal px-2 py-0.5 text-[11px] font-semibold text-white">
                        {formatRiskTierLabel(item.riskTier)}
                      </span>
                      <span className="rounded-md border border-grey px-2 py-0.5 text-[11px] font-medium text-charcoal">
                        {formatStatusLabel(item.status)}
                      </span>
                    </div>

                    <p className="mt-2.5 text-sm font-semibold text-charcoal">
                      {item.proposedProductName ?? item.naturalLanguagePrompt}
                    </p>
                    <p className="mt-1 text-xs text-charcoal">
                      {item.requester.name} · {item.requester.department}
                    </p>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-charcoal">
                      <span className="inline-flex items-center gap-1">
                        <BrandIcon name="public" size={14} />
                        <span>{item.targetCloud.displayName}</span>
                      </span>
                      <span className="font-semibold tabular-nums">
                        {passedChecks}/{checks.length || 6} Checks Passed
                      </span>
                    </div>

                    <div className="mt-1.5 flex items-center gap-1 text-[11px] text-charcoal tabular-nums">
                      <BrandIcon name="schedule" size={14} />
                      <span>Submitted {formatUtcDate(item.createdAt)}</span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Right 8-Column Review Workspace */}
      <section className="col-span-12 lg:col-span-8">
        {selected ? (
          <div className="flex flex-col justify-between rounded-lg border border-grey bg-white p-6">
            <div>
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-charcoal px-2.5 py-1 text-xs font-semibold text-white">
                      {formatRiskTierLabel(selected.riskTier)}
                    </span>
                    <span className="rounded-md border border-grey px-2.5 py-1 text-xs font-semibold text-charcoal">
                      {formatStatusLabel(selected.status)}
                    </span>
                    <span className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal">
                      {selected.proposedDomain ?? "Enterprise"}
                    </span>
                  </div>

                  <h2 className="mt-3 text-xl font-semibold text-charcoal">
                    {selected.proposedProductName ??
                      selected.naturalLanguagePrompt}
                  </h2>
                  <p className="mt-1 text-xs text-charcoal">
                    {selected.proposedProductSlug ?? selected.id}
                  </p>
                  <div className="accent-line-coral mt-3" />
                  <p className="mt-3 text-sm leading-relaxed text-charcoal">
                    {selected.intentSummary}
                  </p>
                </div>

                <div className="rounded-md border border-grey px-3.5 py-2.5 text-right">
                  <p className="text-[11px] uppercase text-charcoal">
                    Estimated Cost
                  </p>
                  <p className="mt-0.5 text-lg font-semibold text-charcoal tabular-nums">
                    ${selected.estimatedCostPer1kUsd.toFixed(2)} / 1k
                  </p>
                </div>
              </div>

              {/* Dual Sign-Off Tracker for Tier 3 vs Standard Tracker */}
              {isTier3 ? (
                <div className="mt-5 rounded-md border border-charcoal p-4">
                  <div className="flex items-center gap-2 text-charcoal">
                    <BrandIcon name="shield" size={18} />
                    <p className="text-sm font-semibold">
                      Tier-3 Dual Sign-Off Required Before Publishing
                    </p>
                  </div>
                  <p className="mt-1 text-xs text-charcoal">
                    Separation of duties enforced: distinct verified sessions
                    from Data Engineer (David Chen) and Data Owner (Elena
                    Rostova) must sign off before this regulated product can
                    certify into the Information Marketplace.
                  </p>

                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {/* Slot 1: Data Engineer */}
                    <div className="rounded-md border border-grey p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                          1. Data Engineer Slot
                        </span>
                        <BrandIcon
                          name={
                            hasExplicitEngineerSignOff
                              ? "check_circle"
                              : isDataEngineerSession
                                ? "verified_user"
                                : "lock"
                          }
                          size={16}
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-charcoal">
                        Verified Signatory: David Chen (DATA_ENGINEER)
                      </p>
                      {hasExplicitEngineerSignOff ? (
                        <p className="mt-2 text-xs font-semibold text-charcoal tabular-nums">
                          Signed by {selected.engineerApproval?.approvedBy} (
                          {selected.engineerApproval?.signedAt
                            ? formatUtcDate(selected.engineerApproval.signedAt)
                            : "Verified"}
                          )
                        </p>
                      ) : (
                        <>
                          <p className="mt-2 text-xs text-charcoal">
                            Pending Data Engineer review
                          </p>
                          {!isCompleted ? (
                            <div className="mt-2.5 space-y-1.5">
                              <button
                                type="button"
                                disabled={actionBusy || !isDataEngineerSession}
                                onClick={() =>
                                  void submitReviewAction({
                                    action: "APPROVE",
                                    signOffRole: "DATA_ENGINEER",
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-md border border-charcoal bg-white px-3 py-1.5 text-xs font-semibold text-charcoal hover:bg-charcoal hover:text-white disabled:opacity-50"
                              >
                                <BrandIcon name="engineering" size={14} />
                                <span>Sign Off as Data Engineer</span>
                              </button>
                              {!isDataEngineerSession ? (
                                <p className="text-[11px] text-charcoal">
                                  Locked: switch active persona to Data Engineer
                                  (David Chen) to sign.
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>

                    {/* Slot 2: Data Owner */}
                    <div className="rounded-md border border-grey p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                          2. Data Owner Slot
                        </span>
                        <BrandIcon
                          name={
                            hasOwnerSignOff
                              ? "check_circle"
                              : isDataOwnerSession
                                ? "verified_user"
                                : "lock"
                          }
                          size={16}
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-charcoal">
                        Verified Signatory: Elena Rostova (Data Owner)
                      </p>
                      {hasOwnerSignOff ? (
                        <p className="mt-2 text-xs font-semibold text-charcoal tabular-nums">
                          Signed by {selected.dataOwnerApproval?.approvedBy} (
                          {selected.dataOwnerApproval?.signedAt
                            ? formatUtcDate(selected.dataOwnerApproval.signedAt)
                            : "Verified"}
                          )
                        </p>
                      ) : (
                        <>
                          <p className="mt-2 text-xs text-charcoal">
                            Pending Data Owner approval
                          </p>
                          {!isCompleted ? (
                            <div className="mt-2.5 space-y-1.5">
                              <button
                                type="button"
                                disabled={actionBusy || !isDataOwnerSession}
                                onClick={() =>
                                  void submitReviewAction({
                                    action: "APPROVE",
                                    signOffRole: "DATA_OWNER",
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-md border border-charcoal bg-white px-3 py-1.5 text-xs font-semibold text-charcoal hover:bg-charcoal hover:text-white disabled:opacity-50"
                              >
                                <BrandIcon name="verified_user" size={14} />
                                <span>Sign Off as Data Owner</span>
                              </button>
                              {!isDataOwnerSession ? (
                                <p className="text-[11px] text-charcoal">
                                  Locked: switch active persona to Data Owner
                                  (Elena Rostova) to sign.
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-5 rounded-md border border-grey p-3.5 text-xs text-charcoal">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      Approval Gate:{" "}
                      {selected.riskTier === "TIER_1_LOW"
                        ? "Tier-1 Auto-Approved (Awaiting Post-Audit Confirmation)"
                        : "Tier-2 Data Engineer Sign-Off (David Chen)"}
                    </span>
                    <span className="tabular-nums">
                      {hasEngineerSignOff
                        ? "Pre-check logged"
                        : "Engineer sign-off pending"}
                    </span>
                  </div>
                  {!isDataEngineerSession && !isCompleted ? (
                    <p className="mt-1.5 text-[11px] text-charcoal">
                      Read-only mode for {activePersona.memberName} (
                      {activePersona.label}). Switch to Data Engineer (David
                      Chen) in the top bar to approve, revise, or reject.
                    </p>
                  ) : null}
                </div>
              )}

              {/* 3 Review Workspace Tabs */}
              <div className="mt-5 flex flex-wrap gap-2">
                {(
                  [
                    {
                      id: "plan",
                      label: "Execution Plan & SQL/dbt",
                      icon: "code",
                    },
                    {
                      id: "checks",
                      label: "Automated Trust Checks",
                      icon: "fact_check",
                    },
                    {
                      id: "contract",
                      label: "Editable Data Contract",
                      icon: "description",
                    },
                  ] as Array<{ id: ReviewTab; label: string; icon: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-2 rounded-md border px-3.5 py-2 text-xs font-semibold transition-colors ${
                      activeTab === tab.id
                        ? "border-charcoal bg-charcoal text-white"
                        : "border-grey bg-white text-charcoal hover:border-charcoal"
                    }`}
                  >
                    <BrandIcon name={tab.icon} size={16} />
                    <span>{tab.label}</span>
                  </button>
                ))}
              </div>

              {/* Tab 1: Execution Plan & Generated SQL/dbt */}
              {activeTab === "plan" ? (
                <div className="mt-5 space-y-4">
                  <div className="rounded-md border border-grey p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-charcoal">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <BrandIcon name="public" size={14} />
                        <span>
                          {selected.targetCloud.displayName} (
                          {selected.targetCloud.region})
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <BrandIcon name="schedule" size={14} />
                        <span>{selected.targetCloud.avgLatencyMs}ms latency</span>
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-charcoal">
                      {selected.agentPlanSteps?.adapterRationale ??
                        `Executed via ${selected.targetCloud.nativeAgentName} with zero data movement.`}
                    </p>
                  </div>

                  {selected.revisionFeedback ? (
                    <div className="rounded-md border border-charcoal p-3.5 text-xs text-charcoal">
                      <p className="font-semibold">
                        Latest Engineer Revision Instruction
                      </p>
                      <p className="mt-1">{selected.revisionFeedback}</p>
                    </div>
                  ) : null}

                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                      Generated SQL / dbt Model Diff
                    </p>
                    <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-charcoal p-4 text-xs leading-relaxed text-white">
                      <code>{dbtModelSnippet}</code>
                    </pre>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {(selected.agentPlanSteps?.steps ?? []).map((st, idx) => (
                      <div
                        key={`${st.step}-${idx}`}
                        className="flex items-center justify-between rounded-md border border-grey px-3 py-2 text-xs text-charcoal"
                      >
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <BrandIcon name="check_circle" size={14} />
                          <span>{st.step}</span>
                        </span>
                        <span className="tabular-nums">{st.state}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Tab 2: Automated Trust Engine Checks */}
              {activeTab === "checks" ? (
                <div className="mt-5 overflow-x-auto">
                  <table className="w-full border-separate border-spacing-y-1.5 text-left text-sm">
                    <thead>
                      <tr className="bg-charcoal text-xs font-semibold uppercase tracking-wider text-white">
                        <th className="rounded-l-md px-3.5 py-2.5">
                          Trust Engine Check
                        </th>
                        <th className="px-3.5 py-2.5">Status</th>
                        <th className="rounded-r-md px-3.5 py-2.5">
                          Verification Evidence
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {(selected.agentPlanSteps?.checks ?? []).map((chk) => (
                        <tr key={chk.name} className="bg-white">
                          <td className="rounded-l-md border-y border-l border-grey px-3.5 py-3 text-xs font-semibold text-charcoal">
                            {chk.name}
                          </td>
                          <td className="border-y border-grey px-3.5 py-3">
                            <span className="rounded-md bg-charcoal px-2 py-0.5 text-[11px] font-semibold text-white">
                              {chk.status}
                            </span>
                          </td>
                          <td className="rounded-r-md border-y border-r border-grey px-3.5 py-3 text-xs text-charcoal tabular-nums">
                            {chk.detail}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              {/* Tab 3: Editable Data Contract */}
              {activeTab === "contract" ? (
                <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-12">
                  <div className="space-y-3 md:col-span-5">
                    <div>
                      <label
                        htmlFor="contract-owner"
                        className="block text-xs font-semibold text-charcoal"
                      >
                        Named Owner
                      </label>
                      <input
                        id="contract-owner"
                        type="text"
                        value={contractOwner}
                        onChange={(e) =>
                          updateSelectedContractField("owner", e.target.value)
                        }
                        className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="contract-freshness"
                        className="block text-xs font-semibold text-charcoal"
                      >
                        Freshness SLA
                      </label>
                      <input
                        id="contract-freshness"
                        type="text"
                        value={contractFreshness}
                        onChange={(e) =>
                          updateSelectedContractField(
                            "freshness",
                            e.target.value
                          )
                        }
                        className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal tabular-nums focus:border-charcoal focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="contract-availability"
                        className="block text-xs font-semibold text-charcoal"
                      >
                        Availability SLA
                      </label>
                      <input
                        id="contract-availability"
                        type="text"
                        value={contractAvailability}
                        onChange={(e) =>
                          updateSelectedContractField(
                            "availability",
                            e.target.value
                          )
                        }
                        className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal tabular-nums focus:border-charcoal focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="contract-cost"
                        className="block text-xs font-semibold text-charcoal"
                      >
                        Cost per 1k Queries (USD)
                      </label>
                      <input
                        id="contract-cost"
                        type="text"
                        value={contractCost}
                        onChange={(e) =>
                          updateSelectedContractField("cost", e.target.value)
                        }
                        className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal tabular-nums focus:border-charcoal focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="md:col-span-7">
                    <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                      Live Contract Specification (YAML)
                    </p>
                    <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-charcoal p-4 text-xs leading-relaxed text-white">
                      <code>{liveYamlPreview}</code>
                    </pre>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Sticky Action Footer */}
            <div className="mt-6 rounded-md border border-grey p-4">
              {showRevisionInput && !isCompleted ? (
                <div className="mb-4 rounded-md border border-charcoal p-3.5">
                  <label
                    htmlFor="revision-feedback"
                    className="block text-xs font-semibold text-charcoal"
                  >
                    Revision Feedback for Engineering Agent
                  </label>
                  <input
                    id="revision-feedback"
                    type="text"
                    value={revisionNote}
                    onChange={(e) => setRevisionNote(e.target.value)}
                    className="mt-2 w-full rounded-md border border-grey px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                  />
                  <div className="mt-2.5 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowRevisionInput(false)}
                      className="rounded-md border border-grey px-3 py-1.5 text-xs font-semibold text-charcoal"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy || !isDataEngineerSession}
                      onClick={() =>
                        void submitReviewAction({
                          action: "REQUEST_REVISION",
                          feedback: revisionNote,
                        })
                      }
                      className="rounded-md bg-charcoal px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      Submit Revision Request
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  {!isCompleted ? (
                    <>
                      <button
                        type="button"
                        disabled={actionBusy || !canApproveFromFooter}
                        onClick={() =>
                          void submitReviewAction({
                            action: "APPROVE",
                            signOffRole: footerSignOffRole,
                          })
                        }
                        className="inline-flex items-center gap-2 rounded-md bg-coral px-4 py-2.5 text-sm font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        <BrandIcon name="fact_check" size={16} />
                        <span>{footerApproveLabel}</span>
                      </button>

                      <button
                        type="button"
                        disabled={actionBusy || !isDataEngineerSession}
                        onClick={() => setShowRevisionInput((prev) => !prev)}
                        className="inline-flex items-center gap-2 rounded-md border border-charcoal bg-white px-3.5 py-2.5 text-xs font-semibold text-charcoal disabled:opacity-50"
                      >
                        <BrandIcon name="engineering" size={16} />
                        <span>Request Agent Revision</span>
                      </button>

                      <button
                        type="button"
                        disabled={actionBusy || !isDataEngineerSession}
                        onClick={() =>
                          void submitReviewAction({ action: "REJECT" })
                        }
                        className="inline-flex items-center gap-2 rounded-md border border-grey bg-white px-3.5 py-2.5 text-xs font-semibold text-charcoal hover:border-charcoal disabled:opacity-50"
                      >
                        <BrandIcon name="close" size={16} />
                        <span>Reject</span>
                      </button>
                    </>
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-sm font-semibold text-charcoal">
                        Decision Recorded: {formatStatusLabel(selected.status)}
                      </span>
                      {selected.status === "APPROVED_PUBLISHED" &&
                      selected.proposedProductSlug ? (
                        <Link
                          href={`/marketplace/${selected.proposedProductSlug}`}
                          className="inline-flex items-center gap-1.5 rounded-md bg-coral px-4 py-2 text-xs font-semibold text-charcoal"
                        >
                          <span>Open Certified Product</span>
                          <BrandIcon name="arrow_forward" size={14} />
                        </Link>
                      ) : null}
                    </div>
                  )}
                </div>

                <span className="text-xs text-charcoal">
                  Active Reviewer: {activePersona.memberName} (
                  {activePersona.label})
                  {authStatus.authenticated ? " · Signed Session" : ""}
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-grey bg-white p-8 text-sm text-charcoal">
            Select a build request from the queue to inspect SQL diffs, Trust
            Engine checks, and contract terms.
          </div>
        )}
      </section>
    </>
  );
}
