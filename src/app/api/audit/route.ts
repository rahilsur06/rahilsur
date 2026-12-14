import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const requestId = getRequestId(request);

  try {
    const { searchParams } = new URL(request.url);
    const eventType = searchParams.get("eventType")?.trim() ?? "";
    const policyOutcome = searchParams.get("policyOutcome")?.trim() ?? "";
    const personaRole = searchParams.get("personaRole")?.trim() ?? "";
    const cloudAdapter = searchParams.get("cloudAdapter")?.trim() ?? "";
    const searchRaw = searchParams.get("search")?.trim() ?? "";
    const cursor = searchParams.get("cursor")?.trim() || null;

    const limitParam = Number.parseInt(searchParams.get("limit") ?? "100", 10);
    const limit = Number.isNaN(limitParam)
      ? 100
      : Math.min(Math.max(limitParam, 1), 250);

    const where: Prisma.AuditLogWhereInput = {
      ...(eventType && eventType !== "ALL" ? { eventType } : {}),
      ...(policyOutcome && policyOutcome !== "ALL" ? { policyOutcome } : {}),
      ...(personaRole && personaRole !== "ALL" ? { personaRole } : {}),
      ...(cloudAdapter && cloudAdapter !== "ALL" ? { cloudAdapter } : {}),
      ...(searchRaw
        ? {
            OR: [
              { summary: { contains: searchRaw } },
              { actorName: { contains: searchRaw } },
              { productSlug: { contains: searchRaw } },
              { eventType: { contains: searchRaw } },
            ],
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: [
          { timestamp: "desc" },
          { seqNumber: "desc" },
          { id: "desc" },
        ],
        take: limit + 1,
        ...(cursor
          ? {
              cursor: { id: cursor },
              skip: 1,
            }
          : {}),
      }),
    ]);

    const hasMore = rows.length > limit;
    const logs = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? (logs[logs.length - 1]?.id ?? null) : null;

    const response = NextResponse.json({
      logs,
      total,
      nextCursor,
    });
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    logError("GET /api/audit failed", error, {
      requestId,
      route: "/api/audit",
    });
    return jsonError("Failed to query audit ledger", 500);
  }
}
