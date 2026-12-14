import {
  ConsumerType,
  MeteringAction,
  PersonaRole,
  ProductStatus,
  type UserPersona,
} from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import { resolveAuthenticatedSession } from "@/lib/auth";
import { toStringArray } from "@/lib/governance";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const SubscribeSchema = z.object({
  personaId: z.string().trim().optional(),
  consumerType: z.nativeEnum(ConsumerType).optional(),
});

async function resolveActorForMutation(request: Request): Promise<{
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

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const requestId = getRequestId(request);

  try {
    const { slug } = await context.params;
    const rawBody = await request.json().catch(() => ({}));
    const parsed = SubscribeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError("Invalid subscription request", 400, parsed.error.flatten());
    }

    const actor = await resolveActorForMutation(request);
    if (actor.authError) {
      return actor.authError;
    }
    const persona = actor.persona;
    if (!persona) {
      return jsonError("Actor persona was not found", 404);
    }

    const product = await prisma.dataProduct.findUnique({ where: { slug } });
    if (!product) {
      return jsonError(`Data product "${slug}" not found`, 404);
    }

    if (product.status !== ProductStatus.CERTIFIED) {
      return jsonError(
        `Product "${slug}" has status ${product.status}; only CERTIFIED products allow subscriptions.`,
        400
      );
    }

    const existingSubs = toStringArray(product.subscribedPersonaIds);
    const alreadySubscribed = existingSubs.includes(persona.id);
    const nextSubs = alreadySubscribed
      ? existingSubs
      : [...existingSubs, persona.id];

    const consumerType =
      parsed.data.consumerType ??
      (persona.role === PersonaRole.AI_AGENT
        ? ConsumerType.AI_AGENT
        : ConsumerType.HUMAN);

    const updated = await prisma.$transaction(async (tx) => {
      const updatedProduct = await tx.dataProduct.update({
        where: { id: product.id },
        data: {
          subscribedPersonaIds: nextSubs,
          monthlySubscribers: alreadySubscribed
            ? product.monthlySubscribers
            : product.monthlySubscribers + 1,
        },
      });

      await tx.meteringEvent.create({
        data: {
          productId: product.id,
          consumerId: persona.id,
          consumerType,
          action: MeteringAction.SUBSCRIBE,
          costUsd: product.costPer1kQueriesUsd,
          latencyMs: 120,
          policyCheckPassed: true,
        },
      });

      await appendImmutableAuditLog(tx, {
        actorId: persona.id,
        actorName: persona.name,
        personaRole: persona.role,
        eventType: "SUBSCRIPTION_CREATED",
        summary: `${persona.name} (${persona.department}) subscribed to ${product.slug}.`,
        productSlug: product.slug,
        policyOutcome: "ALLOWED",
        requestId,
        metadata: {
          alreadySubscribed,
          consumerType,
        },
      });

      return updatedProduct;
    });

    return NextResponse.json({
      subscribed: true,
      alreadySubscribed,
      product: updated,
    });
  } catch (error) {
    logError("POST /api/products/[slug]/subscribe failed", error, {
      requestId,
      route: "/api/products/[slug]/subscribe",
    });
    return jsonError("Failed to subscribe to product", 500);
  }
}
