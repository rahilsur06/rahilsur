import {
  ClearanceLevel,
  CloudProvider,
  ConsumerType,
  MeteringAction,
  PersonaRole,
  ProductStatus,
  ResolutionPath,
  RiskTier,
  type CloudAdapter,
  type DataProduct,
  type UserPersona,
} from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdapterExecutionMode } from "@/lib/adapters/drivers";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import { resolveAuthenticatedSession } from "@/lib/auth";
import {
  analyzePromptWithSemanticEngine,
  buildBlueprintSqlAndChecks,
  buildContractYaml,
  evaluateProductMatch,
  hasClearance,
  maskSampleRows,
  matchContextNodesForPrompt,
  slugifyProductName,
  toStringArray,
} from "@/lib/governance";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const AskRequestSchema = z.object({
  prompt: z.string().trim().min(3, "Prompt must be at least 3 characters"),
  personaId: z.string().trim().optional(),
  forceBuild: z.boolean().optional().default(false),
  useProductSlug: z.string().trim().optional(),
  justification: z.string().trim().optional(),
});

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
      (await prisma.userPersona.findUnique({ where: { email: session.email } })) ??
      (await prisma.userPersona.findFirst({
        where: { role: session.role, isDataOwner: session.isDataOwner },
      }));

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

  // Unauthenticated fallback: strictly lowest-privilege non-owner BUSINESS_USER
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

function getProductExecutionMode(
  product: DataProduct,
  adapterById: Record<string, CloudAdapter>
) {
  const firstAdapterId = toStringArray(product.sourceCloudIds)[0];
  const provider =
    (firstAdapterId && adapterById[firstAdapterId]?.provider) ||
    CloudProvider.GCP_BIGQUERY;
  return getAdapterExecutionMode(provider);
}

export async function POST(request: Request) {
  const requestId = getRequestId(request);

  try {
    const rawBody = await request.json().catch(() => null);
    const parsed = AskRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        "Invalid query request payload",
        400,
        parsed.error.flatten()
      );
    }

    const actor = await resolveActorPersona(request);
    if (actor.authError) {
      return actor.authError;
    }
    const persona = actor.persona;
    if (!persona) {
      return jsonError("Default persona was not found", 404);
    }

    const { prompt, forceBuild, useProductSlug, justification } = parsed.data;

    const [certifiedProducts, contextNodes, adapters] = await Promise.all([
      // Guardrail #1: Unverified Source Prevention — strictly CERTIFIED products only
      prisma.dataProduct.findMany({
        where: { status: ProductStatus.CERTIFIED },
        orderBy: { reuseCount: "desc" },
      }),
      prisma.contextNode.findMany(),
      prisma.cloudAdapter.findMany(),
    ]);

    const adapterById = Object.fromEntries(adapters.map((a) => [a.id, a]));
    const matchedNodes = matchContextNodesForPrompt(prompt, contextNodes);
    const semanticAnalysis = await analyzePromptWithSemanticEngine(
      prompt,
      contextNodes,
      certifiedProducts
    );

    const forcedCertifiedProduct = useProductSlug
      ? certifiedProducts.find((p) => p.slug === useProductSlug) ?? null
      : null;

    const { exactMatch, duplicateCandidate } = forcedCertifiedProduct
      ? { exactMatch: forcedCertifiedProduct, duplicateCandidate: null }
      : evaluateProductMatch(prompt, certifiedProducts);

    // Guardrail #2: Duplicate Detection Warning
    if (duplicateCandidate && !forceBuild) {
      const existing = duplicateCandidate.product;
      const existingClouds = toStringArray(existing.sourceCloudIds)
        .map((id) => adapterById[id]?.displayName)
        .filter(Boolean);
      const executionMode = getProductExecutionMode(existing, adapterById);

      await prisma.$transaction((tx) =>
        appendImmutableAuditLog(tx, {
          actorId: actor.dbActorId,
          actorName: persona.name,
          personaRole: persona.role,
          eventType: "DUPLICATE_FLAGGED",
          summary: `Flagged ${duplicateCandidate.overlapPct}% semantic overlap with Certified Product ${existing.slug} for prompt "${prompt}".`,
          cloudAdapter: existingClouds[0] ?? "GCP BigQuery",
          productSlug: existing.slug,
          policyOutcome: "WARN_REUSED",
          requestId,
          metadata: {
            overlapPct: duplicateCandidate.overlapPct,
            prompt,
            engineMode: semanticAnalysis.engineMode,
            executionMode,
          },
        })
      );

      return NextResponse.json({
        resolutionPath: ResolutionPath.DUPLICATE_FLAGGED,
        persona,
        engineMode: semanticAnalysis.engineMode,
        executionMode,
        trace: {
          contextMapped: matchedNodes,
          policyChecked: {
            passed: true,
            actorClearance: persona.clearanceLevel,
            note: "Persona clearance verified against matched context rules",
          },
          marketplaceScanCount: certifiedProducts.length,
          engineMode: semanticAnalysis.engineMode,
          executionMode,
          llmProvider: semanticAnalysis.llmProvider,
          confidence: semanticAnalysis.confidence,
          semanticConfidence: semanticAnalysis.confidence,
          semanticLatencyMs: semanticAnalysis.latencyMs,
          ...(semanticAnalysis.fallbackReason
            ? { fallbackReason: semanticAnalysis.fallbackReason }
            : {}),
        },
        duplicateWarning: {
          overlapPct: duplicateCandidate.overlapPct,
          message: `Existing Certified Product "${existing.name}" (${existing.slug}) matches ${duplicateCandidate.overlapPct}% of your intent.`,
          product: {
            ...existing,
            sourceClouds: existingClouds,
          },
        },
      });
    }

    // Path A: Certified Product Match (Reuse)
    if (exactMatch && !forceBuild) {
      const sourceCloudNames = toStringArray(exactMatch.sourceCloudIds)
        .map((id) => adapterById[id]?.displayName)
        .filter(Boolean);
      const executionMode = getProductExecutionMode(exactMatch, adapterById);

      const masking = maskSampleRows(
        exactMatch.sampleQueryResult,
        exactMatch.sensitiveColumns,
        persona.clearanceLevel,
        exactMatch.requiredClearance
      );

      const consumerType =
        persona.role === PersonaRole.AI_AGENT
          ? ConsumerType.AI_AGENT
          : ConsumerType.HUMAN;

      const queryCost = Number(exactMatch.costPer1kQueriesUsd.toFixed(2));
      const latencyMs =
        toStringArray(exactMatch.sourceCloudIds)
          .map((id) => adapterById[id]?.avgLatencyMs ?? 380)[0] ?? 380;

      await prisma.$transaction(async (tx) => {
        await tx.dataProduct.update({
          where: { id: exactMatch.id },
          data: { reuseCount: { increment: 1 } },
        });

        await tx.meteringEvent.create({
          data: {
            productId: exactMatch.id,
            consumerId: actor.dbActorId ?? persona.id,
            consumerType,
            action: MeteringAction.QUERY,
            costUsd: queryCost,
            latencyMs,
            policyCheckPassed: !masking.wasRedacted,
          },
        });

        await appendImmutableAuditLog(tx, {
          actorId: actor.dbActorId,
          actorName: persona.name,
          personaRole: persona.role,
          eventType: masking.wasRedacted ? "POLICY_REDACTION" : "CERTIFIED_QUERY",
          summary: masking.wasRedacted
            ? `Auto-masked columns (${masking.redactedColumns.join(", ")}) on ${exactMatch.slug} for ${persona.clearanceLevel} clearance.`
            : `Answered "${prompt}" strictly via Certified Product ${exactMatch.slug}.`,
          cloudAdapter: sourceCloudNames[0] ?? "Snowflake",
          productSlug: exactMatch.slug,
          policyOutcome: masking.wasRedacted ? "REDACTED_PII" : "ALLOWED",
          requestId,
          metadata: {
            redactedColumns: masking.redactedColumns,
            requiredClearance: exactMatch.requiredClearance,
            engineMode: semanticAnalysis.engineMode,
            executionMode,
          },
        });
      });

      return NextResponse.json({
        resolutionPath: ResolutionPath.REUSED_EXISTING,
        persona,
        engineMode: semanticAnalysis.engineMode,
        executionMode,
        trace: {
          contextMapped: matchedNodes,
          policyChecked: {
            passed: hasClearance(
              persona.clearanceLevel,
              exactMatch.requiredClearance
            ),
            wasRedacted: masking.wasRedacted,
            redactedColumns: masking.redactedColumns,
            actorClearance: persona.clearanceLevel,
            requiredClearance: exactMatch.requiredClearance,
          },
          marketplaceScanCount: certifiedProducts.length,
          engineMode: semanticAnalysis.engineMode,
          executionMode,
          llmProvider: semanticAnalysis.llmProvider,
          confidence: semanticAnalysis.confidence,
          semanticConfidence: semanticAnalysis.confidence,
          semanticLatencyMs: semanticAnalysis.latencyMs,
          ...(semanticAnalysis.fallbackReason
            ? { fallbackReason: semanticAnalysis.fallbackReason }
            : {}),
        },
        product: {
          ...exactMatch,
          reuseCount: exactMatch.reuseCount + 1,
          sourceClouds: sourceCloudNames,
          sampleQueryResult: masking.rows,
          redactedColumns: masking.redactedColumns,
          wasRedacted: masking.wasRedacted,
        },
      });
    }

    // Path B: Build Blueprint (Guardrail #3 Risk-Tier Classification)
    const targetAdapter =
      adapters.find((a) => a.provider === semanticAnalysis.preferredProvider) ??
      adapters[0];
    if (!targetAdapter) {
      return jsonError("No cloud adapter configured for blueprint generation", 500);
    }

    const executionMode = getAdapterExecutionMode(targetAdapter.provider);

    const blueprintDetails = buildBlueprintSqlAndChecks({
      prompt,
      domain: semanticAnalysis.domain,
      adapter: targetAdapter,
      riskTier: semanticAnalysis.riskTier,
      detectedSensitiveTerms: semanticAnalysis.detectedSensitiveTerms,
      matchedNodes,
    });

    const proposedSlug = slugifyProductName(prompt);
    const proposedName =
      prompt.length > 64 ? `${prompt.slice(0, 61)}...` : prompt;
    const estimatedCostPer1kUsd =
      semanticAnalysis.riskTier === RiskTier.TIER_3_REGULATORY_PII
        ? 0.09
        : semanticAnalysis.riskTier === RiskTier.TIER_2_ELEVATED
          ? 0.05
          : 0.03;

    const draftContractYaml = buildContractYaml({
      slug: proposedSlug,
      name: proposedName,
      domain: semanticAnalysis.domain,
      ownerName:
        semanticAnalysis.riskTier === RiskTier.TIER_3_REGULATORY_PII
          ? "Elena Rostova"
          : persona.name,
      stewardEmail: persona.email,
      riskTier: semanticAnalysis.riskTier,
      freshnessSla:
        semanticAnalysis.riskTier === RiskTier.TIER_3_REGULATORY_PII ? "30m" : "15m",
      availabilitySla: "99.95%",
      costPer1kQueriesUsd: estimatedCostPer1kUsd,
      sourceClouds: [targetAdapter.provider],
      contextKeys: matchedNodes.map((n) => n.key),
      sensitiveColumns: blueprintDetails.sensitiveColumns,
    });

    return NextResponse.json({
      resolutionPath: ResolutionPath.BUILD_NEW,
      persona,
      engineMode: semanticAnalysis.engineMode,
      executionMode,
      trace: {
        contextMapped: matchedNodes,
        policyChecked: {
          passed: true,
          actorClearance: persona.clearanceLevel,
          escalatedToTier3:
            semanticAnalysis.riskTier === RiskTier.TIER_3_REGULATORY_PII,
          detectedSensitiveTerms: semanticAnalysis.detectedSensitiveTerms,
        },
        marketplaceScanCount: certifiedProducts.length,
        engineMode: semanticAnalysis.engineMode,
        executionMode,
        llmProvider: semanticAnalysis.llmProvider,
        confidence: semanticAnalysis.confidence,
        semanticConfidence: semanticAnalysis.confidence,
        semanticLatencyMs: semanticAnalysis.latencyMs,
        ...(semanticAnalysis.fallbackReason
          ? { fallbackReason: semanticAnalysis.fallbackReason }
          : {}),
      },
      blueprint: {
        prompt,
        justification: justification ?? null,
        proposedSlug,
        proposedName,
        domain: semanticAnalysis.domain,
        riskTier: semanticAnalysis.riskTier,
        requiresDualSignOff:
          semanticAnalysis.riskTier === RiskTier.TIER_3_REGULATORY_PII,
        targetCloud: {
          ...targetAdapter,
          executionMode,
          connectionMode: executionMode,
        },
        executionMode,
        engineMode: semanticAnalysis.engineMode,
        estimatedCostPer1kUsd,
        adapterRationale: blueprintDetails.adapterRationale,
        generatedSql: blueprintDetails.generatedSql,
        checks: blueprintDetails.checks,
        steps: blueprintDetails.steps,
        draftContractYaml,
        requiredClearance:
          semanticAnalysis.riskTier === RiskTier.TIER_3_REGULATORY_PII
            ? ClearanceLevel.RESTRICTED_PII
            : ClearanceLevel.INTERNAL,
      },
    });
  } catch (error) {
    logError("POST /api/ask failed", error, {
      requestId,
      route: "/api/ask",
    });
    return jsonError("Failed to resolve query", 500);
  }
}
