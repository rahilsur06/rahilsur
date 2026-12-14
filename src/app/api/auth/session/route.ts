import { PersonaRole } from "@prisma/client";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import {
  getAuthModeInfo,
  resolveAuthenticatedSession,
} from "@/lib/auth";
import { getRequestId, logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  try {
    const [session, defaultPersona] = await Promise.all([
      resolveAuthenticatedSession(request),
      prisma.userPersona.findFirst({
        where: { role: PersonaRole.BUSINESS_USER },
        orderBy: { isDataOwner: "asc" },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          department: true,
          clearanceLevel: true,
          isDataOwner: true,
          mfaEnabled: true,
        },
      }),
    ]);

    const authMode = getAuthModeInfo();
    const oidcAuthorizeUrl = authMode.oidcConfigured
      ? "/api/auth/sso/callback?action=authorize"
      : null;

    const response = NextResponse.json({
      authenticated: Boolean(session),
      session,
      defaultPersona,
      authMode,
      oidcAuthorizeUrl,
    });
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    logError("GET /api/auth/session failed", error, {
      requestId,
      route: "/api/auth/session",
    });
    return jsonError("Failed to resolve authentication session", 500);
  }
}
