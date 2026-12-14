import {
  AdapterStatus,
  CloudProvider,
  ContextNodeType,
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
import { describeSecretRef } from "@/lib/secrets";

const SAFE_SECRET_REF_PATTERN = /^(vault|gcp-sm|aws-sm|env):\/\/[A-Za-z0-9_./-]+(?:#[A-Za-z0-9_.-]+)?$/;

const ConnectAdapterSchema = z.object({
  provider: z.nativeEnum(CloudProvider),
  displayName: z.string().trim().min(2),
  region: z.string().trim().min(2),
  nativeAgentName: z.string().trim().min(2),
  policyFederationMode: z
    .nativeEnum(PolicyFederationMode)
    .optional()
    .default(PolicyFederationMode.ENFORCED),
  authMethod: z.string().trim().min(2).max(64).optional(),
  secretRef: z.string().trim().max(256).optional(),
  personaId: z.string().trim().optional(),
});

export async function GET(request: Request) {
  const requestId = getRequestId(request);

  try {
    const [adapters, ruleNodes] = await Promise.all([
      prisma.cloudAdapter.findMany({
        orderBy: { displayName: "asc" },
      }),
      prisma.contextNode.findMany({
        where: { type: ContextNodeType.RULE },
        orderBy: { title: "asc" },
      }),
    ]);

    const expectedRules = ruleNodes.map((r) => ({
      ruleKey: r.key,
      ruleTitle: r.title,
    }));

    const adapterWithDrivers = await Promise.all(
      adapters.map(async (adapter) => {
        const driver = getCloudDriver(adapter.provider);
        const executionMode = driver.getExecutionMode();
        const diagnostics = driver.getCredentialDiagnostics();
        const statusMap = (adapter.policyStatusByRule ?? {}) as Record<
          string,
          { mechanism: string; status: string }
        >;
        const driftCheck = await driver.checkPolicyDrift(
          expectedRules,
          statusMap
        );

        return {
          adapter: {
            ...adapter,
            connectionMode: executionMode,
            executionMode,
            sqlDialect: driver.sqlDialect,
            endpointHost: diagnostics.endpointHost,
            secretRefInfo: adapter.secretRef
              ? describeSecretRef(adapter.secretRef)
              : null,
            driftCheck: {
              overallStatus: driftCheck.overallStatus,
              driftCount: driftCheck.driftCount,
              checkedAt: driftCheck.checkedAt,
              message: driftCheck.message,
            },
          },
          driftByRule: new Map(
            driftCheck.rules.map((item) => [item.ruleKey, item])
          ),
        };
      })
    );

    const enrichedAdapters = adapterWithDrivers.map((entry) => entry.adapter);

    const policyMatrix = ruleNodes.map((rule) => ({
      ruleKey: rule.key,
      ruleTitle: rule.title,
      definition: rule.definition,
      clouds: adapterWithDrivers.map(({ adapter, driftByRule }) => {
        const statusMap = (adapter.policyStatusByRule ?? {}) as Record<
          string,
          { mechanism: string; status: string }
        >;
        const entry = statusMap[rule.key];
        const driftItem = driftByRule.get(rule.key);
        return {
          adapterId: adapter.id,
          provider: adapter.provider,
          displayName: adapter.displayName,
          executionMode: adapter.executionMode,
          mechanism:
            entry?.mechanism ??
            driftItem?.nativeMechanism ??
            `${adapter.displayName} Native Policy`,
          status: entry?.status ?? driftItem?.status ?? "IN_SYNC",
          ...(driftItem?.remediationSql
            ? { remediationSql: driftItem.remediationSql }
            : {}),
        };
      }),
    }));

    return NextResponse.json({
      adapters: enrichedAdapters,
      policyMatrix,
      zeroDataMovedTotalGb: enrichedAdapters.reduce(
        (acc, a) => acc + a.zeroDataMovedGb,
        0
      ),
      totalDriftCount: enrichedAdapters.reduce(
        (acc, a) => acc + a.policyDriftCount,
        0
      ),
    });
  } catch (error) {
    logError("GET /api/adapters failed", error, {
      requestId,
      route: "/api/adapters",
    });
    return jsonError("Failed to load cloud adapters", 500);
  }
}

export async function POST(request: Request) {
  const requestId = getRequestId(request);

  try {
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
              summary: `Blocked cloud adapter creation by ${deniedSession.name} (${deniedSession.role}); DATA_ENGINEER role required.`,
              policyOutcome: "DENIED_RBAC",
              requestId,
              metadata: {
                route: "/api/adapters",
                requiredRole: PersonaRole.DATA_ENGINEER,
              },
            })
          );
        }
      }
      return auth.response;
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = ConnectAdapterSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError("Invalid cloud adapter payload", 400, parsed.error.flatten());
    }

    const {
      provider,
      displayName,
      region,
      nativeAgentName,
      policyFederationMode,
      authMethod,
      secretRef,
    } = parsed.data;

    const existing = await prisma.cloudAdapter.findFirst({
      where: { displayName },
    });
    if (existing) {
      return jsonError(
        `Cloud adapter "${displayName}" is already connected.`,
        409
      );
    }

    const driver = getCloudDriver(provider);
    const executionMode = driver.getExecutionMode();
    const connectionTest = await driver.testConnection(region);

    const ruleNodes = await prisma.contextNode.findMany({
      where: { type: ContextNodeType.RULE },
    });
    const ruleKeys =
      ruleNodes.length > 0
        ? ruleNodes.map((r) => ({ ruleKey: r.key, ruleTitle: r.title }))
        : [
            { ruleKey: "rule.gdpr_eu_pii_masking", ruleTitle: "GDPR EU PII Masking" },
            { ruleKey: "rule.sox_financial_signoff", ruleTitle: "SOX Financial Sign-Off" },
            { ruleKey: "rule.pci_dss_card_redaction", ruleTitle: "PCI-DSS Card Redaction" },
            { ruleKey: "rule.cross_border_residency", ruleTitle: "Cross-Border Residency" },
          ];

    const pushedPolicies = await Promise.all(
      ruleKeys.map((rule) => driver.pushPolicy(rule))
    );

    const policyStatusByRule: Record<
      string,
      { mechanism: string; status: string }
    > = {};
    let driftCount = 0;

    for (const pushed of pushedPolicies) {
      const ruleStatus =
        pushed.status === "IN_SYNC" ? "IN_SYNC" : "DRIFT_DETECTED";
      if (ruleStatus === "DRIFT_DETECTED") {
        driftCount += 1;
      }
      policyStatusByRule[pushed.ruleKey] = {
        mechanism: pushed.nativeMechanism,
        status: ruleStatus,
      };
    }

    const safeSecretRef =
      secretRef && SAFE_SECRET_REF_PATTERN.test(secretRef)
        ? secretRef
        : `vault://meridian/prod/adapters/${provider.toLowerCase().replace(/_/g, "-")}`;

    const dbActor = await prisma.userPersona.findUnique({
      where: { id: auth.session.id },
      select: { id: true },
    });

    const adapter = await prisma.$transaction(async (tx) => {
      const createdAdapter = await tx.cloudAdapter.create({
        data: {
          provider,
          displayName,
          region,
          nativeAgentName,
          status: connectionTest.connected
            ? driftCount > 0
              ? AdapterStatus.POLICY_SYNCING
              : AdapterStatus.CONNECTED
            : AdapterStatus.DEGRADED,
          policyFederationMode,
          authMethod: authMethod ?? "OIDC_WORKLOAD_IDENTITY",
          secretRef: safeSecretRef,
          connectionMode: executionMode,
          activeProductsCount: 0,
          avgLatencyMs: connectionTest.latencyMs,
          zeroDataMovedGb: 0,
          policyDriftCount: driftCount,
          policyStatusByRule,
        },
      });

      await appendImmutableAuditLog(tx, {
        actorId: dbActor?.id ?? null,
        actorName: auth.session.name,
        personaRole: auth.session.role,
        eventType: "ADAPTER_CONNECTED",
        summary: `Connected ${displayName} (${region}) via ${nativeAgentName} [${executionMode}] with federated policies in ${policyFederationMode} mode.`,
        cloudAdapter: displayName,
        policyOutcome: "ALLOWED",
        requestId,
        metadata: {
          adapterId: createdAdapter.id,
          provider,
          executionMode,
          secretRef: safeSecretRef,
          pushedPolicyCount: pushedPolicies.length,
        },
      });

      return createdAdapter;
    });

    return NextResponse.json(
      {
        adapter: {
          ...adapter,
          executionMode,
          connectionMode: executionMode,
          sqlDialect: driver.sqlDialect,
          secretRefInfo: describeSecretRef(safeSecretRef),
        },
        connectionTest,
      },
      { status: 201 }
    );
  } catch (error) {
    logError("POST /api/adapters failed", error, {
      requestId,
      route: "/api/adapters",
    });
    return jsonError("Failed to connect cloud adapter", 500);
  }
}
