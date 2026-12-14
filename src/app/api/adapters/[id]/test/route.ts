import { AdapterStatus, PersonaRole } from "@prisma/client";
import { NextResponse } from "next/server";
import { getCloudDriver } from "@/lib/adapters/drivers";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import { requireRoleSession, resolveAuthenticatedSession } from "@/lib/auth";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(request);

  try {
    const { id } = await context.params;
    const auth = await requireRoleSession(request, [PersonaRole.DATA_ENGINEER]);
    if (auth.response) {
      if (auth.response.status === 403) {
        const deniedSession = await resolveAuthenticatedSession(request);
        if (deniedSession) {
          const dbActor = await prisma.userPersona.findUnique({
            where: { id: deniedSession.id },
            select: { id: true },
          });
          await prisma.$transaction((tx) =>
            appendImmutableAuditLog(tx, {
              actorId: dbActor?.id ?? null,
              actorName: deniedSession.name,
              personaRole: deniedSession.role,
              eventType: "GUARDRAIL_RBAC_DENIED",
              summary: `Blocked adapter connection test by ${deniedSession.name} (${deniedSession.role}); DATA_ENGINEER role required.`,
              policyOutcome: "DENIED_RBAC",
              requestId,
              metadata: {
                route: "/api/adapters/[id]/test",
                adapterId: id,
                requiredRole: PersonaRole.DATA_ENGINEER,
              },
            })
          );
        }
      }
      return auth.response;
    }

    const adapter = await prisma.cloudAdapter.findUnique({ where: { id } });
    if (!adapter) {
      return jsonError(`Cloud adapter "${id}" not found`, 404);
    }

    const driver = getCloudDriver(adapter.provider);
    const result = await driver.testConnection(adapter.region);

    const dbActor = await prisma.userPersona.findUnique({
      where: { id: auth.session.id },
      select: { id: true },
    });

    const updated = await prisma.$transaction(async (tx) => {
      const nextStatus = result.connected
        ? adapter.policyDriftCount > 0
          ? AdapterStatus.POLICY_SYNCING
          : AdapterStatus.CONNECTED
        : AdapterStatus.DEGRADED;

      const updatedAdapter = await tx.cloudAdapter.update({
        where: { id: adapter.id },
        data: {
          connectionMode: result.executionMode,
          avgLatencyMs: result.latencyMs,
          status: nextStatus,
          lastSyncedAt: new Date(),
        },
      });

      await appendImmutableAuditLog(tx, {
        actorId: dbActor?.id ?? null,
        actorName: auth.session.name,
        personaRole: auth.session.role,
        eventType: "ADAPTER_CONNECTION_TESTED",
        summary: `Tested connection for ${adapter.displayName} (${adapter.region}) in ${result.executionMode} mode: ${result.connected ? "connected" : "failed"} (${result.latencyMs}ms).`,
        cloudAdapter: adapter.displayName,
        policyOutcome: result.connected ? "ALLOWED" : "FAILED",
        requestId,
        metadata: {
          adapterId: adapter.id,
          provider: adapter.provider,
          executionMode: result.executionMode,
          connected: result.connected,
          latencyMs: result.latencyMs,
          endpoint: result.endpoint,
          zeroDataMovedGb: result.zeroDataMovedGb,
        },
      });

      return updatedAdapter;
    });

    return NextResponse.json({
      result,
      adapter: {
        ...updated,
        executionMode: result.executionMode,
        connectionMode: result.executionMode,
      },
    });
  } catch (error) {
    logError("POST /api/adapters/[id]/test failed", error, {
      requestId,
      route: "/api/adapters/[id]/test",
    });
    return jsonError("Failed to test cloud adapter connection", 500);
  }
}
