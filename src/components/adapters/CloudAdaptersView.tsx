"use client";

import { useCallback, useEffect, useState } from "react";
import { BrandIcon } from "@/components/brand/BrandIcon";
import { ADAPTERS_CHANGED_EVENT } from "@/components/shell/AppShell";
import { usePersona } from "@/components/shell/PersonaContext";
import { BRAND_CONFIG } from "@/config/brand";
import { formatUtcDate } from "@/lib/formatters";

type AdapterDto = {
  id: string;
  provider: string;
  displayName: string;
  region: string;
  nativeAgentName: string;
  status: string;
  policyFederationMode: string;
  authMethod?: string;
  secretRef?: string | null;
  connectionMode?: string;
  executionMode?: string;
  activeProductsCount: number;
  avgLatencyMs: number;
  zeroDataMovedGb: number;
  policyDriftCount: number;
  lastSyncedAt: string;
};

type ConnectionTestDto = {
  provider?: string;
  executionMode?: string;
  connected: boolean;
  latencyMs: number;
  endpoint?: string;
  authMethod?: string;
  message?: string;
  checkedAt?: string;
};

type PolicyMatrixRow = {
  ruleKey: string;
  ruleTitle: string;
  definition: string;
  clouds: Array<{
    adapterId: string;
    provider: string;
    displayName: string;
    mechanism: string;
    status: string;
  }>;
};

type BannerState = {
  kind: "info" | "rbac" | "error";
  title: string;
  detail: string;
};

const PROVIDER_OPTIONS = [
  { value: "SAP_DATASPHERE", label: "SAP Datasphere" },
  { value: "ORACLE_ADW", label: "Oracle Autonomous DW" },
  { value: "TRINO_ICEBERG", label: "Trino Iceberg Lakehouse" },
  { value: "SNOWFLAKE", label: "Snowflake (Additional Region)" },
  { value: "GCP_BIGQUERY", label: "GCP BigQuery (Additional Region)" },
  { value: "DATABRICKS", label: "Databricks (Additional Workspace)" },
  { value: "AWS_REDSHIFT", label: "AWS Redshift (Additional Cluster)" },
  { value: "AZURE_FABRIC", label: "Azure Fabric (Additional Capacity)" },
];

function isLiveConnectionMode(mode?: string | null): boolean {
  return mode === "LIVE_WAREHOUSE" || mode === "LIVE_CONNECTED";
}

function formatConnectionModeLabel(adapter: {
  executionMode?: string | null;
  connectionMode?: string | null;
}): string {
  const effective =
    adapter.executionMode ?? adapter.connectionMode ?? "SANDBOX_SIMULATION";
  return isLiveConnectionMode(effective)
    ? "Live Connected"
    : "Sandbox Simulation";
}

function buildRbacDenialDetail(serverError?: string): string {
  const base =
    "Only authenticated Data Engineer sessions are authorized to connect cloud adapters, test live connections, or remediate policy drift.";
  return serverError ? `${base} (${serverError})` : base;
}

export function CloudAdaptersView() {
  const { activePersona } = usePersona();
  const [adapters, setAdapters] = useState<AdapterDto[]>([]);
  const [policyMatrix, setPolicyMatrix] = useState<PolicyMatrixRow[]>([]);
  const [totalDriftCount, setTotalDriftCount] = useState(0);
  const [zeroDataMovedTotalGb, setZeroDataMovedTotalGb] = useState(0);

  const [loading, setLoading] = useState(true);
  const [remediatingKey, setRemediatingKey] = useState<string | null>(null);
  const [testingAdapterId, setTestingAdapterId] = useState<string | null>(null);
  const [testResultsById, setTestResultsById] = useState<
    Record<string, ConnectionTestDto>
  >({});
  const [banner, setBanner] = useState<BannerState | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [formProvider, setFormProvider] = useState("SAP_DATASPHERE");
  const [formDisplayName, setFormDisplayName] = useState("SAP Datasphere ERP");
  const [formRegion, setFormRegion] = useState("eu-central-1");
  const [formNativeAgent, setFormNativeAgent] = useState(
    "SAP Joule Federation Adapter"
  );
  const [formMode, setFormMode] = useState("ENFORCED");
  const [connecting, setConnecting] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const loadAdapters = useCallback(async () => {
    try {
      const res = await fetch("/api/adapters", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) return;
      setAdapters(json.adapters ?? []);
      setPolicyMatrix(json.policyMatrix ?? []);
      setTotalDriftCount(json.totalDriftCount ?? 0);
      setZeroDataMovedTotalGb(json.zeroDataMovedTotalGb ?? 0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdapters();
  }, [loadAdapters]);

  async function handleTestConnection(adapter: AdapterDto) {
    if (testingAdapterId) return;
    setTestingAdapterId(adapter.id);
    setBanner(null);

    try {
      const res = await fetch(`/api/adapters/${adapter.id}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personaId: activePersona.id }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        result?: ConnectionTestDto;
        adapter?: AdapterDto;
        error?: string;
      };

      if (res.status === 401 || res.status === 403) {
        setBanner({
          kind: "rbac",
          title: "RBAC Authorization Required (HTTP 403)",
          detail: buildRbacDenialDetail(json.error),
        });
        return;
      }

      if (!res.ok || !json.result) {
        setBanner({
          kind: "error",
          title: "Connection Test Failed",
          detail:
            json.error ??
            `Unable to verify connection for ${adapter.displayName}.`,
        });
        return;
      }

      const testResult = json.result;
      setTestResultsById((prev) => ({
        ...prev,
        [adapter.id]: testResult,
      }));

      if (json.adapter) {
        setAdapters((prev) =>
          prev.map((item) =>
            item.id === adapter.id ? { ...item, ...json.adapter } : item
          )
        );
      }

      const modeLabel = formatConnectionModeLabel({
        executionMode: testResult.executionMode ?? json.adapter?.executionMode,
        connectionMode: json.adapter?.connectionMode ?? adapter.connectionMode,
      });

      setBanner({
        kind: "info",
        title: `${adapter.displayName} Connection Verified`,
        detail: `${modeLabel} · ${testResult.latencyMs}ms latency · ${testResult.message ?? "Zero-copy control plane handshake succeeded."}`,
      });
    } catch {
      setBanner({
        kind: "error",
        title: "Network Error",
        detail: "Unable to reach adapter connection test endpoint.",
      });
    } finally {
      setTestingAdapterId(null);
    }
  }

  async function handleRemediate(adapterId: string, ruleKey?: string) {
    const busyId = `${adapterId}:${ruleKey ?? "all"}`;
    setRemediatingKey(busyId);
    setBanner(null);
    try {
      const res = await fetch(`/api/adapters/${adapterId}/remediate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ruleKey,
          personaId: activePersona.id,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        adapter?: AdapterDto;
        error?: string;
      };

      if (res.status === 401 || res.status === 403) {
        setBanner({
          kind: "rbac",
          title: "RBAC Authorization Required (HTTP 403)",
          detail: buildRbacDenialDetail(json.error),
        });
        return;
      }

      if (!res.ok) {
        setBanner({
          kind: "error",
          title: "Drift Remediation Blocked",
          detail: json.error ?? "Failed to remediate policy drift.",
        });
        return;
      }

      setBanner({
        kind: "info",
        title: "Policy Drift Remediated",
        detail: `Auto-remediated policy drift on ${json.adapter?.displayName ?? "adapter"}; native policies are now IN_SYNC and logged in the Audit Ledger.`,
      });
      window.dispatchEvent(new Event(ADAPTERS_CHANGED_EVENT));
      await loadAdapters();
    } finally {
      setRemediatingKey(null);
    }
  }

  async function handleConnectAdapter(e: React.FormEvent) {
    e.preventDefault();
    if (connecting) return;
    setConnecting(true);
    setDrawerError(null);

    try {
      const res = await fetch("/api/adapters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: formProvider,
          displayName: formDisplayName,
          region: formRegion,
          nativeAgentName: formNativeAgent,
          policyFederationMode: formMode,
          personaId: activePersona.id,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        adapter?: AdapterDto;
        error?: string;
      };

      if (res.status === 401 || res.status === 403) {
        const rbacText = buildRbacDenialDetail(json.error);
        setDrawerError(rbacText);
        setBanner({
          kind: "rbac",
          title: "RBAC Authorization Required (HTTP 403)",
          detail: rbacText,
        });
        return;
      }

      if (!res.ok || !json.adapter) {
        setDrawerError(json.error ?? "Unable to connect cloud adapter.");
        return;
      }

      setDrawerOpen(false);
      setBanner({
        kind: "info",
        title: "Cloud Adapter Connected",
        detail: `Connected ${json.adapter.displayName} (${json.adapter.region}) with zero data movement and federated policies active.`,
      });
      window.dispatchEvent(new Event(ADAPTERS_CHANGED_EVENT));
      await loadAdapters();
    } catch {
      setDrawerError("Network error connecting cloud adapter.");
    } finally {
      setConnecting(false);
    }
  }

  function applyPreset(preset: {
    provider: string;
    displayName: string;
    region: string;
    nativeAgent: string;
  }) {
    setFormProvider(preset.provider);
    setFormDisplayName(preset.displayName);
    setFormRegion(preset.region);
    setFormNativeAgent(preset.nativeAgent);
    setDrawerError(null);
  }

  const driftedAdapters = adapters.filter((a) => a.policyDriftCount > 0);
  const isEngineerSession = activePersona.role === "DATA_ENGINEER";

  return (
    <>
      {/* Header & + Connect Cloud Adapter Trigger */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
              One Layer, Every Cloud — Data Stays Where It Is
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-charcoal">
              Multi-Cloud Adapters & Policy Federation
            </h1>
            <div className="accent-line-coral mt-3" />
            <p className="mt-3 text-sm leading-relaxed text-charcoal">
              Orchestrate context, contracts, and access governance across
              every client cloud platform without copying data. Adding a new
              cloud requires connecting an adapter rather than rebuilding
              pipelines.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="rounded-md border border-grey px-4 py-2.5 text-right">
              <p className="text-[11px] uppercase tracking-wider text-charcoal">
                Data Moved
              </p>
              <p className="mt-0.5 text-lg font-semibold text-charcoal tabular-nums">
                {zeroDataMovedTotalGb} GB copied
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setDrawerError(null);
                setDrawerOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-md bg-coral px-4 py-3 text-sm font-semibold text-charcoal transition-opacity hover:opacity-90"
            >
              <BrandIcon name="cloud_sync" size={18} />
              <span>+ Connect Cloud Adapter</span>
            </button>
          </div>
        </div>

        {!isEngineerSession ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-grey px-3.5 py-2.5 text-xs text-charcoal">
            <BrandIcon name="shield" size={16} />
            <span>
              Viewing as {activePersona.memberName} ({activePersona.label}).
              Adapter mutations, connection probes, and drift remediation
              require a Data Engineer session.
            </span>
          </div>
        ) : null}
      </section>

      {banner ? (
        <section
          role={banner.kind === "info" ? "status" : "alert"}
          className="col-span-12 rounded-lg border border-charcoal bg-white p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <BrandIcon
                name={
                  banner.kind === "rbac"
                    ? "lock"
                    : banner.kind === "error"
                      ? "warning"
                      : "check_circle"
                }
                size={18}
              />
              <div>
                <p className="text-sm font-semibold text-charcoal">
                  {banner.title}
                </p>
                <p className="mt-0.5 text-xs text-charcoal">{banner.detail}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="Dismiss notification"
              className="rounded-md border border-grey p-1 text-charcoal hover:border-charcoal"
            >
              <BrandIcon name="close" size={14} />
            </button>
          </div>
        </section>
      ) : null}

      {/* 12-Column Architecture Topology Diagram */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-charcoal">
              Control Plane Topology Diagram
            </h2>
            <div className="accent-line-grey mt-2" />
          </div>
          <span className="text-xs font-semibold text-charcoal tabular-nums">
            {adapters.length} Connected Platforms · {totalDriftCount} Drift Alerts
          </span>
        </div>

        <div className="mt-5 grid grid-cols-12 gap-4">
          {/* Layer 1: Control Plane */}
          <div className="col-span-12 rounded-lg bg-charcoal p-5 text-white">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-grey">
                  Unified Governance Plane
                </p>
                <p className="mt-1 text-lg font-semibold text-white">
                  {BRAND_CONFIG.productName} Control Plane
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {[
                  "Portable Context",
                  "YAML Contracts",
                  "Trust Engine",
                  "Consumption Metering",
                ].map((pillar) => (
                  <span
                    key={pillar}
                    className="rounded-md border border-grey/40 px-3 py-1.5 text-xs font-medium text-white"
                  >
                    {pillar}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Layer 2: Adapter Federation Bridge */}
          <div className="col-span-12 rounded-md border border-charcoal bg-white px-5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-charcoal">
              <span className="inline-flex items-center gap-2 font-semibold">
                <BrandIcon name="hub" size={16} />
                <span>
                  Adapter & Policy Federation Compiler (Zero-Copy Execution)
                </span>
              </span>
              <span className="font-semibold tabular-nums">
                Translates canonical rules to native cloud enforcement
              </span>
            </div>
          </div>

          {/* Layer 3: Connected Cloud Nodes */}
          <div className="col-span-12 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {adapters.map((adapter) => (
              <div
                key={adapter.id}
                className="rounded-md border border-grey bg-white p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-charcoal">
                    {adapter.displayName}
                  </span>
                  <span className="rounded-md bg-charcoal px-2 py-0.5 text-[10px] font-semibold text-white">
                    {adapter.policyDriftCount > 0 ? "DRIFT" : "SYNCED"}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-charcoal">
                  {adapter.nativeAgentName}
                </p>
                <p className="mt-2 inline-flex items-center gap-1 text-[11px] text-charcoal">
                  <BrandIcon name="location_on" size={14} />
                  <span>{adapter.region}</span>
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Adapter Detail Cards */}
      <section className="col-span-12">
        <div className="grid grid-cols-12 gap-4">
          {loading ? (
            <div className="col-span-12 rounded-lg border border-grey bg-white p-6 text-sm text-charcoal">
              Loading connected cloud adapters...
            </div>
          ) : (
            adapters.map((adapter) => {
              const hasDrift = adapter.policyDriftCount > 0;
              const modeLabel = formatConnectionModeLabel(adapter);
              const liveMode = isLiveConnectionMode(
                adapter.executionMode ?? adapter.connectionMode
              );
              const latestTest = testResultsById[adapter.id];
              const isTesting = testingAdapterId === adapter.id;

              return (
                <article
                  key={adapter.id}
                  className={`col-span-12 flex flex-col justify-between rounded-lg border bg-white p-5 md:col-span-6 xl:col-span-4 ${
                    hasDrift ? "border-charcoal" : "border-grey"
                  }`}
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded-md bg-charcoal px-2.5 py-1 text-[11px] font-semibold uppercase text-white">
                        {adapter.status}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                            liveMode
                              ? "bg-charcoal text-white"
                              : "border border-charcoal bg-white text-charcoal"
                          }`}
                        >
                          {modeLabel}
                        </span>
                        <span className="rounded-md border border-grey px-2.5 py-1 text-[11px] font-medium text-charcoal">
                          {adapter.policyFederationMode}
                        </span>
                      </div>
                    </div>

                    <h2 className="mt-3 text-lg font-semibold text-charcoal">
                      {adapter.displayName}
                    </h2>
                    <p className="mt-0.5 text-xs text-charcoal">
                      {adapter.nativeAgentName}
                    </p>
                    <div className="accent-line-coral mt-3" />

                    <div className="mt-4 space-y-2 text-xs text-charcoal">
                      <div className="flex items-center justify-between gap-2">
                        <span>Region</span>
                        <span className="inline-flex items-center gap-1 font-semibold">
                          <BrandIcon name="location_on" size={14} />
                          <span>{adapter.region}</span>
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>Zero Data Movement</span>
                        <span className="font-semibold tabular-nums">
                          {adapter.zeroDataMovedGb} GB copied
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>Last Policy Sync</span>
                        <span className="inline-flex items-center gap-1 font-semibold tabular-nums">
                          <BrandIcon name="schedule" size={14} />
                          <span>{formatUtcDate(adapter.lastSyncedAt)}</span>
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>Auth Protocol</span>
                        <span className="font-semibold">
                          {adapter.authMethod ?? "OIDC_WORKLOAD_IDENTITY"}
                        </span>
                      </div>
                    </div>

                    {/* Read-Only Vault secretRef Label (zero secret material) */}
                    <div className="mt-3 rounded-md border border-grey px-3 py-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-charcoal">
                        Vault Secret Reference (Read-Only)
                      </p>
                      <p className="mt-1 flex items-center gap-1.5 break-all text-[11px] text-charcoal">
                        <BrandIcon name="lock" size={14} />
                        <span>
                          {adapter.secretRef ??
                            "vault://meridian/prod/adapters/workload-identity"}
                        </span>
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 space-y-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-md border border-grey p-3">
                        <p className="text-[11px] text-charcoal">
                          Active Products
                        </p>
                        <p className="mt-0.5 text-base font-semibold text-charcoal tabular-nums">
                          {adapter.activeProductsCount}
                        </p>
                      </div>
                      <div className="rounded-md border border-grey p-3">
                        <p className="text-[11px] text-charcoal">Avg Latency</p>
                        <p className="mt-0.5 text-base font-semibold text-charcoal tabular-nums">
                          {adapter.avgLatencyMs}ms
                        </p>
                      </div>
                    </div>

                    {latestTest ? (
                      <div className="rounded-md border border-charcoal p-2.5 text-xs text-charcoal">
                        <p className="font-semibold tabular-nums">
                          {latestTest.connected
                            ? "Connection Check Passed"
                            : "Connection Check Failed"}{" "}
                          ·{" "}
                          {formatConnectionModeLabel({
                            executionMode: latestTest.executionMode,
                            connectionMode: adapter.connectionMode,
                          })}{" "}
                          · {latestTest.latencyMs}ms
                        </p>
                        {latestTest.message ? (
                          <p className="mt-0.5 text-[11px]">
                            {latestTest.message}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    <button
                      type="button"
                      disabled={testingAdapterId !== null}
                      onClick={() => void handleTestConnection(adapter)}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-charcoal bg-white px-3 py-2 text-xs font-semibold text-charcoal transition-colors hover:bg-charcoal hover:text-white disabled:opacity-60"
                    >
                      <BrandIcon name="cloud_sync" size={16} />
                      <span>
                        {isTesting ? "Testing Connection..." : "Test Connection"}
                      </span>
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>

      {/* Policy Federation Matrix Table */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-charcoal">
              Cross-Cloud Policy Federation Matrix
            </h2>
            <div className="accent-line-coral mt-2" />
            <p className="mt-2.5 text-sm text-charcoal">
              Real-time drift detection verifying how enterprise governance
              rules compile into each cloud platform&apos;s native enforcement
              control.
            </p>
          </div>

          {driftedAdapters.length > 0 ? (
            <button
              type="button"
              disabled={remediatingKey !== null}
              onClick={() => void handleRemediate(driftedAdapters[0].id)}
              className="inline-flex items-center gap-2 rounded-md bg-coral px-4 py-2.5 text-xs font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <BrandIcon name="shield" size={16} />
              <span>
                {remediatingKey
                  ? "Remediating Drift..."
                  : `Auto-Remediate Drift (${driftedAdapters[0].displayName})`}
              </span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-grey px-3 py-2 text-xs font-semibold text-charcoal">
              <BrandIcon name="verified_user" size={16} />
              <span>All Policies In Sync</span>
            </span>
          )}
        </div>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full border-separate border-spacing-y-1.5 text-left text-xs">
            <thead>
              <tr className="bg-charcoal font-semibold uppercase tracking-wider text-white">
                <th className="rounded-l-md px-3.5 py-3">
                  Enterprise Access Rule
                </th>
                {adapters.map((adapter, idx) => (
                  <th
                    key={adapter.id}
                    className={`px-3.5 py-3 ${
                      idx === adapters.length - 1 ? "rounded-r-md" : ""
                    }`}
                  >
                    {adapter.displayName}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {policyMatrix.map((row) => (
                <tr key={row.ruleKey} className="bg-white">
                  <td className="rounded-l-md border-y border-l border-grey px-3.5 py-3 align-top">
                    <p className="text-xs font-semibold text-charcoal">
                      {row.ruleTitle}
                    </p>
                    <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-charcoal">
                      {row.definition}
                    </p>
                  </td>
                  {row.clouds.map((cell, cIdx) => {
                    const isDrift = cell.status === "DRIFT_DETECTED";
                    const busy =
                      remediatingKey === `${cell.adapterId}:${row.ruleKey}`;
                    return (
                      <td
                        key={`${row.ruleKey}-${cell.adapterId}`}
                        className={`border-y px-3.5 py-3 align-top text-charcoal ${
                          isDrift ? "border-charcoal" : "border-grey"
                        } ${
                          cIdx === row.clouds.length - 1
                            ? "rounded-r-md border-r"
                            : ""
                        }`}
                      >
                        <p className="font-medium">{cell.mechanism}</p>
                        <div className="mt-2">
                          {isDrift ? (
                            <div className="space-y-2">
                              <span className="inline-flex items-center gap-1 rounded-md border border-charcoal px-2 py-0.5 text-[11px] font-semibold text-charcoal">
                                <BrandIcon name="warning" size={14} />
                                <span>Drift Detected</span>
                              </span>
                              <button
                                type="button"
                                disabled={remediatingKey !== null}
                                onClick={() =>
                                  void handleRemediate(
                                    cell.adapterId,
                                    row.ruleKey
                                  )
                                }
                                className="block w-full rounded-md bg-coral px-2.5 py-1.5 text-[11px] font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-60"
                              >
                                {busy ? "Syncing..." : "Auto-Remediate Drift"}
                              </button>
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md border border-grey px-2 py-0.5 text-[11px] font-medium text-charcoal">
                              <BrandIcon name="check_circle" size={14} />
                              <span>In Sync</span>
                            </span>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* + Connect Cloud Adapter Slide-Over Drawer */}
      {drawerOpen ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-charcoal/50">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Connect Cloud Adapter"
            className="flex h-full w-full max-w-md flex-col justify-between overflow-y-auto border-l border-charcoal bg-white p-6"
          >
            <div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                    Zero-Rebuild Platform Onboarding
                  </p>
                  <h2 className="mt-1 text-xl font-semibold text-charcoal">
                    Connect Cloud Adapter
                  </h2>
                  <div className="accent-line-coral mt-2" />
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close drawer"
                  className="rounded-md border border-grey p-1.5 text-charcoal hover:border-charcoal"
                >
                  <BrandIcon name="close" size={16} />
                </button>
              </div>

              <div className="mt-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                  Quick Adapter Templates
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      applyPreset({
                        provider: "SAP_DATASPHERE",
                        displayName: "SAP Datasphere ERP",
                        region: "eu-central-1",
                        nativeAgent: "SAP Joule Federation Adapter",
                      })
                    }
                    className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal hover:border-charcoal"
                  >
                    SAP Datasphere
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      applyPreset({
                        provider: "ORACLE_ADW",
                        displayName: "Oracle Autonomous DW",
                        region: "uk-london-1",
                        nativeAgent: "OCI Select AI Adapter",
                      })
                    }
                    className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal hover:border-charcoal"
                  >
                    Oracle Autonomous DW
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      applyPreset({
                        provider: "SNOWFLAKE",
                        displayName: "Snowflake EU (Frankfurt)",
                        region: "aws-eu-central-1",
                        nativeAgent: "Snowflake CoWork EU Adapter",
                      })
                    }
                    className="rounded-md border border-grey px-2.5 py-1 text-xs font-medium text-charcoal hover:border-charcoal"
                  >
                    Snowflake EU Region
                  </button>
                </div>
              </div>

              {drawerError ? (
                <div
                  role="alert"
                  className="mt-4 rounded-md border border-charcoal p-3 text-xs font-semibold text-charcoal"
                >
                  {drawerError}
                </div>
              ) : null}

              <form
                id="connect-adapter-form"
                onSubmit={handleConnectAdapter}
                className="mt-5 space-y-4"
              >
                <div>
                  <label
                    htmlFor="adapter-provider"
                    className="block text-xs font-semibold text-charcoal"
                  >
                    Cloud Platform Type
                  </label>
                  <select
                    id="adapter-provider"
                    value={formProvider}
                    onChange={(e) => setFormProvider(e.target.value)}
                    className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                  >
                    {PROVIDER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="adapter-display-name"
                    className="block text-xs font-semibold text-charcoal"
                  >
                    Display Name
                  </label>
                  <input
                    id="adapter-display-name"
                    type="text"
                    required
                    value={formDisplayName}
                    onChange={(e) => setFormDisplayName(e.target.value)}
                    className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="adapter-region"
                    className="block text-xs font-semibold text-charcoal"
                  >
                    Cloud Region / Residency Enclave
                  </label>
                  <input
                    id="adapter-region"
                    type="text"
                    required
                    value={formRegion}
                    onChange={(e) => setFormRegion(e.target.value)}
                    className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="adapter-agent"
                    className="block text-xs font-semibold text-charcoal"
                  >
                    Native Engineering Agent
                  </label>
                  <input
                    id="adapter-agent"
                    type="text"
                    required
                    value={formNativeAgent}
                    onChange={(e) => setFormNativeAgent(e.target.value)}
                    className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="adapter-mode"
                    className="block text-xs font-semibold text-charcoal"
                  >
                    Policy Federation Mode
                  </label>
                  <select
                    id="adapter-mode"
                    value={formMode}
                    onChange={(e) => setFormMode(e.target.value)}
                    className="mt-1 w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                  >
                    <option value="ENFORCED">ENFORCED</option>
                    <option value="TRANSLATED">TRANSLATED</option>
                    <option value="MANUAL_REVIEW">MANUAL_REVIEW</option>
                  </select>
                </div>
              </form>
            </div>

            <div className="mt-6 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="rounded-md border border-grey bg-white px-4 py-2.5 text-xs font-semibold text-charcoal"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="connect-adapter-form"
                disabled={connecting}
                className="inline-flex items-center gap-2 rounded-md bg-coral px-4 py-2.5 text-xs font-semibold text-charcoal disabled:opacity-60"
              >
                <BrandIcon name="cloud_done" size={16} />
                <span>{connecting ? "Connecting..." : "Connect Adapter"}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
