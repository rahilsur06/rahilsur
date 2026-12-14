import { PersonaRole, type UserPersona } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import {
  buildSessionUserFromPersona,
  getAuthModeInfo,
  getSessionCookieOptions,
  SESSION_COOKIE_NAME,
  signSessionCookie,
} from "@/lib/auth";
import { getRequestId, logError, logInfo, logWarn } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const LoginRequestSchema = z
  .object({
    personaId: z.string().trim().min(1).optional(),
    email: z.string().trim().email().optional(),
    role: z.nativeEnum(PersonaRole).optional(),
  })
  .refine(
    (data) => Boolean(data.personaId || data.email || data.role),
    "Provide personaId, email, or role to sign in"
  );

async function findPersonaForLogin(input: {
  personaId?: string;
  email?: string;
  role?: PersonaRole;
}): Promise<UserPersona | null> {
  if (input.personaId) {
    const byId = await prisma.userPersona.findUnique({
      where: { id: input.personaId },
    });
    if (byId) return byId;

    if (Object.values(PersonaRole).includes(input.personaId as PersonaRole)) {
      return prisma.userPersona.findFirst({
        where: { role: input.personaId as PersonaRole },
        orderBy: { isDataOwner: "asc" },
      });
    }
    return null;
  }

  if (input.email) {
    const normalized = input.email.toLowerCase();
    const exact = await prisma.userPersona.findUnique({
      where: { email: normalized },
    });
    if (exact) return exact;

    const all = await prisma.userPersona.findMany();
    return all.find((p) => p.email.toLowerCase() === normalized) ?? null;
  }

  if (input.role) {
    return prisma.userPersona.findFirst({
      where: { role: input.role },
      orderBy: { isDataOwner: "asc" },
    });
  }

  return null;
}

export async function POST(request: Request) {
  const requestId = getRequestId(request);

  try {
    const authMode = getAuthModeInfo();
    if (
      authMode.oidcConfigured &&
      process.env.DISABLE_LOCAL_IDP_LOGIN === "true"
    ) {
      logWarn("Local IdP login rejected while strict OIDC SSO is enforced", {
        requestId,
        route: "/api/auth/login",
      });
      return jsonError(
        "Local demo sign-in is disabled when enterprise OIDC SSO is enforced.",
        403
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = LoginRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        "Invalid login request payload",
        400,
        parsed.error.flatten()
      );
    }

    const persona = await findPersonaForLogin(parsed.data);
    if (!persona) {
      logWarn("Authentication failed: matching persona not found", {
        requestId,
        route: "/api/auth/login",
        personaId: parsed.data.personaId,
        email: parsed.data.email,
        role: parsed.data.role,
      });
      return jsonError("Invalid credentials or persona not found", 401);
    }

    const sessionUser = buildSessionUserFromPersona(persona, "SIGNED_COOKIE");
    const signedToken = signSessionCookie(sessionUser);

    await prisma.$transaction((tx) =>
      appendImmutableAuditLog(tx, {
        actorId: persona.id,
        actorName: persona.name,
        personaRole: persona.role,
        eventType: "AUTH_SESSION_LOGIN",
        summary: `Issued signed HMAC-SHA256 session cookie for ${persona.name} (${persona.role}, clearance: ${persona.clearanceLevel}${persona.isDataOwner ? ", Data Owner" : ""}).`,
        policyOutcome: "ALLOWED",
        requestId,
        metadata: {
          authMethod: "SIGNED_COOKIE",
          clearanceLevel: persona.clearanceLevel,
          isDataOwner: persona.isDataOwner,
          mfaEnabled: persona.mfaEnabled,
        },
      })
    );

    logInfo("User session established", {
      requestId,
      route: "/api/auth/login",
      actorId: persona.id,
      personaRole: persona.role,
      clearanceLevel: persona.clearanceLevel,
      isDataOwner: persona.isDataOwner,
    });

    const response = NextResponse.json({
      authenticated: true,
      session: sessionUser,
      authMode,
    });
    response.cookies.set(
      SESSION_COOKIE_NAME,
      signedToken,
      getSessionCookieOptions(request)
    );
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    logError("POST /api/auth/login failed", error, {
      requestId,
      route: "/api/auth/login",
    });
    return jsonError("Failed to authenticate session", 500);
  }
}
