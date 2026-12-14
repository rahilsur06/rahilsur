import { ContextNodeType, PersonaRole } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import { requireRoleSession, resolveAuthenticatedSession } from "@/lib/auth";
import { toStringArray } from "@/lib/governance";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const ProposeContextSchema = z.object({
  key: z.string().trim().min(3),
  title: z.string().trim().min(3),
  type: z.nativeEnum(ContextNodeType),
  definition: z.string().trim().min(10),
  domain: z.string().trim().min(2),
  ownerName: z.string().trim().min(2),
  conflictResolutionNote: z.string().trim().optional(),
  personaId: z.string().trim().optional(),
});

function bumpMinorVersion(version: string): string {
  const parts = version.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length >= 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) {
    return `${parts[0]}.${parts[1] + 1}.0`;
  }
  return "1.1.0";
}

export async function GET(request: Request) {
  const requestId = getRequestId(request);

  try {
    const { searchParams } = new URL(request.url);
    const typeParam = searchParams.get("type")?.trim() ?? "";

    const [nodes, products, adapters] = await Promise.all([
      prisma.contextNode.findMany({
        where:
          typeParam &&
          Object.values(ContextNodeType).includes(typeParam as ContextNodeType)
            ? { type: typeParam as ContextNodeType }
            : undefined,
        orderBy: [{ type: "asc" }, { title: "asc" }],
      }),
      prisma.dataProduct.findMany(),
      prisma.cloudAdapter.findMany(),
    ]);

    const adapterById = Object.fromEntries(adapters.map((a) => [a.id, a]));

    const enrichedNodes = nodes.map((node) => {
      const impactedProducts = products
        .filter((p) => toStringArray(p.contextNodeIds).includes(node.id))
        .map((p) => ({
          id: p.id,
          slug: p.slug,
          name: p.name,
          domain: p.domain,
          status: p.status,
          clouds: toStringArray(p.sourceCloudIds)
            .map((cid) => adapterById[cid]?.displayName)
            .filter(Boolean),
        }));

      return {
        ...node,
        impactCount: impactedProducts.length,
        impactedProducts,
      };
    });

    return NextResponse.json({
      nodes: enrichedNodes,
      total: enrichedNodes.length,
    });
  } catch (error) {
    logError("GET /api/context failed", error, {
      requestId,
      route: "/api/context",
    });
    return jsonError("Failed to load context graph nodes", 500);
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
              summary: `Blocked Context Graph mutation by ${deniedSession.name} (${deniedSession.role}); DATA_ENGINEER role required.`,
              policyOutcome: "DENIED_RBAC",
              requestId,
              metadata: {
                route: "/api/context",
                requiredRole: PersonaRole.DATA_ENGINEER,
              },
            })
          );
        }
      }
      return auth.response;
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = ProposeContextSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError("Invalid context update payload", 400, parsed.error.flatten());
    }

    const data = parsed.data;
    const dbActor = await prisma.userPersona.findUnique({
      where: { id: auth.session.id },
      select: { id: true },
    });

    const [existing, allProducts] = await Promise.all([
      prisma.contextNode.findUnique({
        where: { key: data.key },
      }),
      prisma.dataProduct.findMany(),
    ]);

    if (existing) {
      const nextVersion = bumpMinorVersion(existing.version);
      const impacted = allProducts.filter((p) =>
        toStringArray(p.contextNodeIds).includes(existing.id)
      );

      const updated = await prisma.$transaction(async (tx) => {
        const updatedNode = await tx.contextNode.update({
          where: { id: existing.id },
          data: {
            title: data.title,
            definition: data.definition,
            domain: data.domain,
            ownerName: data.ownerName,
            version: nextVersion,
            conflictResolutionNote:
              data.conflictResolutionNote ?? existing.conflictResolutionNote,
          },
        });

        await appendImmutableAuditLog(tx, {
          actorId: dbActor?.id ?? null,
          actorName: auth.session.name,
          personaRole: auth.session.role,
          eventType: "CONTEXT_NODE_UPDATED",
          summary: `Updated context node ${updatedNode.key} to v${updatedNode.version} (impacts ${impacted.length} products).`,
          policyOutcome: "ALLOWED",
          requestId,
          metadata: {
            contextNodeKey: updatedNode.key,
            previousVersion: existing.version,
            nextVersion: updatedNode.version,
            impactedProductSlugs: impacted.map((p) => p.slug),
          },
        });

        return updatedNode;
      });

      return NextResponse.json({
        node: updated,
        impactedCount: impacted.length,
        impactedProductSlugs: impacted.map((p) => p.slug),
      });
    }

    const created = await prisma.$transaction(async (tx) => {
      const createdNode = await tx.contextNode.create({
        data: {
          type: data.type,
          key: data.key,
          title: data.title,
          definition: data.definition,
          domain: data.domain,
          ownerName: data.ownerName,
          version: "1.0.0",
          conflictResolutionNote: data.conflictResolutionNote ?? null,
          linkedCloudMappings: [],
        },
      });

      await appendImmutableAuditLog(tx, {
        actorId: dbActor?.id ?? null,
        actorName: auth.session.name,
        personaRole: auth.session.role,
        eventType: "CONTEXT_NODE_CREATED",
        summary: `Created new ${createdNode.type} context node ${createdNode.key} (v1.0.0).`,
        policyOutcome: "ALLOWED",
        requestId,
        metadata: {
          contextNodeKey: createdNode.key,
          version: createdNode.version,
        },
      });

      return createdNode;
    });

    return NextResponse.json(
      { node: created, impactedCount: 0, impactedProductSlugs: [] },
      { status: 201 }
    );
  } catch (error) {
    logError("POST /api/context failed", error, {
      requestId,
      route: "/api/context",
    });
    return jsonError("Failed to save context node", 500);
  }
}
