"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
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

type MeteringResponse = {
  kpis: {
    timeToTrustedAnswerMin: number;
    baselineAnswerDays: number;
    productReuseRatePct: number;
    zeroTouchChangeSharePct: number;
    avgCostPerProductUsd: number;
    manualBenchmarkUsd: number;
    userTrustScore: number;
  };
  totals: {
    eventsCount: number;
    certifiedProductsCount: number;
    totalMeteredSpendUsd: number;
  };
  dailySeries: Array<{
    date: string;
    HUMAN: number;
    AI_AGENT: number;
    BI_TOOL: number;
    totalCostUsd: number;
    eventCount: number;
  }>;
  effortVsUtility: Array<{
    week: string;
    utilityMeteredUsd: number;
    effortBenchmarkUsd: number;
    savingsUsd: number;
  }>;
  departmentalChargeback: Array<{
    department: string;
    queriesCount: number;
    meteredSpendUsd: number;
    topReusedProduct: string;
    estimatedEngHoursSaved: number;
  }>;
};

export function MeteringDashboard() {
  const [data, setData] = useState<MeteringResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function loadMetering() {
      try {
        const res = await fetch("/api/metering", { signal: controller.signal });
        const json = await res.json();
        if (!res.ok) {
          setErrorMsg(json.error ?? "Failed to load metering telemetry.");
          return;
        }
        setData(json as MeteringResponse);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setErrorMsg("Unable to fetch metering telemetry.");
        }
      } finally {
        setLoading(false);
      }
    }
    void loadMetering();
    return () => controller.abort();
  }, []);

  const dailySeries = data?.dailySeries;
  const weeklyConsumption = useMemo(() => {
    if (!dailySeries) return [];
    const buckets: Array<{
      weekLabel: string;
      HUMAN: number;
      AI_AGENT: number;
      BI_TOOL: number;
    }> = [];
    for (let i = 0; i < dailySeries.length; i += 7) {
      const slice = dailySeries.slice(i, i + 7);
      const startDate = slice[0]?.date.slice(5) ?? "";
      buckets.push({
        weekLabel: startDate,
        HUMAN: Number(slice.reduce((s, d) => s + d.HUMAN, 0).toFixed(2)),
        AI_AGENT: Number(slice.reduce((s, d) => s + d.AI_AGENT, 0).toFixed(2)),
        BI_TOOL: Number(slice.reduce((s, d) => s + d.BI_TOOL, 0).toFixed(2)),
      });
    }
    return buckets;
  }, [dailySeries]);

  if (loading && !data) {
    return (
      <section className="col-span-12 rounded-lg border border-grey bg-white p-8 text-sm text-charcoal">
        Loading consumption utility metrics...
      </section>
    );
  }

  if (errorMsg || !data) {
    return (
      <section className="col-span-12 rounded-lg border border-charcoal bg-white p-8 text-sm text-charcoal">
        {errorMsg ?? "Metering data unavailable."}
      </section>
    );
  }

  const { kpis, totals, effortVsUtility, departmentalChargeback } = data;

  const kpiCards = [
    {
      label: "Time to Trusted Answer",
      value: `${kpis.timeToTrustedAnswerMin} min`,
      detail: `Down from ${kpis.baselineAnswerDays} days manual baseline`,
      icon: "schedule",
    },
    {
      label: "Product Reuse Rate",
      value: `${kpis.productReuseRatePct}%`,
      detail: "Queries resolved via certified products",
      icon: "inventory_2",
    },
    {
      label: "Zero-Touch Change Share",
      value: `${kpis.zeroTouchChangeSharePct}%`,
      detail: "Tier 1 automated with post-audit",
      icon: "fact_check",
    },
    {
      label: "Avg. Cost per Product",
      value: `$${kpis.avgCostPerProductUsd.toFixed(2)}`,
      detail: `vs. $${kpis.manualBenchmarkUsd.toLocaleString("en-US")} manual benchmark`,
      icon: "monitoring",
    },
    {
      label: "User Trust Score",
      value: `${kpis.userTrustScore} / 100`,
      detail: "Derived from SLA adherence & verifications",
      icon: "verified_user",
    },
  ];

  return (
    <>
      {/* Header & Top 5 Executive KPI Cards */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
              Consumption Utility & Economics
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-charcoal">
              Metering & Executive Impact Dashboard
            </h1>
            <div className="accent-line-coral mt-3" />
            <p className="mt-3 text-sm leading-relaxed text-charcoal">
              Measure the shift from bespoke engineering headcount to metered
              information consumption across Business Users, Analysts, Data
              Scientists, BI tools, and autonomous AI Agents.
            </p>
          </div>

          <div className="flex gap-3">
            <div className="rounded-md border border-grey px-4 py-2.5 text-right">
              <p className="text-[11px] uppercase tracking-wider text-charcoal">
                Metered Events (90d)
              </p>
              <p className="mt-0.5 text-lg font-semibold text-charcoal tabular-nums">
                {totals.eventsCount.toLocaleString("en-US")}
              </p>
            </div>
            <div className="rounded-md border border-grey px-4 py-2.5 text-right">
              <p className="text-[11px] uppercase tracking-wider text-charcoal">
                Utility Spend (90d)
              </p>
              <p className="mt-0.5 text-lg font-semibold text-charcoal tabular-nums">
                ${totals.totalMeteredSpendUsd.toFixed(2)}
              </p>
            </div>
          </div>
        </div>

        {/* 5 Core KPI Strip — strictly Charcoal metrics with tabular-nums */}
        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {kpiCards.map((card) => (
            <article
              key={card.label}
              className="rounded-lg border border-grey bg-white p-4"
            >
              <div className="flex items-center justify-between gap-2 text-charcoal">
                <span className="text-xs font-semibold">{card.label}</span>
                <BrandIcon name={card.icon} size={16} />
              </div>
              <div className="accent-line-coral mt-2.5" />
              <p className="mt-3 text-2xl font-semibold text-charcoal tabular-nums">
                {card.value}
              </p>
              <p className="mt-1 text-xs leading-snug text-charcoal">
                {card.detail}
              </p>
            </article>
          ))}
        </div>
      </section>

      {/* Chart 1: Metered Consumption by Consumer Type (<20% screen height) */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-charcoal">
              Metered Consumption by Consumer Type
            </h2>
            <div className="accent-line-coral mt-2" />
          </div>
          <span className="text-xs font-medium text-charcoal tabular-nums">
            90-Day Weekly USD Spend
          </span>
        </div>

        <div className="mt-4 h-48 w-full">
          <ResponsiveContainer width="100%" height={192} minWidth={0}>
            <AreaChart data={weeklyConsumption}>
              <CartesianGrid
                stroke="var(--ltm-grey)"
                strokeDasharray="3 3"
                vertical={false}
              />
              <XAxis
                dataKey="weekLabel"
                tick={{ fill: "var(--ltm-charcoal)", fontSize: 11 }}
                axisLine={{ stroke: "var(--ltm-grey)" }}
                tickLine={false}
              />
              <YAxis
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
              <Area
                type="monotone"
                dataKey="HUMAN"
                name="Human Users"
                stackId="1"
                stroke="var(--ltm-aqua)"
                fill="var(--ltm-aqua)"
              />
              <Area
                type="monotone"
                dataKey="AI_AGENT"
                name="AI Agents"
                stackId="1"
                stroke="var(--ltm-purple)"
                fill="var(--ltm-purple)"
              />
              <Area
                type="monotone"
                dataKey="BI_TOOL"
                name="BI Tools"
                stackId="1"
                stroke="var(--ltm-forest)"
                fill="var(--ltm-forest)"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Chart 2: Effort-Based Cost vs Info Cloud Utility Metering */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6 lg:col-span-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-charcoal">
              Effort-Based Cost vs. Utility Metering
            </h2>
            <div className="accent-line-grey mt-2" />
          </div>
          <span className="text-xs font-medium text-charcoal tabular-nums">
            Weekly Cost Comparison (USD)
          </span>
        </div>

        <div className="mt-4 h-48 w-full">
          <ResponsiveContainer width="100%" height={192} minWidth={0}>
            <BarChart data={effortVsUtility}>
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
                dataKey="effortBenchmarkUsd"
                name="Manual Effort Benchmark"
                fill="var(--ltm-lemon)"
                stroke="var(--ltm-charcoal)"
                strokeWidth={1}
              />
              <Bar
                dataKey="utilityMeteredUsd"
                name="Utility Metered Spend"
                fill="var(--ltm-forest)"
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Departmental Chargeback Ledger */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <h2 className="text-lg font-semibold text-charcoal">
          Departmental Chargeback Ledger
        </h2>
        <div className="accent-line-coral mt-2" />
        <p className="mt-2.5 text-sm text-charcoal">
          Transparent utility allocation showing metered queries, direct spend,
          most reused information product, and engineering hours saved per
          business unit.
        </p>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full border-separate border-spacing-y-1.5 text-left text-sm">
            <thead>
              <tr className="bg-charcoal text-xs font-semibold uppercase tracking-wider text-white">
                <th className="rounded-l-md px-4 py-3">Business Unit</th>
                <th className="px-4 py-3 text-right">Metered Queries</th>
                <th className="px-4 py-3 text-right">Metered Spend</th>
                <th className="px-4 py-3">Top Reused Product</th>
                <th className="rounded-r-md px-4 py-3 text-right">
                  Est. Eng. Hours Saved
                </th>
              </tr>
            </thead>
            <tbody>
              {departmentalChargeback.map((row) => (
                <tr key={row.department} className="bg-white">
                  <td className="rounded-l-md border-y border-l border-grey px-4 py-3 font-semibold text-charcoal">
                    {row.department}
                  </td>
                  <td className="border-y border-grey px-4 py-3 text-right text-charcoal tabular-nums">
                    {row.queriesCount.toLocaleString("en-US")}
                  </td>
                  <td className="border-y border-grey px-4 py-3 text-right font-semibold text-charcoal tabular-nums">
                    ${row.meteredSpendUsd.toFixed(2)}
                  </td>
                  <td className="border-y border-grey px-4 py-3 text-xs font-medium text-charcoal">
                    {row.topReusedProduct}
                  </td>
                  <td className="rounded-r-md border-y border-r border-grey px-4 py-3 text-right font-semibold text-charcoal tabular-nums">
                    {row.estimatedEngHoursSaved.toLocaleString("en-US")} hrs
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
