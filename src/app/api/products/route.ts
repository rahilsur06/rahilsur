import { ProductStatus, RiskTier } from "@prisma/client";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { toStringArray } from "@/lib/governance";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search")?.trim().toLowerCase() ?? "";
    const domain = searchParams.get("domain")?.trim() ?? "";
    const cloud = searchParams.get("cloud")?.trim() ?? "";
    const riskTier = searchParams.get("riskTier")?.trim() ?? "";
    const status = searchParams.get("status")?.trim() ?? "";
    const sort = searchParams.get("sort")?.trim() ?? "most_reused";

    const [products, adapters, contextNodes] = await Promise.all([
      prisma.dataProduct.findMany({
        where: {
          ...(domain && domain !== "ALL" ? { domain } : {}),
          ...(riskTier &&
          Object.values(RiskTier).includes(riskTier as RiskTier)
            ? { riskTier: riskTier as RiskTier }
            : {}),
          ...(status &&
          Object.values(ProductStatus).includes(status as ProductStatus)
            ? { status: status as ProductStatus }
            : {}),
        },
      }),
      prisma.cloudAdapter.findMany(),
      prisma.contextNode.findMany(),
    ]);

    const adapterById = Object.fromEntries(adapters.map((a) => [a.id, a]));
    const contextById = Object.fromEntries(contextNodes.map((n) => [n.id, n]));

    let enriched = products.map((product) => {
      const sourceCloudIds = toStringArray(product.sourceCloudIds);
      const sourceClouds = sourceCloudIds
        .map((id) => adapterById[id])
        .filter(Boolean)
        .map((a) => ({
          id: a.id,
          provider: a.provider,
          displayName: a.displayName,
        }));

      const linkedContext = toStringArray(product.contextNodeIds)
        .map((id) => contextById[id])
        .filter(Boolean)
        .map((n) => ({
          id: n.id,
          key: n.key,
          title: n.title,
          type: n.type,
        }));

      return {
        ...product,
        sourceClouds,
        linkedContext,
      };
    });

    if (search) {
      enriched = enriched.filter(
        (p) =>
          p.name.toLowerCase().includes(search) ||
          p.slug.toLowerCase().includes(search) ||
          p.description.toLowerCase().includes(search) ||
          p.ownerName.toLowerCase().includes(search) ||
          p.domain.toLowerCase().includes(search)
      );
    }

    if (cloud && cloud !== "ALL") {
      enriched = enriched.filter((p) =>
        p.sourceClouds.some(
          (c) =>
            c.provider === cloud ||
            c.displayName.toLowerCase().includes(cloud.toLowerCase()) ||
            c.id === cloud
        )
      );
    }

    enriched.sort((a, b) => {
      switch (sort) {
        case "trust_score":
          return b.trustScore - a.trustScore;
        case "lowest_cost":
          return a.costPer1kQueriesUsd - b.costPer1kQueriesUsd;
        case "recently_certified":
          return (
            new Date(b.certifiedAt ?? b.createdAt).getTime() -
            new Date(a.certifiedAt ?? a.createdAt).getTime()
          );
        case "most_reused":
        default:
          return b.reuseCount - a.reuseCount;
      }
    });

    return NextResponse.json({
      products: enriched,
      total: enriched.length,
    });
  } catch (error) {
    console.error("GET /api/products failed:", error);
    return jsonError("Failed to load marketplace products", 500);
  }
}
