import { PersonaRole, type UserPersona } from "@prisma/client";
import { NextResponse } from "next/server";
import { getAdapterExecutionMode } from "@/lib/adapters/drivers";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import { resolveAuthenticatedSession } from "@/lib/auth";
import { maskSampleRows, toStringArray } from "@/lib/governance";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

async function resolveActorPersona(request: Request): Promise<{
  persona: UserPersona | null;
  dbActorId: string | null;
  authError?: NextResponse;
}> {
  const hasAuthHeader = Boolean(request.headers.get("authorization")?.trim());
  const session = await resolveAuthenticatedSession(request);

  if (hasAuthHeader && !session) {
    return {
      persona: null,
      dbActorId: null,
      authError: jsonError("Invalid Bearer authorization token.", 401),
    };
  }

  if (session) {
    const dbMatch =
      (await prisma.userPersona.findUnique({ where: { id: session.id } })) ??
      (await prisma.userPersona.findUnique({ where: { email: session.email } }));

    if (dbMatch) {
      return {
        persona: {
          ...dbMatch,
          role: session.role,
          clearanceLevel: session.clearanceLevel,
          isDataOwner: session.isDataOwner,
        },
        dbActorId: dbMatch.id,
      };
    }

    return {
      persona: {
        id: session.id,
        name: session.name,
        email: session.email,
        role: session.role,
        department: session.department,
        clearanceLevel: session.clearanceLevel,
        isDataOwner: session.isDataOwner,
        ssoSubject: session.ssoSubject,
        mfaEnabled: session.mfaEnabled,
      },
      dbActorId: null,
    };
  }

  const fallback =
    (await prisma.userPersona.findFirst({
      where: { role: PersonaRole.BUSINESS_USER, isDataOwner: false },
      orderBy: { email: "asc" },
    })) ??
    (await prisma.userPersona.findFirst({
      where: { role: PersonaRole.BUSINESS_USER },
      orderBy: { isDataOwner: "asc" },
    }));

  return {
    persona: fallback,
    dbActorId: fallback?.id ?? null,
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const requestId = getRequestId(request);

  try {
    const { slug } = await context.params;
    const actor = await resolveActorPersona(request);
    if (actor.authError) {
      return actor.authError;
    }
    if (!actor.persona) {
      return jsonError("Default persona was not found", 404);
    }

    const persona = actor.persona;

    const product = await prisma.dataProduct.findUnique({
      where: { slug },
    });
    if (!product) {
      return jsonError(`Data product "${slug}" not found`, 404);
    }

    const [adapters, contextNodes, allProductEvents] = await Promise.all([
      prisma.cloudAdapter.findMany(),
      prisma.contextNode.findMany(),
      prisma.meteringEvent.findMany({
        where: { productId: product.id },
        orderBy: { timestamp: "asc" },
        include: { consumer: true },
      }),
    ]);

    const adapterById = Object.fromEntries(adapters.map((a) => [a.id, a]));
    const contextById = Object.fromEntries(contextNodes.map((n) => [n.id, n]));

    const sourceClouds = toStringArray(product.sourceCloudIds)
      .map((id) => adapterById[id])
      .filter(Boolean)
      .map((cloud) => ({
        ...cloud,
        executionMode: getAdapterExecutionMode(cloud.provider),
        connectionMode: getAdapterExecutionMode(cloud.provider),
      }));

    const linkedContext = toStringArray(product.contextNodeIds)
      .map((id) => contextById[id])
      .filter(Boolean);

    const masking = maskSampleRows(
      product.sampleQueryResult,
      product.sensitiveColumns,
      persona.clearanceLevel,
      product.requiredClearance
    );

    if (masking.wasRedacted) {
      await prisma.$transaction((tx) =>
        appendImmutableAuditLog(tx, {
          actorId: actor.dbActorId,
          actorName: persona.name,
          personaRole: persona.role,
          eventType: "POLICY_REDACTION",
          summary: `Masked ${masking.redactedColumns.join(", ")} on ${product.slug} preview for ${persona.clearanceLevel} clearance.`,
          cloudAdapter: sourceClouds[0]?.displayName ?? "Snowflake",
          productSlug: product.slug,
          contractVersion: "v1.0",
          policyOutcome: "REDACTED_PII",
          requestId,
          metadata: {
            redactedColumns: masking.redactedColumns,
            requiredClearance: product.requiredClearance,
          },
        })
      );
    }

    const policyTranslations = linkedContext
      .filter((n) => n.type === "RULE")
      .map((rule) => ({
        ruleKey: rule.key,
        ruleTitle: rule.title,
        definition: rule.definition,
        translations: sourceClouds.map((cloud) => {
          const statusMap = (cloud.policyStatusByRule ?? {}) as Record<
            string,
            { mechanism: string; status: string }
          >;
          const mapped = statusMap[rule.key];
          return {
            cloudDisplayName: cloud.displayName,
            provider: cloud.provider,
            mechanism: mapped?.mechanism ?? "Native Policy Tag",
            status: mapped?.status ?? "IN_SYNC",
          };
        }),
      }));

    const consumerBreakdown = {
      HUMAN: 0,
      AI_AGENT: 0,
      BI_TOOL: 0,
    };
    const weeklyBuckets = new Map<
      string,
      {
        week: string;
        HUMAN: number;
        AI_AGENT: number;
        BI_TOOL: number;
        totalCostUsd: number;
      }
    >();

    for (const ev of allProductEvents) {
      consumerBreakdown[ev.consumerType] += 1;
      const d = ev.timestamp;
      const weekStart = new Date(d);
      weekStart.setUTCDate(d.getUTCDate() - d.getUTCDay());
      const key = weekStart.toISOString().slice(5, 10);
      const bucket = weeklyBuckets.get(key) ?? {
        week: key,
        HUMAN: 0,
        AI_AGENT: 0,
        BI_TOOL: 0,
        totalCostUsd: 0,
      };
      bucket[ev.consumerType] += 1;
      bucket.totalCostUsd = Number((bucket.totalCostUsd + ev.costUsd).toFixed(2));
      weeklyBuckets.set(key, bucket);
    }

    const recentEvents = [...allProductEvents].reverse().slice(0, 20);
    const weeklySeries = Array.from(weeklyBuckets.values());

    return NextResponse.json({
      product: {
        ...product,
        sourceClouds,
        linkedContext,
        sampleQueryResult: masking.rows,
        wasRedacted: masking.wasRedacted,
        redactedColumns: masking.redactedColumns,
      },
      persona,
      policyTranslations,
      meteringSummary: {
        recentEvents,
        weeklySeries,
        consumerBreakdown,
        totalEvents: allProductEvents.length,
        estimatedEngineeringSavingsUsd: product.reuseCount * 380,
      },
      consumeSnippets: {
        sql: `SELECT * FROM infocloud_certified.${product.slug} LIMIT 25;`,
        python: `from infocloud_sdk import InfoCloudClient\n\nclient = InfoCloudClient(persona="${persona.role}")\ndf = client.query("${product.slug}")`,
        restEndpoint: `/api/products/${product.slug}`,
        mcpTool: {
          name: `query_${product.slug}`,
          description: product.description,
          certified: product.status === "CERTIFIED",
        },
      },
    });
  } catch (error) {
    logError("GET /api/products/[slug] failed", error, {
      requestId,
      route: "/api/products/[slug]",
    });
    return jsonError("Failed to load product detail", 500);
  }
}
