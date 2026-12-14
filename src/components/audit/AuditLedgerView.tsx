"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BrandIcon } from "@/components/brand/BrandIcon";

type AuditLogDto = {
  id: string;
  actorName: string;
  personaRole: string;
  eventType: string;
  summary: string;
  cloudAdapter: string | null;
  productSlug: string | null;
  contractVersion: string | null;
  policyOutcome: string;
  seqNumber?: number;
  entryHash?: string;
  requestId?: string | null;
  timestamp: string;
};

type AuditVerifyResult = {
  intact: boolean;
  verifiedCount: number;
  brokenEntryIds: string[];
  rootHash: string | null;
  latestHash: string | null;
};

const PAGE_LIMIT = 25;

const EVENT_TYPE_OPTIONS = [
  "ALL",
  "CERTIFIED_QUERY",
  "POLICY_REDACTION",
  "DUPLICATE_FLAGGED",
  "AGENT_BUILD_DISPATCHED",
  "TIER_1_AUTO_APPROVED",
  "TIER_3_DUAL_SIGNOFF_REQUIRED",
  "TIER_3_SIGNOFF_RECORDED",
  "GUARDRAIL_BLOCKED_PUBLISH",
  "GUARDRAIL_RBAC_DENIED",
  "PRODUCT_CERTIFIED",
  "POLICY_DRIFT_DETECTED",
  "POLICY_DRIFT_REMEDIATED",
  "CONTEXT_NODE_UPDATED",
  "ADAPTER_CONNECTED",
  "ADAPTER_CONNECTION_TESTED",
  "SUBSCRIPTION_CREATED",
  "AUTH_SESSION_LOGIN",
  "AUTH_SSO_LOGIN",
  "AUTH_SESSION_LOGOUT",
];

const OUTCOME_OPTIONS = [
  "ALL",
  "ALLOWED",
  "REDACTED_PII",
  "WARN_REUSED",
  "CERTIFIED_PUBLISHED",
  "REMEDIATED",
  "DRIFT_DETECTED",
  "HOLD_DUAL_SIGNOFF",
  "BLOCKED_NEEDS_DUAL_SIGNOFF",
  "BLOCKED_RBAC",
  "AUTO_APPROVED",
  "AWAITING_ENGINEER",
  "REJECTED",
];

const ROLE_OPTIONS = [
  "ALL",
  "BUSINESS_USER",
  "ANALYST",
  "DATA_SCIENTIST",
  "DATA_ENGINEER",
  "AI_AGENT",
  "DATA_OWNER",
];

const DEFAULT_CLOUD_OPTIONS = [
  "GCP BigQuery",
  "Snowflake",
  "Databricks",
  "AWS Redshift",
  "Azure Fabric",
];

function formatUtcDate(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

function formatUtcTime(iso: string): string {
  return `${new Date(iso).toISOString().slice(11, 16)} UTC`;
}

function formatShortHash(hash: string | null | undefined): string {
  if (!hash) return "—";
  if (hash.length <= 18) return hash;
  return `${hash.slice(0, 10)}...${hash.slice(-6)}`;
}

export function AuditLedgerView() {
  const [search, setSearch] = useState("");
  const [eventType, setEventType] = useState("ALL");
  const [policyOutcome, setPolicyOutcome] = useState("ALL");
  const [personaRole, setPersonaRole] = useState("ALL");
  const [cloudAdapter, setCloudAdapter] = useState("ALL");

  const [logs, setLogs] = useState<AuditLogDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [cloudOptions, setCloudOptions] = useState<string[]>([
    "ALL",
    ...DEFAULT_CLOUD_OPTIONS,
  ]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [verifyingChain, setVerifyingChain] = useState(false);
  const [verifyResult, setVerifyResult] = useState<AuditVerifyResult | null>(
    null
  );
  const [verifyError, setVerifyError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadClouds() {
      try {
        const res = await fetch("/api/adapters");
        if (!res.ok) return;
        const json = await res.json();
        const names = ((json.adapters ?? []) as Array<{ displayName: string }>)
          .map((a) => a.displayName);
        if (active && names.length > 0) {
          setCloudOptions([
            "ALL",
            ...Array.from(new Set([...DEFAULT_CLOUD_OPTIONS, ...names])),
          ]);
        }
      } catch {
        // Fallback cleanly to default cloud list
      }
    }
    void loadClouds();
    return () => {
      active = false;
    };
  }, []);

  const handleVerifyChain = useCallback(async () => {
    setVerifyingChain(true);
    setVerifyError(null);
    try {
      const res = await fetch("/api/audit/verify", { cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as Partial<
        AuditVerifyResult & { error?: string }
      >;
      if (!res.ok) {
        setVerifyError(json.error ?? "Unable to verify audit hash chain.");
        return;
      }
      if (typeof json.intact === "boolean") {
        setVerifyResult({
          intact: json.intact,
          verifiedCount: json.verifiedCount ?? 0,
          brokenEntryIds: Array.isArray(json.brokenEntryIds)
            ? json.brokenEntryIds
            : [],
          rootHash: json.rootHash ?? null,
          latestHash: json.latestHash ?? null,
        });
      }
    } catch {
      setVerifyError("Network error verifying audit hash chain.");
    } finally {
      setVerifyingChain(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function verifyInitial() {
      try {
        const res = await fetch("/api/audit/verify", { cache: "no-store" });
        const json = (await res.json().catch(() => ({}))) as Partial<
          AuditVerifyResult & { error?: string }
        >;
        if (!active) return;
        if (!res.ok) {
          setVerifyError(json.error ?? "Unable to verify audit hash chain.");
          return;
        }
        if (typeof json.intact === "boolean") {
          setVerifyResult({
            intact: json.intact,
            verifiedCount: json.verifiedCount ?? 0,
            brokenEntryIds: Array.isArray(json.brokenEntryIds)
              ? json.brokenEntryIds
              : [],
            rootHash: json.rootHash ?? null,
            latestHash: json.latestHash ?? null,
          });
          setVerifyError(null);
        }
      } catch {
        if (active) {
          setVerifyError("Network error verifying audit hash chain.");
        }
      }
    }
    void verifyInitial();
    return () => {
      active = false;
    };
  }, []);

  const buildQueryString = useCallback(
    (cursor?: string | null) => {
      const params = new URLSearchParams();
      params.set("limit", String(PAGE_LIMIT));
      if (cursor) params.set("cursor", cursor);
      if (search.trim()) params.set("search", search.trim());
      if (eventType !== "ALL") params.set("eventType", eventType);
      if (policyOutcome !== "ALL") params.set("policyOutcome", policyOutcome);
      if (personaRole !== "ALL") params.set("personaRole", personaRole);
      if (cloudAdapter !== "ALL") params.set("cloudAdapter", cloudAdapter);
      return params.toString();
    },
    [search, eventType, policyOutcome, personaRole, cloudAdapter]
  );

  async function handleRefresh() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/audit?${buildQueryString()}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json.error ?? "Failed to load audit logs.");
        return;
      }
      setLogs(json.logs ?? []);
      setNextCursor(json.nextCursor ?? null);
      setTotalCount(typeof json.total === "number" ? json.total : null);
      void handleVerifyChain();
    } catch {
      setErrorMsg("Unable to reach audit ledger API.");
    } finally {
      setLoading(false);
    }
  }

  async function handleLoadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/audit?${buildQueryString(nextCursor)}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json.error ?? "Failed to load next audit ledger page.");
        return;
      }
      const incoming = (json.logs ?? []) as AuditLogDto[];
      setLogs((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        return [...prev, ...incoming.filter((item) => !seen.has(item.id))];
      });
      setNextCursor(json.nextCursor ?? null);
      if (typeof json.total === "number") {
        setTotalCount(json.total);
      }
    } catch {
      setErrorMsg("Unable to load additional audit ledger entries.");
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    async function syncLogs() {
      setLoading(true);
      try {
        const res = await fetch(`/api/audit?${buildQueryString()}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const json = await res.json();
        if (!res.ok) {
          setErrorMsg(json.error ?? "Failed to load audit logs.");
          return;
        }
        setErrorMsg(null);
        setLogs(json.logs ?? []);
        setNextCursor(json.nextCursor ?? null);
        setTotalCount(typeof json.total === "number" ? json.total : null);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setErrorMsg("Unable to reach audit ledger API.");
        }
      } finally {
        setLoading(false);
      }
    }
    void syncLogs();
    return () => controller.abort();
  }, [buildQueryString]);

  const counts = useMemo(
    () => ({
      total: logs.length,
      redactions: logs.filter((l) => l.eventType === "POLICY_REDACTION").length,
      duplicates: logs.filter((l) => l.eventType === "DUPLICATE_FLAGGED")
        .length,
      remediated: logs.filter(
        (l) =>
          l.eventType === "POLICY_DRIFT_REMEDIATED" ||
          l.eventType === "PRODUCT_CERTIFIED"
      ).length,
    }),
    [logs]
  );

  return (
    <>
      {/* Header, Stats & Filters */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
              Immutable Governance Telemetry
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-charcoal">
              Guardrail & Audit Ledger
            </h1>
            <div className="accent-line-coral mt-3" />
            <p className="mt-3 text-sm leading-relaxed text-charcoal">
              Append-only record of every plain-language query, duplicate
              flag, persona PII redaction, cloud drift remediation, and
              risk-tier approval signature across the control plane.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="inline-flex items-center gap-2 rounded-md border border-charcoal bg-white px-4 py-2.5 text-xs font-semibold text-charcoal hover:bg-charcoal hover:text-white"
          >
            <BrandIcon name="receipt_long" size={16} />
            <span>Refresh Ledger</span>
          </button>
        </div>

        {/* Summary Counters in Charcoal tabular-nums */}
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-md border border-grey p-3.5">
            <p className="text-xs text-charcoal">Events Displayed</p>
            <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
              {counts.total}
            </p>
          </div>
          <div className="rounded-md border border-grey p-3.5">
            <p className="text-xs text-charcoal">PII Redactions</p>
            <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
              {counts.redactions}
            </p>
          </div>
          <div className="rounded-md border border-grey p-3.5">
            <p className="text-xs text-charcoal">Duplicate Warnings</p>
            <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
              {counts.duplicates}
            </p>
          </div>
          <div className="rounded-md border border-grey p-3.5">
            <p className="text-xs text-charcoal">Approvals & Fixes</p>
            <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
              {counts.remediated}
            </p>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="mt-5 grid grid-cols-12 gap-3">
          <div className="relative col-span-12 lg:col-span-4">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-charcoal">
              <BrandIcon name="search" size={16} />
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search actor, product slug, or summary..."
              aria-label="Search audit ledger"
              className="w-full rounded-md border border-grey bg-white py-2 pl-9 pr-3 text-sm text-charcoal placeholder:text-charcoal/60 focus:border-charcoal focus:outline-none"
            />
          </div>

          <div className="col-span-6 sm:col-span-3 lg:col-span-2">
            <select
              aria-label="Filter by event type"
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              className="w-full rounded-md border border-grey bg-white px-2.5 py-2 text-xs font-medium text-charcoal focus:border-charcoal focus:outline-none"
            >
              {EVENT_TYPE_OPTIONS.map((ev) => (
                <option key={ev} value={ev}>
                  {ev === "ALL" ? "All Event Types" : ev}
                </option>
              ))}
            </select>
          </div>

          <div className="col-span-6 sm:col-span-3 lg:col-span-2">
            <select
              aria-label="Filter by policy outcome"
              value={policyOutcome}
              onChange={(e) => setPolicyOutcome(e.target.value)}
              className="w-full rounded-md border border-grey bg-white px-2.5 py-2 text-xs font-medium text-charcoal focus:border-charcoal focus:outline-none"
            >
              {OUTCOME_OPTIONS.map((o) => (
                <option key={o} value={o}>
                  {o === "ALL" ? "All Outcomes" : o}
                </option>
              ))}
            </select>
          </div>

          <div className="col-span-6 sm:col-span-3 lg:col-span-2">
            <select
              aria-label="Filter by persona role"
              value={personaRole}
              onChange={(e) => setPersonaRole(e.target.value)}
              className="w-full rounded-md border border-grey bg-white px-2.5 py-2 text-xs font-medium text-charcoal focus:border-charcoal focus:outline-none"
            >
              {ROLE_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {r === "ALL" ? "All Personas" : r}
                </option>
              ))}
            </select>
          </div>

          <div className="col-span-6 sm:col-span-3 lg:col-span-2">
            <select
              aria-label="Filter by cloud adapter"
              value={cloudAdapter}
              onChange={(e) => setCloudAdapter(e.target.value)}
              className="w-full rounded-md border border-grey bg-white px-2.5 py-2 text-xs font-medium text-charcoal focus:border-charcoal focus:outline-none"
            >
              {cloudOptions.map((c) => (
                <option key={c} value={c}>
                  {c === "ALL" ? "All Clouds" : c}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Audit Chain Integrity Bar */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <BrandIcon
              name={
                verifyResult
                  ? verifyResult.intact
                    ? "verified_user"
                    : "warning"
                  : "shield"
              }
              size={20}
            />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-charcoal">
                  Audit Chain Integrity
                </h2>
                {verifyResult ? (
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                      verifyResult.intact
                        ? "bg-charcoal text-white"
                        : "border border-charcoal bg-white text-charcoal"
                    }`}
                  >
                    {verifyResult.intact
                      ? "SHA-256 Chain Intact"
                      : "Chain Integrity Violation"}
                  </span>
                ) : (
                  <span className="rounded-md border border-grey px-2 py-0.5 text-[11px] font-medium text-charcoal">
                    Ready to Verify
                  </span>
                )}
              </div>

              {verifyError ? (
                <p className="mt-1 text-xs font-medium text-charcoal">
                  {verifyError}
                </p>
              ) : verifyResult ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-charcoal tabular-nums">
                  <span>
                    {verifyResult.verifiedCount} verified entries
                  </span>
                  <span>
                    Latest Hash: {formatShortHash(verifyResult.latestHash)}
                  </span>
                  <span>
                    Root Hash: {formatShortHash(verifyResult.rootHash)}
                  </span>
                  {!verifyResult.intact ? (
                    <span className="font-semibold">
                      Broken Entries: {verifyResult.brokenEntryIds.length}
                    </span>
                  ) : null}
                </div>
              ) : (
                <p className="mt-1 text-xs text-charcoal">
                  Cryptographic SHA-256 link check across append-only ledger rows.
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={verifyingChain}
            onClick={() => void handleVerifyChain()}
            className="inline-flex items-center gap-2 rounded-md bg-coral px-4 py-2.5 text-xs font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <BrandIcon name="fact_check" size={16} />
            <span>
              {verifyingChain ? "Verifying Chain..." : "Verify Hash Chain"}
            </span>
          </button>
        </div>
      </section>

      {/* Immutable Audit Table */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-5 overflow-x-auto">
        {errorMsg ? (
          <div className="p-4 text-sm font-semibold text-charcoal">
            {errorMsg}
          </div>
        ) : loading ? (
          <div className="p-4 text-sm text-charcoal">
            Loading immutable audit ledger...
          </div>
        ) : logs.length === 0 ? (
          <div className="p-4 text-sm text-charcoal">
            No audit records match your active filters.
          </div>
        ) : (
          <>
            <table className="w-full border-separate border-spacing-y-1.5 text-left text-xs">
              <thead>
                <tr className="bg-charcoal text-[11px] font-semibold uppercase tracking-wider text-white">
                  <th className="rounded-l-md px-2.5 py-2.5">Timestamp</th>
                  <th className="px-2.5 py-2.5">Actor & Persona</th>
                  <th className="px-2.5 py-2.5">Event Type</th>
                  <th className="px-2.5 py-2.5">Guardrail & Event Summary</th>
                  <th className="px-2.5 py-2.5">Cloud</th>
                  <th className="px-2.5 py-2.5">Product</th>
                  <th className="rounded-r-md px-2.5 py-2.5">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => {
                  const isStrictOutcome =
                    log.policyOutcome.includes("REDACTED") ||
                    log.policyOutcome.includes("BLOCKED") ||
                    log.policyOutcome.includes("DRIFT") ||
                    log.policyOutcome.includes("HOLD");

                  return (
                    <tr key={log.id} className="bg-white">
                      <td className="rounded-l-md border-y border-l border-grey px-2.5 py-2.5 whitespace-nowrap text-charcoal tabular-nums">
                        <div className="flex items-start gap-1.5">
                          <BrandIcon name="schedule" size={14} className="mt-0.5" />
                          <div>
                            <p className="font-medium">
                              {formatUtcDate(log.timestamp)}
                            </p>
                            <p className="text-[11px]">
                              {formatUtcTime(log.timestamp)}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="border-y border-grey px-2.5 py-2.5 text-charcoal">
                        <p className="font-semibold">{log.actorName}</p>
                        <p className="mt-0.5 text-[11px]">{log.personaRole}</p>
                      </td>
                      <td className="border-y border-grey px-2.5 py-2.5">
                        <span className="inline-block rounded-md border border-grey px-2 py-0.5 text-[10px] font-semibold text-charcoal">
                          {log.eventType}
                        </span>
                        {log.entryHash ? (
                          <p className="mt-1 text-[10px] text-charcoal tabular-nums">
                            {log.seqNumber ? `#${log.seqNumber} · ` : ""}
                            {formatShortHash(log.entryHash)}
                          </p>
                        ) : null}
                      </td>
                      <td className="border-y border-grey px-2.5 py-2.5 max-w-[260px] leading-relaxed text-charcoal">
                        {log.summary}
                      </td>
                      <td className="border-y border-grey px-2.5 py-2.5 text-charcoal">
                        {log.cloudAdapter ? (
                          <span className="inline-flex items-center gap-1">
                            <BrandIcon name="location_on" size={14} />
                            <span>{log.cloudAdapter}</span>
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="border-y border-grey px-2.5 py-2.5 max-w-[155px] break-all text-charcoal tabular-nums">
                        <p className="font-medium">{log.productSlug ?? "—"}</p>
                        {log.contractVersion ? (
                          <p className="mt-0.5 text-[11px]">
                            {log.contractVersion}
                          </p>
                        ) : null}
                      </td>
                      <td className="rounded-r-md border-y border-r border-grey px-2.5 py-2.5 whitespace-nowrap">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                            isStrictOutcome
                              ? "bg-charcoal text-white"
                              : "border border-charcoal bg-white text-charcoal"
                          }`}
                        >
                          {log.policyOutcome}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Cursor Pagination Footer */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-charcoal tabular-nums">
                Showing {logs.length} loaded entries
                {totalCount !== null && totalCount > logs.length
                  ? ` of ${totalCount}`
                  : ""}
              </p>

              {nextCursor ? (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                  className="inline-flex items-center gap-2 rounded-md border border-charcoal bg-white px-4 py-2 text-xs font-semibold text-charcoal transition-colors hover:bg-charcoal hover:text-white disabled:opacity-60"
                >
                  <BrandIcon name="expand_more" size={16} />
                  <span>{loadingMore ? "Loading More..." : "Load More"}</span>
                </button>
              ) : null}
            </div>
          </>
        )}
      </section>
    </>
  );
}
