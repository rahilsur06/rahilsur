import {
  AdapterStatus,
  PersonaRole,
  PolicyFederationMode,
} from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCloudDriver } from "@/lib/adapters/drivers";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import { requireRoleSession, resolveAuthenticatedSession } from "@/lib/auth";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const RemediateSchema = z.object({
  ruleKey: z.string().trim().optional(),
  personaId: z.string().trim().optional(),
});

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
              summary: `Blocked policy drift remediation by ${deniedSession.name} (${deniedSession.role}); DATA_ENGINEER role required.`,
              policyOutcome: "DENIED_RBAC",
              requestId,
              metadata: {
                route: "/api/adapters/[id]/remediate",
                adapterId: id,
                requiredRole: PersonaRole.DATA_ENGINEER,
              },
            })
          );
        }
      }
      return auth.response;
    }

    const rawBody = await request.json().catch(() => ({}));
    const parsed = RemediateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError("Invalid remediation payload", 400, parsed.error.flatten());
    }

    const { ruleKey } = parsed.data;
    const adapter = await prisma.cloudAdapter.findUnique({ where: { id } });
    if (!adapter) {
      return jsonError(`Cloud adapter "${id}" not found`, 404);
    }

    const driver = getCloudDriver(adapter.provider);
    const executionMode = driver.getExecutionMode();

    const statusMap = {
      ...((adapter.policyStatusByRule ?? {}) as Record<
        string,
        { mechanism: string; status: string }
      >),
    };

    const targetRuleKeys = Object.keys(statusMap).filter(
      (key) => !ruleKey || ruleKey === key
    );
    const remediatedRules: string[] = [];
    const pushResults = [];

    for (const key of targetRuleKeys) {
      const entry = statusMap[key];
      const pushResult = await driver.pushPolicy({
        ruleKey: key,
        ruleTitle: key,
        expectedMechanism: entry?.mechanism,
      });
      pushResults.push(pushResult);

      if (entry?.status === "DRIFT_DETECTED" && pushResult.status === "IN_SYNC") {
        remediatedRules.push(key);
      }

      statusMap[key] = {
        mechanism: pushResult.nativeMechanism || entry.mechanism,
        status: pushResult.status === "IN_SYNC" ? "IN_SYNC" : "DRIFT_DETECTED",
      };
    }

    const driftCheck = await driver.checkPolicyDrift(
      Object.keys(statusMap).map((key) => ({ ruleKey: key })),
      statusMap
    );
    const remainingDriftCount = driftCheck.driftCount;

    const dbActor = await prisma.userPersona.findUnique({
      where: { id: auth.session.id },
      select: { id: true },
    });

    const updated = await prisma.$transaction(async (tx) => {
      const updatedAdapter = await tx.cloudAdapter.update({
        where: { id },
        data: {
          policyStatusByRule: statusMap,
          policyDriftCount: remainingDriftCount,
          connectionMode: executionMode,
          status:
            remainingDriftCount === 0
              ? AdapterStatus.CONNECTED
              : AdapterStatus.POLICY_SYNCING,
          policyFederationMode:
            remainingDriftCount === 0
              ? PolicyFederationMode.ENFORCED
              : adapter.policyFederationMode,
          lastSyncedAt: new Date(),
        },
      });

      await appendImmutableAuditLog(tx, {
        actorId: dbActor?.id ?? null,
        actorName: auth.session.name,
        personaRole: auth.session.role,
        eventType: "POLICY_DRIFT_REMEDIATED",
        summary: `Auto-remediated policy drift on ${adapter.displayName} [${executionMode}] (${
          remediatedRules.length > 0 ? remediatedRules.join(", ") : "all rules"
        }) back to IN_SYNC.`,
        cloudAdapter: adapter.displayName,
        policyOutcome: remainingDriftCount === 0 ? "REMEDIATED" : "PARTIAL_DRIFT",
        requestId,
        metadata: {
          remediatedRules,
          remainingDriftCount,
          executionMode,
        },
      });

      return updatedAdapter;
    });

    return NextResponse.json({
      remediated: remainingDriftCount === 0,
      remediatedRules,
      pushResults,
      driftCheck,
      adapter: {
        ...updated,
        executionMode,
        connectionMode: executionMode,
      },
    });
  } catch (error) {
    logError("POST /api/adapters/[id]/remediate failed", error, {
      requestId,
      route: "/api/adapters/[id]/remediate",
    });
    return jsonError("Failed to remediate cloud policy drift", 500);
  }
}
