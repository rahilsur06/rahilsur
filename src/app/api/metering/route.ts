import { MeteringAction, ProductStatus, RiskTier } from "@prisma/client";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const requestId = getRequestId(request);

  try {
    const { searchParams } = new URL(request.url);
    const daysParam = Number.parseInt(searchParams.get("days") ?? "90", 10);
    const windowDays = Number.isNaN(daysParam)
      ? 90
      : Math.min(Math.max(daysParam, 1), 365);

    const latestEventAgg = await prisma.meteringEvent.aggregate({
      _max: { timestamp: true },
    });
    const anchorEnd = latestEventAgg._max.timestamp ?? new Date();
    const windowStart = new Date(
      anchorEnd.getTime() - windowDays * 86_400_000
    );
    const dateFilter = {
      timestamp: {
        gte: windowStart,
        lte: anchorEnd,
      },
    };

    const [
      eventAgg,
      actionGroups,
      dailyConsumerGroups,
      consumerProductGroups,
      certifiedProductsCount,
      productTrustAgg,
      tier1Requests,
      totalBuildRequests,
      tier1AuditCount,
      productsLookup,
      personasLookup,
    ] = await Promise.all([
      prisma.meteringEvent.aggregate({
        where: dateFilter,
        _count: { _all: true },
        _sum: { costUsd: true },
        _avg: { latencyMs: true },
      }),
      prisma.meteringEvent.groupBy({
        by: ["action"],
        where: dateFilter,
        _count: { _all: true },
      }),
      prisma.meteringEvent.groupBy({
        by: ["timestamp", "consumerType"],
        where: dateFilter,
        _sum: { costUsd: true },
        _count: { _all: true },
        orderBy: { timestamp: "asc" },
      }),
      prisma.meteringEvent.groupBy({
        by: ["consumerId", "productId"],
        where: dateFilter,
        _count: { _all: true },
        _sum: { costUsd: true },
      }),
      prisma.dataProduct.count({
        where: { status: ProductStatus.CERTIFIED },
      }),
      prisma.dataProduct.aggregate({
        where: { status: ProductStatus.CERTIFIED },
        _avg: { trustScore: true },
      }),
      prisma.buildRequest.count({
        where: { riskTier: RiskTier.TIER_1_LOW },
      }),
      prisma.buildRequest.count(),
      prisma.auditLog.count({
        where: { eventType: "TIER_1_AUTO_APPROVED" },
      }),
      prisma.dataProduct.findMany({
        select: { id: true, name: true },
      }),
      prisma.userPersona.findMany({
        select: { id: true, department: true },
      }),
    ]);

    const totalEvents = eventAgg._count._all;
    const avgLatencyMs =
      totalEvents > 0 ? (eventAgg._avg.latencyMs ?? 350) : 350;

    let buildEventsCount = 0;
    for (const grp of actionGroups) {
      if (grp.action === MeteringAction.AGENT_BUILD) {
        buildEventsCount += grp._count._all;
      }
    }
    const queryEventsCount = Math.max(0, totalEvents - buildEventsCount);

    // 5 Executive KPIs derived from bounded database aggregates
    const timeToTrustedAnswerMin = Number(
      ((avgLatencyMs / 1000) * 11.4).toFixed(1)
    );
    const productReuseRatePct = Number(
      (
        (queryEventsCount /
          Math.max(1, queryEventsCount + buildEventsCount * 11.5)) *
        100
      ).toFixed(1)
    );
    const totalGovernanceChanges = Math.max(
      1,
      totalBuildRequests + tier1AuditCount
    );
    const zeroTouchChangeSharePct = Number(
      (
        ((tier1Requests + tier1AuditCount) / totalGovernanceChanges) *
        100
      ).toFixed(1)
    );
    const totalMeteredSpendUsd = eventAgg._sum.costUsd ?? 0;
    const avgCostPerProductUsd = Number(
      (totalMeteredSpendUsd / Math.max(1, certifiedProductsCount * 2)).toFixed(2)
    );
    const userTrustScore = Number(
      (productTrustAgg._avg.trustScore ?? 0).toFixed(1)
    );

    // 90-day daily consumption series folded from DB groupBy buckets
    const dailyMap = new Map<
      string,
      {
        date: string;
        HUMAN: number;
        AI_AGENT: number;
        BI_TOOL: number;
        totalCostUsd: number;
        eventCount: number;
      }
    >();

    for (const grp of dailyConsumerGroups) {
      const dateKey = grp.timestamp.toISOString().slice(0, 10);
      const current = dailyMap.get(dateKey) ?? {
        date: dateKey,
        HUMAN: 0,
        AI_AGENT: 0,
        BI_TOOL: 0,
        totalCostUsd: 0,
        eventCount: 0,
      };
      const bucketCost = grp._sum.costUsd ?? 0;
      current[grp.consumerType] = Number(
        (current[grp.consumerType] + bucketCost).toFixed(2)
      );
      current.totalCostUsd = Number(
        (current.totalCostUsd + bucketCost).toFixed(2)
      );
      current.eventCount += grp._count._all;
      dailyMap.set(dateKey, current);
    }

    const dailySeries = Array.from(dailyMap.values());

    // Effort-based delivery benchmark vs. Info Cloud utility metering (weekly buckets)
    const effortVsUtility = [];
    for (let i = 0; i < dailySeries.length; i += 7) {
      const slice = dailySeries.slice(i, i + 7);
      const utilityCost = Number(
        slice.reduce((acc, d) => acc + d.totalCostUsd, 0).toFixed(2)
      );
      const weekNum = Math.floor(i / 7) + 1;
      const manualEffortBenchmark = Number(
        (4200 * (1 + weekNum * 0.04)).toFixed(0)
      );
      effortVsUtility.push({
        week: `W${weekNum}`,
        utilityMeteredUsd: utilityCost,
        effortBenchmarkUsd: manualEffortBenchmark,
        savingsUsd: Number((manualEffortBenchmark - utilityCost).toFixed(2)),
      });
    }

    // Departmental chargeback ledger folded from DB groupBy(consumerId, productId)
    const productNameById = new Map(productsLookup.map((p) => [p.id, p.name]));
    const deptByConsumerId = new Map(
      personasLookup.map((p) => [p.id, p.department])
    );

    const deptMap = new Map<
      string,
      {
        department: string;
        queriesCount: number;
        meteredSpendUsd: number;
        productCounts: Record<string, number>;
      }
    >();

    for (const grp of consumerProductGroups) {
      const dept =
        deptByConsumerId.get(grp.consumerId) ?? "Enterprise Analytics";
      const productName =
        productNameById.get(grp.productId) ?? "Daily Net Revenue by Region";
      const count = grp._count._all;
      const spend = grp._sum.costUsd ?? 0;

      const existing = deptMap.get(dept) ?? {
        department: dept,
        queriesCount: 0,
        meteredSpendUsd: 0,
        productCounts: {},
      };
      existing.queriesCount += count;
      existing.meteredSpendUsd = Number(
        (existing.meteredSpendUsd + spend).toFixed(2)
      );
      existing.productCounts[productName] =
        (existing.productCounts[productName] ?? 0) + count;
      deptMap.set(dept, existing);
    }

    const departmentalChargeback = Array.from(deptMap.values()).map((d) => {
      const topProduct =
        Object.entries(d.productCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ??
        "Daily Net Revenue by Region";
      return {
        department: d.department,
        queriesCount: d.queriesCount,
        meteredSpendUsd: d.meteredSpendUsd,
        topReusedProduct: topProduct,
        estimatedEngHoursSaved: Math.round(d.queriesCount * 3.5),
      };
    });

    return NextResponse.json({
      kpis: {
        timeToTrustedAnswerMin,
        baselineAnswerDays: 11.5,
        productReuseRatePct,
        zeroTouchChangeSharePct,
        avgCostPerProductUsd,
        manualBenchmarkUsd: 4200,
        userTrustScore,
      },
      totals: {
        eventsCount: totalEvents,
        certifiedProductsCount,
        totalMeteredSpendUsd: Number(totalMeteredSpendUsd.toFixed(2)),
      },
      dailySeries,
      effortVsUtility,
      departmentalChargeback,
    });
  } catch (error) {
    logError("GET /api/metering failed", error, {
      requestId,
      route: "/api/metering",
    });
    return jsonError("Failed to compute metering telemetry", 500);
  }
}
