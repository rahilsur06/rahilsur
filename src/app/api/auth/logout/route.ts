import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import {
  getSessionCookieOptions,
  OIDC_STATE_COOKIE_NAME,
  resolveAuthenticatedSession,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";
import { getRequestId, logError, logInfo } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  const requestId = getRequestId(request);

  try {
    const session = await resolveAuthenticatedSession(request);

    if (session && session.authMethod !== "AGENT_BEARER_KEY") {
      await prisma.$transaction((tx) =>
        appendImmutableAuditLog(tx, {
          actorId: session.id,
          actorName: session.name,
          personaRole: session.role,
          eventType: "AUTH_SESSION_LOGOUT",
          summary: `Terminated signed session for ${session.name} (${session.role}).`,
          policyOutcome: "ALLOWED",
          requestId,
          metadata: {
            authMethod: session.authMethod,
          },
        })
      );

      logInfo("User session cleared via logout", {
        requestId,
        route: "/api/auth/logout",
        actorId: session.id,
        personaRole: session.role,
      });
    }

    const response = NextResponse.json({
      authenticated: false,
      cleared: true,
    });

    const clearedOptions = {
      ...getSessionCookieOptions(request, 0),
      maxAge: 0,
    };
    response.cookies.set(SESSION_COOKIE_NAME, "", clearedOptions);
    response.cookies.set(OIDC_STATE_COOKIE_NAME, "", clearedOptions);
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    logError("POST /api/auth/logout failed", error, {
      requestId,
      route: "/api/auth/logout",
    });
    return jsonError("Failed to terminate session", 500);
  }
}
