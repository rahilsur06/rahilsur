import {
  BuildRequestStatus,
  ClearanceLevel,
  ConsumerType,
  MeteringAction,
  PersonaRole,
  Prisma,
  ProductStatus,
  ResolutionPath,
  RiskTier,
  type UserPersona,
} from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCloudDriver } from "@/lib/adapters/drivers";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import { resolveAuthenticatedSession } from "@/lib/auth";
import {
  analyzePromptWithSemanticEngine,
  buildBlueprintSqlAndChecks,
  matchContextNodesForPrompt,
  slugifyProductName,
} from "@/lib/governance";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const CreateBuildRequestSchema = z.object({
  prompt: z.string().trim().min(5, "Prompt must be at least 5 characters"),
  personaId: z.string().trim().optional(),
  targetCloudId: z.string().trim().optional(),
  proposedName: z.string().trim().optional(),
  proposedDomain: z.string().trim().optional(),
  justification: z.string().trim().optional(),
});

async function resolveActorForBuildRequest(request: Request): Promise<{
  persona: UserPersona | null;
  authError?: NextResponse;
}> {
  const hasAuthHeader = Boolean(request.headers.get("authorization")?.trim());
  const session = await resolveAuthenticatedSession(request);

  if (hasAuthHeader && !session) {
    return {
      persona: null,
      authError: jsonError("Invalid Bearer authorization token.", 401),
    };
  }

  if (session) {
    const dbMatch =
      (await prisma.userPersona.findUnique({ where: { id: session.id } })) ??
      (await prisma.userPersona.findUnique({ where: { email: session.email } })) ??
      (await prisma.userPersona.findFirst({
        where: { role: session.role, isDataOwner: session.isDataOwner },
      }));
    return { persona: dbMatch };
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

  return { persona: fallback };
}

export async function GET(request: Request) {
  const requestId = getRequestId(request);

  try {
    const { searchParams } = new URL(request.url);
    const filter = searchParams.get("filter")?.trim() ?? "all";

    let where: Prisma.BuildRequestWhereInput | undefined;
    switch (filter) {
      case "needs_signoff":
        where = {
          status: {
            in: [
              BuildRequestStatus.AWAITING_ENGINEER,
              BuildRequestStatus.AWAITING_DUAL_SIGNOFF,
              BuildRequestStatus.AWAITING_POST_AUDIT,
              BuildRequestStatus.REVISION_REQUESTED,
            ],
          },
        };
        break;
      case "tier_3":
        where = { riskTier: RiskTier.TIER_3_REGULATORY_PII };
        break;
      case "tier_1_post_audit":
        where = {
          riskTier: RiskTier.TIER_1_LOW,
          status: BuildRequestStatus.AWAITING_POST_AUDIT,
        };
        break;
      case "building":
        where = {
          status: {
            in: [
              BuildRequestStatus.PARSING_CONTEXT,
              BuildRequestStatus.AGENT_BUILDING,
              BuildRequestStatus.REVISION_REQUESTED,
            ],
          },
        };
        break;
      case "completed":
        where = {
          status: {
            in: [
              BuildRequestStatus.APPROVED_PUBLISHED,
              BuildRequestStatus.REJECTED,
            ],
          },
        };
        break;
      case "all":
      default:
        where = undefined;
    }

    const [buildRequests, pendingCount] = await Promise.all([
      prisma.buildRequest.findMany({
        where,
        include: {
          requester: true,
          targetCloud: true,
          matchedProduct: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.buildRequest.count({
        where: {
          status: {
            in: [
              BuildRequestStatus.AWAITING_POST_AUDIT,
              BuildRequestStatus.AWAITING_ENGINEER,
              BuildRequestStatus.AWAITING_DUAL_SIGNOFF,
              BuildRequestStatus.REVISION_REQUESTED,
            ],
          },
        },
      }),
    ]);

    return NextResponse.json({
      buildRequests,
      pendingCount,
    });
  } catch (error) {
    logError("GET /api/build-requests failed", error, {
      requestId,
      route: "/api/build-requests",
    });
    return jsonError("Failed to load build requests", 500);
  }
}

export async function POST(request: Request) {
  const requestId = getRequestId(request);

  try {
    const rawBody = await request.json().catch(() => null);
    const parsed = CreateBuildRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        "Invalid build request payload",
        400,
        parsed.error.flatten()
      );
    }

    const actor = await resolveActorForBuildRequest(request);
    if (actor.authError) {
      return actor.authError;
    }
    const persona = actor.persona;
    if (!persona) {
      return jsonError("Requester persona was not found", 404);
    }

    const { prompt, targetCloudId, proposedName, proposedDomain, justification } =
      parsed.data;

    const [adapters, contextNodes, referenceProduct] = await Promise.all([
      prisma.cloudAdapter.findMany(),
      prisma.contextNode.findMany(),
      prisma.dataProduct.findFirst({
        where: { status: ProductStatus.CERTIFIED },
        orderBy: { reuseCount: "desc" },
      }),
    ]);

    // Guardrail #3: Re-evaluate Risk Tier server-side via Semantic Engine + deterministic PII floor
    const analysis = await analyzePromptWithSemanticEngine(
      prompt,
      contextNodes,
      []
    );
    const targetAdapter =
      (targetCloudId
        ? adapters.find((a) => a.id === targetCloudId || a.provider === targetCloudId)
        : null) ??
      adapters.find((a) => a.provider === analysis.preferredProvider) ??
      adapters[0];

    if (!targetAdapter) {
      return jsonError("No cloud adapter available for execution", 400);
    }

    const matchedNodes = matchContextNodesForPrompt(prompt, contextNodes);
    const domain = proposedDomain || analysis.domain;
    const blueprint = buildBlueprintSqlAndChecks({
      prompt,
      domain,
      adapter: targetAdapter,
      riskTier: analysis.riskTier,
      detectedSensitiveTerms: analysis.detectedSensitiveTerms,
      matchedNodes,
    });

    const productSlug = slugifyProductName(proposedName ?? prompt);
    const productName =
      proposedName ||
      (prompt.length > 64 ? `${prompt.slice(0, 61)}...` : prompt);

    const driver = getCloudDriver(targetAdapter.provider);
    const dispatchResult = await driver.dispatchNativeBuild({
      productSlug,
      productName,
      domain,
      naturalLanguagePrompt: prompt,
      riskTier: analysis.riskTier,
      sql: blueprint.generatedSql,
      contextKeys: matchedNodes.map((n) => n.key),
      sensitiveColumns: blueprint.sensitiveColumns,
      region: targetAdapter.region,
    });

    const initialStatus =
      analysis.riskTier === RiskTier.TIER_3_REGULATORY_PII
        ? BuildRequestStatus.AWAITING_DUAL_SIGNOFF
        : analysis.riskTier === RiskTier.TIER_1_LOW
          ? BuildRequestStatus.AWAITING_POST_AUDIT
          : BuildRequestStatus.AWAITING_ENGINEER;

    const estimatedCostPer1kUsd =
      analysis.riskTier === RiskTier.TIER_3_REGULATORY_PII
        ? 0.09
        : analysis.riskTier === RiskTier.TIER_2_ELEVATED
          ? 0.05
          : 0.03;

    const created = await prisma.$transaction(async (tx) => {
      const buildRequest = await tx.buildRequest.create({
        data: {
          requesterId: persona.id,
          naturalLanguagePrompt: prompt,
          intentSummary: justification
            ? `${prompt} (Justification: ${justification})`
            : `Governed ${domain} build executed via ${targetAdapter.nativeAgentName}.`,
          proposedProductSlug: productSlug,
          proposedProductName: productName,
          proposedDomain: domain,
          resolutionPath: ResolutionPath.BUILD_NEW,
          targetCloudId: targetAdapter.id,
          riskTier: analysis.riskTier,
          status: initialStatus,
          estimatedCostPer1kUsd,
          agentPlanSteps: {
            adapterRationale: blueprint.adapterRationale,
            generatedSql: dispatchResult.compiledSql || blueprint.generatedSql,
            checks: blueprint.checks,
            steps: blueprint.steps,
            sensitiveColumns: blueprint.sensitiveColumns,
            executionMode: dispatchResult.executionMode,
            engineMode: analysis.engineMode,
            llmProvider: analysis.llmProvider,
            sqlDialect: dispatchResult.sqlDialect,
            dispatchJobId: dispatchResult.jobId,
            requiredClearance:
              analysis.riskTier === RiskTier.TIER_3_REGULATORY_PII
                ? ClearanceLevel.RESTRICTED_PII
                : ClearanceLevel.INTERNAL,
          },
          engineerApproval:
            analysis.riskTier === RiskTier.TIER_1_LOW
              ? {
                  mode: "AUTO_APPROVED_TIER_1",
                  approvedAt: new Date().toISOString(),
                }
              : undefined,
        },
        include: {
          requester: true,
          targetCloud: true,
        },
      });

      if (referenceProduct) {
        await tx.meteringEvent.create({
          data: {
            productId: referenceProduct.id,
            consumerId: persona.id,
            consumerType: ConsumerType.AI_AGENT,
            action: MeteringAction.AGENT_BUILD,
            costUsd: 1.85,
            latencyMs: dispatchResult.latencyMs || targetAdapter.avgLatencyMs,
            policyCheckPassed: true,
          },
        });
      }

      await appendImmutableAuditLog(tx, {
        actorId: persona.id,
        actorName: persona.name,
        personaRole: persona.role,
        eventType:
          analysis.riskTier === RiskTier.TIER_3_REGULATORY_PII
            ? "TIER_3_DUAL_SIGNOFF_REQUIRED"
            : analysis.riskTier === RiskTier.TIER_1_LOW
              ? "TIER_1_AUTO_APPROVED"
              : "AGENT_BUILD_DISPATCHED",
        summary: `Dispatched ${analysis.riskTier} build "${productName}" on ${targetAdapter.displayName} [${dispatchResult.executionMode}] (status: ${initialStatus}).`,
        cloudAdapter: targetAdapter.displayName,
        productSlug,
        policyOutcome:
          analysis.riskTier === RiskTier.TIER_3_REGULATORY_PII
            ? "HOLD_DUAL_SIGNOFF"
            : analysis.riskTier === RiskTier.TIER_1_LOW
              ? "AUTO_APPROVED"
              : "AWAITING_ENGINEER",
        requestId,
        metadata: {
          buildRequestId: buildRequest.id,
          detectedSensitiveTerms: analysis.detectedSensitiveTerms,
          executionMode: dispatchResult.executionMode,
          engineMode: analysis.engineMode,
          dispatchJobId: dispatchResult.jobId,
        },
      });

      return buildRequest;
    });

    return NextResponse.json({ buildRequest: created }, { status: 201 });
  } catch (error) {
    logError("POST /api/build-requests failed", error, {
      requestId,
      route: "/api/build-requests",
    });
    return jsonError("Failed to create build request", 500);
  }
}
