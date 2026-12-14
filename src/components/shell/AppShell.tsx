"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { BrandIcon } from "@/components/brand/BrandIcon";
import { LtmLogo } from "@/components/brand/LtmLogo";
import { SESSION_CHANGED_EVENT } from "@/components/shell/PersonaContext";
import { PersonaSwitcher } from "@/components/shell/PersonaSwitcher";
import { BRAND_CONFIG } from "@/config/brand";

export const SUPERVISION_CHANGED_EVENT = "info-cloud-supervision-changed";
export const ADAPTERS_CHANGED_EVENT = "info-cloud-adapters-changed";

const HEALTH_POLL_INTERVAL_MS = 30_000;

type ControlPlaneHealthState = "checking" | "healthy" | "unhealthy";

type AppShellProps = {
  children: ReactNode;
  lightLogoSrc: string | null;
};

export function AppShell({ children, lightLogoSrc }: AppShellProps) {
  const pathname = usePathname();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [pendingSupervisionCount, setPendingSupervisionCount] = useState<
    number | null
  >(null);
  const [connectedCloudsCount, setConnectedCloudsCount] = useState<number>(5);
  const [healthState, setHealthState] =
    useState<ControlPlaneHealthState>("checking");
  const [dbLatencyMs, setDbLatencyMs] = useState<number | null>(null);

  useEffect(() => {
    let active = true;

    async function fetchShellTelemetry() {
      try {
        const [reqRes, adapterRes, healthRes] = await Promise.all([
          fetch("/api/build-requests?filter=needs_signoff", {
            cache: "no-store",
          }),
          fetch("/api/adapters", { cache: "no-store" }),
          fetch("/api/health", { cache: "no-store" }),
        ]);

        if (reqRes.ok) {
          const reqData = await reqRes.json();
          if (active && typeof reqData.pendingCount === "number") {
            setPendingSupervisionCount(reqData.pendingCount);
          }
        }
        if (adapterRes.ok) {
          const adapterData = await adapterRes.json();
          if (active && Array.isArray(adapterData.adapters)) {
            setConnectedCloudsCount(adapterData.adapters.length);
          }
        }

        const healthData = (await healthRes.json().catch(() => null)) as {
          status?: string;
          database?: { latencyMs?: number };
          adapters?: { count?: number };
        } | null;

        if (active) {
          if (healthRes.ok && healthData?.status === "healthy") {
            setHealthState("healthy");
          } else {
            setHealthState("unhealthy");
          }
          if (typeof healthData?.database?.latencyMs === "number") {
            setDbLatencyMs(healthData.database.latencyMs);
          }
          if (
            !adapterRes.ok &&
            typeof healthData?.adapters?.count === "number"
          ) {
            setConnectedCloudsCount(healthData.adapters.count);
          }
        }
      } catch {
        if (active) {
          setHealthState("unhealthy");
        }
      }
    }

    void fetchShellTelemetry();
    const intervalId = window.setInterval(() => {
      void fetchShellTelemetry();
    }, HEALTH_POLL_INTERVAL_MS);

    const handleSync = () => {
      void fetchShellTelemetry();
    };
    window.addEventListener(SUPERVISION_CHANGED_EVENT, handleSync);
    window.addEventListener(ADAPTERS_CHANGED_EVENT, handleSync);
    window.addEventListener(SESSION_CHANGED_EVENT, handleSync);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener(SUPERVISION_CHANGED_EVENT, handleSync);
      window.removeEventListener(ADAPTERS_CHANGED_EVENT, handleSync);
      window.removeEventListener(SESSION_CHANGED_EVENT, handleSync);
    };
  }, [pathname]);

  const isRouteActive = (itemHref: string) => {
    if (itemHref === "/") return pathname === "/";
    if (itemHref === "/context") {
      return pathname === "/context" || pathname.startsWith("/context-graph");
    }
    return pathname.startsWith(itemHref);
  };

  const activeNavItem =
    BRAND_CONFIG.navigation.find((item) => isRouteActive(item.href)) ??
    BRAND_CONFIG.navigation[0];

  const sidebarSpanClass = sidebarCollapsed
    ? "lg:col-span-1"
    : "lg:col-span-3 xl:col-span-2";
  const workspaceSpanClass = sidebarCollapsed
    ? "lg:col-span-11"
    : "lg:col-span-9 xl:col-span-10";

  const healthLabel =
    healthState === "unhealthy"
      ? "Control Plane Degraded"
      : healthState === "healthy"
        ? "Control Plane Healthy"
        : "Checking Control Plane";

  return (
    <div className="min-h-screen bg-white text-charcoal lg:grid lg:grid-cols-12">
      {mobileMenuOpen ? (
        <div
          aria-hidden="true"
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-40 bg-charcoal/50 lg:hidden"
        />
      ) : null}

      <aside
        aria-label="Primary Navigation"
        className={`${
          mobileMenuOpen ? "fixed inset-y-0 left-0 z-50 flex w-72" : "hidden"
        } flex-col justify-between bg-charcoal text-white lg:static lg:flex lg:w-auto ${sidebarSpanClass}`}
      >
        <div className="flex flex-col p-3">
          <div
            className={`flex items-center ${
              sidebarCollapsed ? "justify-center" : "justify-between"
            } gap-2`}
          >
            <Link
              href="/"
              onClick={() => setMobileMenuOpen(false)}
              className="flex items-center gap-3 focus:outline-none"
            >
              <LtmLogo
                variant="light"
                compact={sidebarCollapsed}
                assetSrc={lightLogoSrc}
              />
            </Link>

            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="rounded-md p-1.5 text-white hover:bg-white/10 lg:hidden"
            >
              <BrandIcon name="close" size={18} />
            </button>
          </div>

          {!sidebarCollapsed ? (
            <div className="mt-5 px-1">
              <p className="text-base font-semibold tracking-tight text-white">
                {BRAND_CONFIG.productName}
              </p>
              <p className="mt-0.5 text-xs text-grey">
                {BRAND_CONFIG.controlPlaneLabel}
              </p>
              <div className="accent-line-coral mt-3" />
            </div>
          ) : (
            <div className="mx-auto mt-4">
              <div className="accent-line-coral !w-6" />
            </div>
          )}

          <nav className="mt-6 flex flex-col gap-1.5">
            {BRAND_CONFIG.navigation.map((item) => {
              const isActive = isRouteActive(item.href);
              const showBadge =
                item.id === "supervision" &&
                pendingSupervisionCount !== null &&
                pendingSupervisionCount > 0;

              return (
                <Link
                  key={item.id}
                  href={item.href}
                  title={sidebarCollapsed ? item.label : undefined}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`group flex items-center ${
                    sidebarCollapsed
                      ? "justify-center px-2"
                      : "justify-between px-2.5"
                  } gap-2 rounded-md py-2.5 text-[13px] transition-colors ${
                    isActive
                      ? "bg-coral font-semibold text-charcoal"
                      : "text-white hover:bg-white/10"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <BrandIcon name={item.icon} size={18} />
                    {!sidebarCollapsed ? (
                      <span className="truncate">{item.label}</span>
                    ) : null}
                  </span>
                  {showBadge && !sidebarCollapsed ? (
                    <span
                      aria-label={`${pendingSupervisionCount} pending supervision requests`}
                      className={`inline-flex min-w-[20px] items-center justify-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                        isActive
                          ? "bg-charcoal text-white"
                          : "bg-white text-charcoal"
                      }`}
                    >
                      {pendingSupervisionCount}
                    </span>
                  ) : null}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex flex-col gap-3 p-3">
          {!sidebarCollapsed ? (
            <div className="rounded-lg border border-grey/30 px-3 py-3">
              <p className="text-xs font-medium text-white">
                {BRAND_CONFIG.productSubtitle}
              </p>
              <p className="mt-1 text-xs text-grey tabular-nums">
                {connectedCloudsCount} Cloud Adapters Ready
              </p>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => setSidebarCollapsed((prev) => !prev)}
            aria-label={
              sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"
            }
            className={`hidden items-center ${
              sidebarCollapsed ? "justify-center" : "justify-between"
            } gap-2 rounded-md border border-grey/40 px-3 py-2 text-xs text-white transition-colors hover:border-white lg:flex`}
          >
            {!sidebarCollapsed ? <span>Collapse Rail</span> : null}
            <BrandIcon
              name={sidebarCollapsed ? "chevron_right" : "chevron_left"}
              size={18}
            />
          </button>
        </div>
      </aside>

      <div className={`flex min-h-screen flex-col bg-white ${workspaceSpanClass}`}>
        <header className="bg-white px-6 py-4 lg:px-8">
          <div className="grid grid-cols-12 items-center gap-4">
            <div className="col-span-12 flex items-center gap-3 md:col-span-4">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                className="inline-flex items-center justify-center rounded-md border border-grey bg-white p-2 text-charcoal lg:hidden"
              >
                <BrandIcon name="menu" size={18} />
              </button>

              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-charcoal">
                  {BRAND_CONFIG.productName}
                </p>
                <p className="text-lg font-semibold tracking-tight text-charcoal">
                  {activeNavItem.label}
                </p>
              </div>
            </div>

            <div className="col-span-12 flex flex-wrap items-center justify-start gap-2.5 md:col-span-8 md:justify-end">
              <div
                className={`flex items-center gap-2 rounded-md border bg-white px-2.5 py-2 text-xs font-medium text-charcoal ${
                  healthState === "unhealthy" ? "border-charcoal" : "border-grey"
                }`}
              >
                <BrandIcon
                  name={healthState === "unhealthy" ? "cloud_off" : "cloud_done"}
                  size={16}
                />
                <span className="tabular-nums">
                  {connectedCloudsCount} Clouds · {healthLabel}
                  {dbLatencyMs !== null ? ` (${Math.round(dbLatencyMs)}ms)` : ""}
                </span>
              </div>

              <PersonaSwitcher />
            </div>
          </div>
          <div className="accent-line-grey mt-4" />
        </header>

        <main className="flex-1 px-6 py-4 lg:px-8">
          <div className="grid grid-cols-12 gap-6">{children}</div>
        </main>

        <footer className="bg-white px-6 py-5 lg:px-8">
          <div className="grid grid-cols-12 items-end gap-4">
            <div className="col-span-12 sm:col-span-6">
              <div className="accent-line-coral mb-3" />
              <p className="text-sm font-medium text-charcoal">
                {BRAND_CONFIG.tagline}
              </p>
            </div>
            <div className="col-span-12 sm:col-span-6 sm:text-right">
              <div className="accent-line-grey mb-3 sm:ml-auto" />
              <p className="text-sm font-semibold text-lt-blue">
                {BRAND_CONFIG.endorsement}
              </p>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
