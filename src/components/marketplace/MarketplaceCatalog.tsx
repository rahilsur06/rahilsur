"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BrandIcon } from "@/components/brand/BrandIcon";
import { formatRiskTierLabel, formatStatusLabel } from "@/lib/formatters";

type ProductSummaryDto = {
  id: string;
  slug: string;
  name: string;
  domain: string;
  description: string;
  status: string;
  riskTier: string;
  requiredClearance: string;
  ownerName: string;
  trustScore: number;
  reuseCount: number;
  monthlySubscribers: number;
  costPer1kQueriesUsd: number;
  freshnessSla: string;
  availabilitySla: string;
  sourceClouds: Array<{
    id: string;
    provider: string;
    displayName: string;
  }>;
};

const DOMAINS = [
  "ALL",
  "Finance",
  "Customer",
  "Supply Chain",
  "Risk & Compliance",
  "Marketing",
];

const CLOUDS = [
  { value: "ALL", label: "All Clouds" },
  { value: "GCP_BIGQUERY", label: "GCP BigQuery" },
  { value: "SNOWFLAKE", label: "Snowflake" },
  { value: "DATABRICKS", label: "Databricks" },
  { value: "AWS_REDSHIFT", label: "AWS Redshift" },
  { value: "AZURE_FABRIC", label: "Azure Fabric" },
];

const RISK_TIERS = [
  { value: "ALL", label: "All Risk Tiers" },
  { value: "TIER_1_LOW", label: "Tier 1 — Low Risk" },
  { value: "TIER_2_ELEVATED", label: "Tier 2 — Elevated" },
  { value: "TIER_3_REGULATORY_PII", label: "Tier 3 — Regulatory PII" },
];

const STATUSES = [
  { value: "ALL", label: "All Statuses" },
  { value: "CERTIFIED", label: "Certified" },
  { value: "PENDING_APPROVAL", label: "Pending Approval" },
  { value: "BUILDING", label: "Building" },
  { value: "DEPRECATED", label: "Deprecated" },
];

const SORT_OPTIONS = [
  { value: "most_reused", label: "Most Reused" },
  { value: "trust_score", label: "Highest Trust Score" },
  { value: "lowest_cost", label: "Lowest Cost" },
  { value: "recently_certified", label: "Recently Certified" },
];

export function MarketplaceCatalog() {
  const [search, setSearch] = useState("");
  const [domain, setDomain] = useState("ALL");
  const [cloud, setCloud] = useState("ALL");
  const [riskTier, setRiskTier] = useState("ALL");
  const [status, setStatus] = useState("ALL");
  const [sort, setSort] = useState("most_reused");
  const [viewMode, setViewMode] = useState<"table" | "grid">("table");

  const [products, setProducts] = useState<ProductSummaryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function loadProducts() {
      setLoading(true);
      setErrorMsg(null);
      try {
        const params = new URLSearchParams();
        if (search.trim()) params.set("search", search.trim());
        if (domain !== "ALL") params.set("domain", domain);
        if (cloud !== "ALL") params.set("cloud", cloud);
        if (riskTier !== "ALL") params.set("riskTier", riskTier);
        if (status !== "ALL") params.set("status", status);
        params.set("sort", sort);

        const res = await fetch(`/api/products?${params.toString()}`, {
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok) {
          setErrorMsg(data.error ?? "Failed to load catalog.");
          return;
        }
        setProducts(data.products ?? []);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setErrorMsg("Unable to fetch Marketplace products.");
        }
      } finally {
        setLoading(false);
      }
    }
    void loadProducts();
    return () => controller.abort();
  }, [search, domain, cloud, riskTier, status, sort]);

  const avgTrust =
    products.length > 0
      ? (
          products.reduce((acc, p) => acc + p.trustScore, 0) / products.length
        ).toFixed(1)
      : "0.0";

  return (
    <>
      {/* Catalog Header & KPI Strip */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
              Certified Enterprise Catalog
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-charcoal">
              Information Marketplace
            </h1>
            <div className="accent-line-coral mt-3" />
            <p className="mt-3 text-sm leading-relaxed text-charcoal">
              Browse contract-backed, metered information products governed
              across GCP BigQuery, Snowflake, Databricks, AWS Redshift, and
              Azure Fabric.
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <div className="rounded-md border border-grey px-4 py-3">
              <p className="text-xs uppercase tracking-wider text-charcoal">
                Catalog Matches
              </p>
              <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
                {products.length}
              </p>
            </div>
            <div className="rounded-md border border-grey px-4 py-3">
              <p className="text-xs uppercase tracking-wider text-charcoal">
                Mean Trust Score
              </p>
              <p className="mt-1 text-xl font-semibold text-charcoal tabular-nums">
                {avgTrust} / 100
              </p>
            </div>
          </div>
        </div>

        {/* Filter & View Bar */}
        <div className="mt-6 grid grid-cols-12 gap-3">
          <div className="relative col-span-12 lg:col-span-4">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-charcoal">
              <BrandIcon name="search" size={16} />
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, slug, domain, or owner..."
              aria-label="Search marketplace products"
              className="w-full rounded-md border border-grey bg-white py-2 pl-9 pr-3 text-sm text-charcoal placeholder:text-charcoal/60 focus:border-charcoal focus:outline-none"
            />
          </div>

          <div className="col-span-6 sm:col-span-4 lg:col-span-2">
            <select
              aria-label="Filter by domain"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className="w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
            >
              {DOMAINS.map((d) => (
                <option key={d} value={d}>
                  {d === "ALL" ? "All Domains" : d}
                </option>
              ))}
            </select>
          </div>

          <div className="col-span-6 sm:col-span-4 lg:col-span-2">
            <select
              aria-label="Filter by cloud"
              value={cloud}
              onChange={(e) => setCloud(e.target.value)}
              className="w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
            >
              {CLOUDS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="col-span-6 sm:col-span-4 lg:col-span-2">
            <select
              aria-label="Filter by risk tier"
              value={riskTier}
              onChange={(e) => setRiskTier(e.target.value)}
              className="w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
            >
              {RISK_TIERS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          <div className="col-span-6 sm:col-span-4 lg:col-span-2">
            <select
              aria-label="Filter by status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="w-full rounded-md border border-grey bg-white px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
            >
              {STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BrandIcon name="sort" size={16} />
            <label htmlFor="marketplace-sort" className="text-xs font-semibold text-charcoal">
              Sort by
            </label>
            <select
              id="marketplace-sort"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              className="rounded-md border border-grey bg-white px-2.5 py-1.5 text-xs font-medium text-charcoal focus:border-charcoal focus:outline-none"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1 rounded-md border border-grey p-1">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              aria-label="Table view"
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                viewMode === "table"
                  ? "bg-coral text-charcoal"
                  : "bg-white text-charcoal"
              }`}
            >
              <BrandIcon name="table_rows" size={16} />
              <span>Table</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              aria-label="Grid view"
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                viewMode === "grid"
                  ? "bg-coral text-charcoal"
                  : "bg-white text-charcoal"
              }`}
            >
              <BrandIcon name="grid_view" size={16} />
              <span>Grid</span>
            </button>
          </div>
        </div>
      </section>

      {/* Catalog Results */}
      <section className="col-span-12">
        {errorMsg ? (
          <div className="rounded-lg border border-charcoal bg-white p-6 text-sm text-charcoal">
            {errorMsg}
          </div>
        ) : loading ? (
          <div className="rounded-lg border border-grey bg-white p-8 text-sm text-charcoal">
            Loading governed information products...
          </div>
        ) : products.length === 0 ? (
          <div className="rounded-lg border border-grey bg-white p-8 text-sm text-charcoal">
            No information products matched your active filters.
          </div>
        ) : viewMode === "table" ? (
          <div className="rounded-lg border border-grey bg-white p-4 overflow-x-auto">
            <table className="w-full border-separate border-spacing-y-1.5 text-left text-sm">
              <thead>
                <tr className="bg-charcoal text-xs font-semibold uppercase tracking-wider text-white">
                  <th className="rounded-l-md px-3.5 py-3">Product & Slug</th>
                  <th className="px-3.5 py-3">Domain</th>
                  <th className="px-3.5 py-3">Cloud Origins</th>
                  <th className="px-3.5 py-3">Status & Risk</th>
                  <th className="px-3.5 py-3">Owner</th>
                  <th className="px-3.5 py-3 text-right">Reuse</th>
                  <th className="px-3.5 py-3 text-right">Trust</th>
                  <th className="px-3.5 py-3">SLA</th>
                  <th className="rounded-r-md px-3.5 py-3 text-right">Cost / 1k</th>
                </tr>
              </thead>
              <tbody>
                {products.map((product) => (
                  <tr key={product.id} className="bg-white transition-colors hover:bg-white">
                    <td className="rounded-l-md border-y border-l border-grey px-3.5 py-3">
                      <Link
                        href={`/marketplace/${product.slug}`}
                        className="font-semibold text-charcoal underline-offset-2 hover:underline"
                      >
                        {product.name}
                      </Link>
                      <p className="mt-0.5 text-xs text-charcoal">
                        {product.slug}
                      </p>
                    </td>
                    <td className="border-y border-grey px-3.5 py-3 text-xs font-medium text-charcoal">
                      {product.domain}
                    </td>
                    <td className="border-y border-grey px-3.5 py-3">
                      <div className="flex flex-col gap-1">
                        {product.sourceClouds.map((sc) => (
                          <span
                            key={sc.id}
                            className="inline-flex items-center gap-1.5 text-xs text-charcoal"
                          >
                            <BrandIcon name="public" size={14} />
                            <span>{sc.displayName}</span>
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="border-y border-grey px-3.5 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <span className="rounded-md bg-charcoal px-2 py-0.5 text-[11px] font-semibold uppercase text-white">
                          {formatStatusLabel(product.status)}
                        </span>
                        <span className="rounded-md border border-grey px-2 py-0.5 text-[11px] font-medium text-charcoal">
                          {formatRiskTierLabel(product.riskTier)}
                        </span>
                      </div>
                    </td>
                    <td className="border-y border-grey px-3.5 py-3 text-xs text-charcoal">
                      {product.ownerName}
                    </td>
                    <td className="border-y border-grey px-3.5 py-3 text-right text-sm font-semibold text-charcoal tabular-nums">
                      {product.reuseCount}
                    </td>
                    <td className="border-y border-grey px-3.5 py-3 text-right text-sm font-semibold text-charcoal tabular-nums">
                      {product.trustScore}
                    </td>
                    <td className="border-y border-grey px-3.5 py-3 text-xs text-charcoal tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <BrandIcon name="schedule" size={14} />
                        <span>{product.freshnessSla}</span>
                      </span>
                    </td>
                    <td className="rounded-r-md border-y border-r border-grey px-3.5 py-3 text-right text-sm font-semibold text-charcoal tabular-nums">
                      ${product.costPer1kQueriesUsd.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid grid-cols-12 gap-5">
            {products.map((product) => (
              <article
                key={product.id}
                className="col-span-12 flex flex-col justify-between rounded-lg border border-grey bg-white p-5 md:col-span-6 xl:col-span-4"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-md bg-charcoal px-2 py-0.5 text-[11px] font-semibold uppercase text-white">
                      {formatStatusLabel(product.status)}
                    </span>
                    <span className="rounded-md border border-grey px-2 py-0.5 text-[11px] font-medium text-charcoal">
                      {product.domain}
                    </span>
                  </div>

                  <Link
                    href={`/marketplace/${product.slug}`}
                    className="mt-3 block text-base font-semibold text-charcoal hover:underline"
                  >
                    {product.name}
                  </Link>
                  <p className="mt-0.5 text-xs text-charcoal">{product.slug}</p>
                  <div className="accent-line-coral mt-3" />

                  <p className="mt-3 text-xs leading-relaxed text-charcoal">
                    {product.description}
                  </p>

                  <div className="mt-4 flex flex-wrap gap-3 text-xs text-charcoal">
                    {product.sourceClouds.map((sc) => (
                      <span
                        key={sc.id}
                        className="inline-flex items-center gap-1 font-medium"
                      >
                        <BrandIcon name="public" size={14} />
                        <span>{sc.displayName}</span>
                      </span>
                    ))}
                  </div>
                </div>

                <div className="mt-5">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-md border border-grey p-2.5">
                      <p className="text-[11px] text-charcoal">Trust</p>
                      <p className="mt-0.5 text-sm font-semibold text-charcoal tabular-nums">
                        {product.trustScore}
                      </p>
                    </div>
                    <div className="rounded-md border border-grey p-2.5">
                      <p className="text-[11px] text-charcoal">Reuse</p>
                      <p className="mt-0.5 text-sm font-semibold text-charcoal tabular-nums">
                        {product.reuseCount}
                      </p>
                    </div>
                    <div className="rounded-md border border-grey p-2.5">
                      <p className="text-[11px] text-charcoal">Cost / 1k</p>
                      <p className="mt-0.5 text-sm font-semibold text-charcoal tabular-nums">
                        ${product.costPer1kQueriesUsd.toFixed(2)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-xs text-charcoal tabular-nums">
                      <BrandIcon name="schedule" size={14} />
                      <span>{product.freshnessSla} SLA</span>
                    </span>
                    <Link
                      href={`/marketplace/${product.slug}`}
                      className="inline-flex items-center gap-1.5 rounded-md bg-coral px-3 py-1.5 text-xs font-semibold text-charcoal transition-opacity hover:opacity-90"
                    >
                      <span>Inspect</span>
                      <BrandIcon name="arrow_forward" size={14} />
                    </Link>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
