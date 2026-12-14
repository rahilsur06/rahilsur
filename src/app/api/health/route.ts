import { NextResponse } from "next/server";
import { getAuthModeInfo } from "@/lib/auth";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  const startedAt = performance.now();
  const authMode = getAuthModeInfo();

  try {
    await prisma.$queryRaw`SELECT 1`;
    const dbLatencyMs = Math.max(
      0,
      Math.round((performance.now() - startedAt) * 100) / 100
    );
    const adapterCount = await prisma.cloudAdapter.count();

    const response = NextResponse.json(
      {
        status: "healthy",
        service: "info-cloud-control-plane",
        timestamp: new Date().toISOString(),
        database: {
          status: "connected",
          latencyMs: dbLatencyMs,
        },
        adapters: {
          count: adapterCount,
        },
        authMode: {
          mode: authMode.mode,
          oidcConfigured: authMode.oidcConfigured,
          agentApiKeyConfigured: authMode.agentApiKeyConfigured,
          usingFallbackSessionSecret: authMode.usingFallbackSessionSecret,
        },
        requestId,
      },
      { status: 200 }
    );
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    const dbLatencyMs = Math.max(
      0,
      Math.round((performance.now() - startedAt) * 100) / 100
    );
    logError("GET /api/health probe failed", error, {
      requestId,
      route: "/api/health",
      dbLatencyMs,
    });

    const response = NextResponse.json(
      {
        status: "unhealthy",
        service: "info-cloud-control-plane",
        timestamp: new Date().toISOString(),
        database: {
          status: "disconnected",
          latencyMs: dbLatencyMs,
        },
        adapters: {
          count: 0,
        },
        authMode: {
          mode: authMode.mode,
          oidcConfigured: authMode.oidcConfigured,
          agentApiKeyConfigured: authMode.agentApiKeyConfigured,
          usingFallbackSessionSecret: authMode.usingFallbackSessionSecret,
        },
        requestId,
      },
      { status: 503 }
    );
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  }
}
