import {
  BuildRequestStatus,
  ClearanceLevel,
  PersonaRole,
  Prisma,
  ProductStatus,
  RiskTier,
} from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import {
  requireRoleSession,
  resolveAuthenticatedSession,
  type SessionUser,
} from "@/lib/auth";
import {
  buildContractYaml,
  sha256,
  slugifyProductName,
  toStringArray,
} from "@/lib/governance";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const ReviewActionSchema = z.object({
  action: z.enum(["APPROVE", "REQUEST_REVISION", "REJECT"]),
  signOffRole: z.enum(["DATA_ENGINEER", "DATA_OWNER"]).optional(),
  actorId: z.string().trim().optional(),
  feedback: z.string().trim().optional(),
  freshnessSla: z.string().trim().optional(),
  availabilitySla: z.string().trim().optional(),
  estimatedCostPer1kUsd: z.number().positive().optional(),
  ownerName: z.string().trim().optional(),
});

type StoredApproval = {
  actorId?: string;
  actorEmail?: string;
  approvedBy?: string;
  role?: string;
  authMethod?: string;
  signedAt?: string;
  mode?: string;
};

function asStoredApproval(value: unknown): StoredApproval | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as StoredApproval;
}

function isSameVerifiedIdentity(
  existingApproval: StoredApproval | null,
  session: SessionUser
): boolean {
  if (!existingApproval || !existingApproval.approvedBy) {
    return false;
  }
  if (existingApproval.actorId && existingApproval.actorId === session.id) {
    return true;
  }
  if (
    existingApproval.actorEmail &&
    existingApproval.actorEmail.toLowerCase() === session.email.toLowerCase()
  ) {
    return true;
  }
  return (
    existingApproval.approvedBy.trim().toLowerCase() ===
    session.name.trim().toLowerCase()
  );
}

async function logRbacDenial(params: {
  session: SessionUser;
  requestId: string;
  buildRequestId: string;
  summary: string;
  policyOutcome?: string;
  cloudAdapter?: string | null;
  productSlug?: string | null;
  metadata?: Record<string, unknown>;
}) {
  const dbActor = await prisma.userPersona.findUnique({
    where: { id: params.session.id },
    select: { id: true },
  });
  await prisma.$transaction((tx) =>
    appendImmutableAuditLog(tx, {
      actorId: dbActor?.id ?? null,
      actorName: params.session.name,
      personaRole: params.session.role,
      eventType: "GUARDRAIL_RBAC_DENIED",
      summary: params.summary,
      cloudAdapter: params.cloudAdapter ?? null,
      productSlug: params.productSlug ?? null,
      policyOutcome: params.policyOutcome ?? "DENIED_RBAC",
      requestId: params.requestId,
      metadata: {
        route: "/api/build-requests/[id]/review",
        buildRequestId: params.buildRequestId,
        actorRole: params.session.role,
        isDataOwner: params.session.isDataOwner,
        ...(params.metadata ?? {}),
      },
    })
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(request);

  try {
    const { id } = await context.params;

    // Require verified authentication upfront before inspecting payload or DB records
    const preSession = await resolveAuthenticatedSession(request);
    if (!preSession) {
      const unauth = await requireRoleSession(request, [PersonaRole.DATA_ENGINEER]);
      return unauth.response!;
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = ReviewActionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError("Invalid review action payload", 400, parsed.error.flatten());
    }

    const {
      action,
      signOffRole = "DATA_ENGINEER",
      feedback,
      freshnessSla,
      availabilitySla,
      estimatedCostPer1kUsd,
      ownerName,
    } = parsed.data;

    // Enforce server-side RBAC strictly from verified session (never client-supplied actorId)
    const auth =
      signOffRole === "DATA_OWNER"
        ? await requireRoleSession(request, undefined, { requireDataOwner: true })
        : await requireRoleSession(request, [PersonaRole.DATA_ENGINEER]);

    if (auth.response) {
      if (auth.response.status === 403) {
        await logRbacDenial({
          session: preSession,
          requestId,
          buildRequestId: id,
          summary:
            signOffRole === "DATA_OWNER"
              ? `Blocked DATA_OWNER review on build ${id} for ${preSession.name} (${preSession.role}); verified isDataOwner privilege required.`
              : `Blocked ${action} review on build ${id} for ${preSession.name} (${preSession.role}); DATA_ENGINEER role required.`,
          metadata: {
            action,
            signOffRole,
            requiredPrivilege:
              signOffRole === "DATA_OWNER" ? "DATA_OWNER" : PersonaRole.DATA_ENGINEER,
          },
        });
      }
      return auth.response;
    }

    const verifiedSession = auth.session;
    const dbActor = await prisma.userPersona.findUnique({
      where: { id: verifiedSession.id },
      select: { id: true },
    });
    const actorDbId = dbActor?.id ?? null;
    const actorName = verifiedSession.name;
    const actorRoleLabel =
      signOffRole === "DATA_OWNER" ? "DATA_OWNER" : verifiedSession.role;

    const buildRequest = await prisma.buildRequest.findUnique({
      where: { id },
      include: {
        requester: true,
        targetCloud: true,
      },
    });
    if (!buildRequest) {
      return jsonError(`Build request "${id}" not found`, 404);
    }

    // Prevent non-engineer Data Owners from approving/mutating Tier-1 or Tier-2 builds
    if (
      signOffRole === "DATA_OWNER" &&
      buildRequest.riskTier !== RiskTier.TIER_3_REGULATORY_PII &&
      verifiedSession.role !== PersonaRole.DATA_ENGINEER
    ) {
      await logRbacDenial({
        session: verifiedSession,
        requestId,
        buildRequestId: id,
        cloudAdapter: buildRequest.targetCloud.displayName,
        productSlug: buildRequest.proposedProductSlug,
        summary: `Blocked DATA_OWNER review on ${buildRequest.riskTier} build ${buildRequest.proposedProductSlug ?? id}; DATA_ENGINEER role is required outside Tier-3 dual sign-off.`,
        metadata: { action, signOffRole, riskTier: buildRequest.riskTier },
      });
      return jsonError(
        "Forbidden: Data Owner sign-off applies only to Tier-3 Regulatory/PII builds; Data Engineer role is required here.",
        403
      );
    }

    if (action === "REJECT") {
      const updated = await prisma.$transaction(async (tx) => {
        const updatedReq = await tx.buildRequest.update({
          where: { id },
          data: {
            status: BuildRequestStatus.REJECTED,
            revisionFeedback: feedback ?? "Rejected during engineer review.",
          },
          include: { requester: true, targetCloud: true },
        });

        await appendImmutableAuditLog(tx, {
          actorId: actorDbId,
          actorName,
          personaRole: actorRoleLabel,
          eventType: "BUILD_REJECTED",
          summary: `Rejected build request "${buildRequest.proposedProductName ?? buildRequest.intentSummary}".`,
          cloudAdapter: buildRequest.targetCloud.displayName,
          productSlug: buildRequest.proposedProductSlug,
          policyOutcome: "REJECTED",
          requestId,
          metadata: { buildRequestId: id, feedback: feedback ?? null },
        });

        return updatedReq;
      });

      return NextResponse.json({
        published: false,
        buildRequest: updated,
      });
    }

    if (action === "REQUEST_REVISION") {
      const revisionNote =
        feedback?.trim() ||
        "Add stricter null-key assertion and refresh latency simulation.";
      const currentPlan = (buildRequest.agentPlanSteps ?? {}) as Record<
        string,
        unknown
      >;
      const existingSteps = Array.isArray(currentPlan.steps)
        ? (currentPlan.steps as Array<{ step: string; state: string }>)
        : [];

      const updated = await prisma.$transaction(async (tx) => {
        const updatedReq = await tx.buildRequest.update({
          where: { id },
          data: {
            status: BuildRequestStatus.REVISION_REQUESTED,
            revisionFeedback: revisionNote,
            agentPlanSteps: {
              ...currentPlan,
              lastRevisionFeedback: revisionNote,
              steps: [
                ...existingSteps,
                {
                  step: `Agent Revision (${revisionNote.slice(0, 40)})`,
                  state: "COMPLETED",
                },
              ],
            },
          },
          include: { requester: true, targetCloud: true },
        });

        await appendImmutableAuditLog(tx, {
          actorId: actorDbId,
          actorName,
          personaRole: actorRoleLabel,
          eventType: "AGENT_REVISION_REQUESTED",
          summary: `Requested engineering agent revision on ${buildRequest.proposedProductSlug ?? id}: "${revisionNote}".`,
          cloudAdapter: buildRequest.targetCloud.displayName,
          productSlug: buildRequest.proposedProductSlug,
          policyOutcome: "REVISION_REQUESTED",
          requestId,
          metadata: { buildRequestId: id, revisionNote },
        });

        return updatedReq;
      });

      return NextResponse.json({
        published: false,
        buildRequest: updated,
      });
    }

    // APPROVE flow
    if (buildRequest.status === BuildRequestStatus.APPROVED_PUBLISHED) {
      return NextResponse.json({
        published: true,
        alreadyPublished: true,
        buildRequest,
      });
    }

    const nowIso = new Date().toISOString();
    const existingEngineerApproval = asStoredApproval(
      buildRequest.engineerApproval
    );
    const existingOwnerApproval = asStoredApproval(
      buildRequest.dataOwnerApproval
    );

    let nextEngineerApproval =
      buildRequest.engineerApproval as Prisma.InputJsonValue | null;
    let nextOwnerApproval =
      buildRequest.dataOwnerApproval as Prisma.InputJsonValue | null;

    if (buildRequest.riskTier === RiskTier.TIER_3_REGULATORY_PII) {
      // Guardrail #3 + Separation of Duties on Tier-3
      if (signOffRole === "DATA_ENGINEER") {
        if (isSameVerifiedIdentity(existingOwnerApproval, verifiedSession)) {
          await logRbacDenial({
            session: verifiedSession,
            requestId,
            buildRequestId: id,
            cloudAdapter: buildRequest.targetCloud.displayName,
            productSlug: buildRequest.proposedProductSlug,
            policyOutcome: "DENIED_SEPARATION_OF_DUTIES",
            summary: `Blocked Tier-3 Data Engineer sign-off by ${verifiedSession.name}: same verified identity already signed as Data Owner.`,
            metadata: { signOffRole, riskTier: buildRequest.riskTier },
          });
          return jsonError(
            "Separation of duties violation: Data Engineer and Data Owner sign-offs on Tier-3 builds must come from distinct verified identities.",
            403
          );
        }

        if (existingEngineerApproval?.approvedBy && !existingOwnerApproval?.approvedBy) {
          await prisma.$transaction((tx) =>
            appendImmutableAuditLog(tx, {
              actorId: actorDbId,
              actorName,
              personaRole: actorRoleLabel,
              eventType: "GUARDRAIL_BLOCKED_PUBLISH",
              summary: `Blocked single-engineer publish of Tier-3 build ${buildRequest.proposedProductSlug ?? id}; Data Owner sign-off required.`,
              cloudAdapter: buildRequest.targetCloud.displayName,
              productSlug: buildRequest.proposedProductSlug,
              policyOutcome: "BLOCKED_NEEDS_DUAL_SIGNOFF",
              requestId,
            })
          );
          return jsonError(
            "Tier-3 Regulatory/PII builds require BOTH Data Engineer and Data Owner sign-off before publishing. Data Owner approval is still pending.",
            409
          );
        }

        nextEngineerApproval = {
          actorId: verifiedSession.id,
          actorEmail: verifiedSession.email,
          approvedBy: verifiedSession.name,
          role: "DATA_ENGINEER",
          authMethod: verifiedSession.authMethod,
          signedAt: nowIso,
        };
      } else {
        if (isSameVerifiedIdentity(existingEngineerApproval, verifiedSession)) {
          await logRbacDenial({
            session: verifiedSession,
            requestId,
            buildRequestId: id,
            cloudAdapter: buildRequest.targetCloud.displayName,
            productSlug: buildRequest.proposedProductSlug,
            policyOutcome: "DENIED_SEPARATION_OF_DUTIES",
            summary: `Blocked Tier-3 Data Owner sign-off by ${verifiedSession.name}: same verified identity already signed as Data Engineer.`,
            metadata: { signOffRole, riskTier: buildRequest.riskTier },
          });
          return jsonError(
            "Separation of duties violation: Data Engineer and Data Owner sign-offs on Tier-3 builds must come from distinct verified identities.",
            403
          );
        }

        if (existingOwnerApproval?.approvedBy && !existingEngineerApproval?.approvedBy) {
          await prisma.$transaction((tx) =>
            appendImmutableAuditLog(tx, {
              actorId: actorDbId,
              actorName,
              personaRole: actorRoleLabel,
              eventType: "GUARDRAIL_BLOCKED_PUBLISH",
              summary: `Blocked single-owner publish of Tier-3 build ${buildRequest.proposedProductSlug ?? id}; Data Engineer sign-off required.`,
              cloudAdapter: buildRequest.targetCloud.displayName,
              productSlug: buildRequest.proposedProductSlug,
              policyOutcome: "BLOCKED_NEEDS_DUAL_SIGNOFF",
              requestId,
            })
          );
          return jsonError(
            "Data Owner sign-off is already recorded. Waiting for Data Engineer sign-off before publishing.",
            409
          );
        }

        nextOwnerApproval = {
          actorId: verifiedSession.id,
          actorEmail: verifiedSession.email,
          approvedBy: verifiedSession.name,
          role: "DATA_OWNER",
          authMethod: verifiedSession.authMethod,
          signedAt: nowIso,
        };
      }

      if (!nextEngineerApproval || !nextOwnerApproval) {
        const updated = await prisma.$transaction(async (tx) => {
          const updatedReq = await tx.buildRequest.update({
            where: { id },
            data: {
              status: BuildRequestStatus.AWAITING_DUAL_SIGNOFF,
              engineerApproval: nextEngineerApproval ?? undefined,
              dataOwnerApproval: nextOwnerApproval ?? undefined,
              ...(estimatedCostPer1kUsd ? { estimatedCostPer1kUsd } : {}),
            },
            include: { requester: true, targetCloud: true },
          });

          await appendImmutableAuditLog(tx, {
            actorId: actorDbId,
            actorName,
            personaRole: actorRoleLabel,
            eventType: "TIER_3_SIGNOFF_RECORDED",
            summary: `Recorded verified ${signOffRole} sign-off by ${actorName} on Tier-3 build ${buildRequest.proposedProductSlug ?? id}; awaiting second signature.`,
            cloudAdapter: buildRequest.targetCloud.displayName,
            productSlug: buildRequest.proposedProductSlug,
            policyOutcome: "HOLD_DUAL_SIGNOFF",
            requestId,
            metadata: {
              buildRequestId: id,
              signOffRole,
              authMethod: verifiedSession.authMethod,
            },
          });

          return updatedReq;
        });

        return NextResponse.json({
          published: false,
          awaitingSecondSignOff: true,
          missingRole: nextEngineerApproval ? "DATA_OWNER" : "DATA_ENGINEER",
          message: `${signOffRole} sign-off recorded by ${actorName}. Waiting for ${
            nextEngineerApproval ? "Data Owner" : "Data Engineer"
          } sign-off before publishing.`,
          buildRequest: updated,
        });
      }
    } else {
      nextEngineerApproval = {
        actorId: verifiedSession.id,
        actorEmail: verifiedSession.email,
        approvedBy: verifiedSession.name,
        role: "DATA_ENGINEER",
        authMethod: verifiedSession.authMethod,
        signedAt: nowIso,
      };
    }

    // Publish to DataProduct catalog as CERTIFIED atomically with hash-chained AuditLog
    const baseSlug =
      buildRequest.proposedProductSlug ||
      slugifyProductName(buildRequest.naturalLanguagePrompt);
    const finalName =
      buildRequest.proposedProductName || buildRequest.intentSummary.slice(0, 64);
    const finalDomain = buildRequest.proposedDomain || "Customer";
    const finalFreshness = freshnessSla || "15m";
    const finalAvailability = availabilitySla || "99.95%";
    const finalCost =
      estimatedCostPer1kUsd ?? buildRequest.estimatedCostPer1kUsd;
    const finalOwner = ownerName || buildRequest.requester.name;

    const planJson = (buildRequest.agentPlanSteps ?? {}) as Record<
      string,
      unknown
    >;
    const sensitiveColumns =
      buildRequest.riskTier === RiskTier.TIER_3_REGULATORY_PII
        ? toStringArray(planJson.sensitiveColumns).length > 0
          ? toStringArray(planJson.sensitiveColumns)
          : ["customer_email_masked", "regulatory_entity_id"]
        : [];

    const sampleRows =
      buildRequest.riskTier === RiskTier.TIER_3_REGULATORY_PII
        ? [
            {
              cohort_tier: "EU-Prime",
              customer_email_masked: "a.lindqvist@nordic-bank.example",
              regulatory_entity_id: "EU-REG-9014",
              basel_exposure_ratio: 1.18,
              verified_customers: 41200,
            },
            {
              cohort_tier: "EU-Core",
              customer_email_masked: "m.dubois@paris-retail.example",
              regulatory_entity_id: "EU-REG-4421",
              basel_exposure_ratio: 0.94,
              verified_customers: 68500,
            },
          ]
        : [
            {
              segment: "Enterprise",
              region: "Global",
              governed_metric_value: 94.6,
              record_count: 124500,
            },
            {
              segment: "Commercial",
              region: "Global",
              governed_metric_value: 88.2,
              record_count: 89300,
            },
          ];

    const { createdProduct, updatedBuildRequest } = await prisma.$transaction(
      async (tx) => {
        const slugCollision = await tx.dataProduct.findUnique({
          where: { slug: baseSlug },
          select: { id: true },
        });
        const finalSlug = slugCollision
          ? `${baseSlug}_${Date.now().toString().slice(-4)}`
          : baseSlug;

        const contractYaml = buildContractYaml({
          slug: finalSlug,
          name: finalName,
          domain: finalDomain,
          ownerName: finalOwner,
          stewardEmail: buildRequest.requester.email,
          riskTier: buildRequest.riskTier,
          freshnessSla: finalFreshness,
          availabilitySla: finalAvailability,
          costPer1kQueriesUsd: finalCost,
          sourceClouds: [buildRequest.targetCloud.provider],
          contextKeys: ["metric.active_customer"],
          sensitiveColumns,
        });

        const product = await tx.dataProduct.create({
          data: {
            slug: finalSlug,
            name: finalName,
            domain: finalDomain,
            description: buildRequest.intentSummary,
            status: ProductStatus.CERTIFIED,
            riskTier: buildRequest.riskTier,
            requiredClearance:
              buildRequest.riskTier === RiskTier.TIER_3_REGULATORY_PII
                ? ClearanceLevel.RESTRICTED_PII
                : ClearanceLevel.INTERNAL,
            sensitiveColumns,
            ownerName: finalOwner,
            stewardEmail: buildRequest.requester.email,
            sourceCloudIds: [buildRequest.targetCloudId],
            trustScore: 96,
            reuseCount: 1,
            monthlySubscribers: 1,
            subscribedPersonaIds: [buildRequest.requesterId],
            costPer1kQueriesUsd: finalCost,
            freshnessSla: finalFreshness,
            availabilitySla: finalAvailability,
            contractYaml,
            contractHash: sha256(contractYaml),
            sampleQueryResult: sampleRows,
            contextNodeIds: [],
            certifiedAt: new Date(),
          },
        });

        const updatedReq = await tx.buildRequest.update({
          where: { id },
          data: {
            status: BuildRequestStatus.APPROVED_PUBLISHED,
            engineerApproval: nextEngineerApproval,
            ...(nextOwnerApproval
              ? { dataOwnerApproval: nextOwnerApproval }
              : {}),
            estimatedCostPer1kUsd: finalCost,
          },
          include: {
            requester: true,
            targetCloud: true,
          },
        });

        await tx.cloudAdapter.update({
          where: { id: buildRequest.targetCloudId },
          data: { activeProductsCount: { increment: 1 } },
        });

        await appendImmutableAuditLog(tx, {
          actorId: actorDbId,
          actorName,
          personaRole: actorRoleLabel,
          eventType: "PRODUCT_CERTIFIED",
          summary: `Approved and published "${finalName}" (${finalSlug}) to Information Marketplace as CERTIFIED.`,
          cloudAdapter: buildRequest.targetCloud.displayName,
          productSlug: finalSlug,
          contractVersion: "v1.0",
          policyOutcome: "CERTIFIED_PUBLISHED",
          requestId,
          metadata: {
            buildRequestId: id,
            riskTier: buildRequest.riskTier,
            dualSignOffCompleted:
              buildRequest.riskTier === RiskTier.TIER_3_REGULATORY_PII,
            engineerSignedBy: asStoredApproval(nextEngineerApproval)?.approvedBy ?? null,
            ownerSignedBy: asStoredApproval(nextOwnerApproval)?.approvedBy ?? null,
          },
        });

        return { createdProduct: product, updatedBuildRequest: updatedReq };
      }
    );

    return NextResponse.json({
      published: true,
      product: createdProduct,
      buildRequest: updatedBuildRequest,
    });
  } catch (error) {
    logError("POST /api/build-requests/[id]/review failed", error, {
      requestId,
      route: "/api/build-requests/[id]/review",
    });
    return jsonError("Failed to process review action", 500);
  }
}
