import { type UserPersona } from "@prisma/client";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { appendImmutableAuditLog } from "@/lib/audit";
import {
  buildOidcAuthorizationUrl,
  buildSessionUserFromPersona,
  exchangeOidcCodeAndValidateClaims,
  getAuthModeInfo,
  getSessionCookieOptions,
  mapOidcClaimsToPersonaRole,
  OIDC_STATE_COOKIE_NAME,
  type OidcClaims,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  signOidcStateCookie,
  signSessionCookie,
  validateOidcIdToken,
  verifyOidcStateCookie,
} from "@/lib/auth";
import { getRequestId, logError, logInfo, logWarn } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

function getSafeReturnTo(candidate: string | null | undefined): string {
  if (!candidate) return "/";
  const trimmed = candidate.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return "/";
  }
  return trimmed;
}

async function resolvePersonaFromOidcClaims(
  claims: OidcClaims
): Promise<{
  persona: UserPersona | null;
  mappedRole: ReturnType<typeof mapOidcClaimsToPersonaRole>;
}> {
  const mappedRole = mapOidcClaimsToPersonaRole(claims);

  if (claims.sub) {
    const bySub = await prisma.userPersona.findFirst({
      where: { ssoSubject: claims.sub },
    });
    if (bySub) {
      return { persona: bySub, mappedRole };
    }
  }

  if (claims.email) {
    const normalizedEmail = claims.email.toLowerCase();
    const byEmail = await prisma.userPersona.findUnique({
      where: { email: normalizedEmail },
    });
    if (byEmail) {
      return { persona: byEmail, mappedRole };
    }
    const all = await prisma.userPersona.findMany();
    const matched = all.find(
      (p) => p.email.toLowerCase() === normalizedEmail
    );
    if (matched) {
      return { persona: matched, mappedRole };
    }
  }

  if (mappedRole.isDataOwner) {
    const dataOwner = await prisma.userPersona.findFirst({
      where: { isDataOwner: true },
    });
    if (dataOwner) {
      return { persona: dataOwner, mappedRole };
    }
  }

  const byRole = await prisma.userPersona.findFirst({
    where: { role: mappedRole.role },
    orderBy: { isDataOwner: "asc" },
  });

  return { persona: byRole, mappedRole };
}

async function finalizeSsoLoginResponse(params: {
  request: Request;
  requestId: string;
  claims: OidcClaims;
  returnTo: string;
  redirectOnSuccess: boolean;
}): Promise<NextResponse> {
  const { request, requestId, claims, returnTo, redirectOnSuccess } = params;
  const authMode = getAuthModeInfo();
  const { persona, mappedRole } = await resolvePersonaFromOidcClaims(claims);

  if (!persona) {
    logWarn("OIDC callback failed: no matching UserPersona found for claims", {
      requestId,
      route: "/api/auth/sso/callback",
      sub: claims.sub,
      email: claims.email,
      mappedRole: mappedRole.role,
    });
    return jsonError(
      "SSO identity verified, but no matching Meridian UserPersona is provisioned.",
      403
    );
  }

  const sessionUser = buildSessionUserFromPersona(persona, "OIDC_SSO");
  sessionUser.ssoSubject = claims.sub || persona.ssoSubject;
  const signedToken = signSessionCookie(sessionUser);

  await prisma.$transaction((tx) =>
    appendImmutableAuditLog(tx, {
      actorId: persona.id,
      actorName: persona.name,
      personaRole: persona.role,
      eventType: "AUTH_SSO_LOGIN",
      summary: `Authenticated ${persona.name} via ${authMode.mode} (${authMode.issuer ?? "local-oidc-demo"}) mapped to role ${persona.role}.`,
      policyOutcome: "ALLOWED",
      requestId,
      metadata: {
        authMethod: "OIDC_SSO",
        authMode: authMode.mode,
        issuer: authMode.issuer,
        mappedRole: mappedRole.role,
        isDataOwner: persona.isDataOwner,
      },
    })
  );

  logInfo("OIDC SSO authentication completed", {
    requestId,
    route: "/api/auth/sso/callback",
    actorId: persona.id,
    personaRole: persona.role,
    authMode: authMode.mode,
  });

  const response = redirectOnSuccess
    ? NextResponse.redirect(new URL(returnTo, request.url))
    : NextResponse.json({
        authenticated: true,
        session: sessionUser,
        authMode,
        ssoClaimsMapped: {
          sub: claims.sub,
          role: persona.role,
          clearanceLevel: persona.clearanceLevel,
          isDataOwner: persona.isDataOwner,
          groupsCount: (claims.groups ?? []).length + (claims.roles ?? []).length,
        },
      });

  response.cookies.set(
    SESSION_COOKIE_NAME,
    signedToken,
    getSessionCookieOptions(request)
  );
  response.cookies.set(OIDC_STATE_COOKIE_NAME, "", {
    ...getSessionCookieOptions(request, 0),
    maxAge: 0,
  });
  response.headers.set("Cache-Control", "no-store, max-age=0");
  return response;
}

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  const url = new URL(request.url);
  const authMode = getAuthModeInfo();

  try {
    const action = url.searchParams.get("action")?.trim();
    if (action === "authorize") {
      const returnTo = getSafeReturnTo(url.searchParams.get("returnTo"));
      const redirectUri =
        url.searchParams.get("redirectUri")?.trim() ||
        `${url.origin}/api/auth/sso/callback`;
      const loginHint = url.searchParams.get("loginHint")?.trim() || undefined;
      const authRequest = buildOidcAuthorizationUrl({
        redirectUri,
        loginHint,
      });

      if (!authRequest) {
        return jsonError(
          "Enterprise OIDC SSO is not configured. Set AUTH_OIDC_ISSUER and AUTH_OIDC_CLIENT_ID to enable Okta/Entra redirect.",
          400,
          { authMode }
        );
      }

      const signedState = signOidcStateCookie({
        state: authRequest.state,
        nonce: authRequest.nonce,
        redirectUri,
        returnTo,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });

      const wantsJson = url.searchParams.get("format") === "json";
      const response = wantsJson
        ? NextResponse.json({
            authorizeUrl: authRequest.url,
            issuer: authRequest.issuer,
            state: authRequest.state,
            authMode,
          })
        : NextResponse.redirect(authRequest.url);

      response.cookies.set(
        OIDC_STATE_COOKIE_NAME,
        signedState,
        getSessionCookieOptions(request, 10 * 60)
      );
      response.headers.set("Cache-Control", "no-store, max-age=0");
      return response;
    }

    const oidcError = url.searchParams.get("error");
    if (oidcError) {
      const errorDesc =
        url.searchParams.get("error_description") ?? "SSO authorization denied";
      logWarn("OIDC IdP returned error on callback", {
        requestId,
        route: "/api/auth/sso/callback",
        oidcError,
        errorDesc,
      });
      return jsonError(`OIDC SSO error: ${errorDesc}`, 401, { oidcError });
    }

    const code = url.searchParams.get("code")?.trim();
    const state = url.searchParams.get("state")?.trim();

    if (!code) {
      return jsonError(
        "Missing OIDC authorization code in SSO callback.",
        400,
        { authMode }
      );
    }

    const cookies = parseCookieHeader(request.headers.get("cookie"));
    const storedState = verifyOidcStateCookie(cookies[OIDC_STATE_COOKIE_NAME]);
    if (cookies[OIDC_STATE_COOKIE_NAME] && (!storedState || storedState.state !== state)) {
      logWarn("OIDC callback failed state validation", {
        requestId,
        route: "/api/auth/sso/callback",
      });
      return jsonError("Invalid or expired OIDC state parameter.", 403);
    }

    let claims: OidcClaims;
    if (authMode.oidcConfigured) {
      claims = await exchangeOidcCodeAndValidateClaims({
        code,
        redirectUri:
          storedState?.redirectUri ?? `${url.origin}/api/auth/sso/callback`,
        expectedNonce: storedState?.nonce,
      });
    } else {
      const demoEmail = url.searchParams.get("email")?.trim();
      const demoSub = url.searchParams.get("sub")?.trim();
      const demoGroup = url.searchParams.get("group")?.trim();
      if (!demoEmail && !demoSub && !demoGroup) {
        return jsonError(
          "OIDC issuer is not configured; supply demo email, sub, or group in LOCAL_IDP_DEMO mode or configure AUTH_OIDC_ISSUER + AUTH_OIDC_CLIENT_ID.",
          400,
          { authMode }
        );
      }
      claims = {
        sub: demoSub || `oidc|demo|${demoEmail ?? "user"}`,
        email: demoEmail,
        groups: demoGroup ? [demoGroup] : [],
      };
    }

    const acceptsHtml = (request.headers.get("accept") ?? "").includes(
      "text/html"
    );
    const wantsJson = url.searchParams.get("format") === "json";

    return finalizeSsoLoginResponse({
      request,
      requestId,
      claims,
      returnTo: storedState?.returnTo ?? "/",
      redirectOnSuccess: acceptsHtml && !wantsJson,
    });
  } catch (error) {
    logError("GET /api/auth/sso/callback failed", error, {
      requestId,
      route: "/api/auth/sso/callback",
    });
    return jsonError("OIDC SSO callback verification failed", 401);
  }
}

export async function POST(request: Request) {
  const requestId = getRequestId(request);
  const url = new URL(request.url);
  const authMode = getAuthModeInfo();

  try {
    const contentType = request.headers.get("content-type") ?? "";
    let payload: Record<string, unknown> = {};

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const formText = await request.text();
      const formParams = new URLSearchParams(formText);
      payload = Object.fromEntries(formParams.entries());
    } else {
      const jsonBody = await request.json().catch(() => null);
      if (jsonBody && typeof jsonBody === "object" && !Array.isArray(jsonBody)) {
        payload = jsonBody as Record<string, unknown>;
      }
    }

    const code =
      typeof payload.code === "string" ? payload.code.trim() : undefined;
    const state =
      typeof payload.state === "string" ? payload.state.trim() : undefined;
    const idToken =
      typeof payload.id_token === "string"
        ? payload.id_token.trim()
        : typeof payload.idToken === "string"
          ? payload.idToken.trim()
          : undefined;
    const redirectUri =
      typeof payload.redirectUri === "string" && payload.redirectUri.trim()
        ? payload.redirectUri.trim()
        : `${url.origin}/api/auth/sso/callback`;

    const cookies = parseCookieHeader(request.headers.get("cookie"));
    const storedState = verifyOidcStateCookie(cookies[OIDC_STATE_COOKIE_NAME]);
    if (cookies[OIDC_STATE_COOKIE_NAME] && (!storedState || storedState.state !== state)) {
      return jsonError("Invalid or expired OIDC state parameter.", 403);
    }

    let claims: OidcClaims;

    if (authMode.oidcConfigured) {
      if (code) {
        claims = await exchangeOidcCodeAndValidateClaims({
          code,
          redirectUri: storedState?.redirectUri ?? redirectUri,
          expectedNonce: storedState?.nonce,
        });
      } else if (idToken) {
        claims = await validateOidcIdToken(idToken, {
          expectedIssuer: authMode.issuer ?? undefined,
          expectedClientId: process.env.AUTH_OIDC_CLIENT_ID,
          expectedNonce: storedState?.nonce,
          requireSignatureVerification: true,
        });
      } else {
        return jsonError(
          "OIDC SSO callback requires authorization code or signed id_token.",
          400
        );
      }
    } else if (idToken) {
      claims = await validateOidcIdToken(idToken, {
        expectedNonce: storedState?.nonce,
        requireSignatureVerification: false,
      });
    } else {
      const email =
        typeof payload.email === "string" ? payload.email.trim() : undefined;
      const sub =
        typeof payload.sub === "string" ? payload.sub.trim() : undefined;
      const name =
        typeof payload.name === "string" ? payload.name.trim() : undefined;
      const groups = Array.isArray(payload.groups)
        ? payload.groups.filter((g): g is string => typeof g === "string")
        : typeof payload.group === "string"
          ? [payload.group]
          : [];
      const roles = Array.isArray(payload.roles)
        ? payload.roles.filter((r): r is string => typeof r === "string")
        : [];

      if (!email && !sub && groups.length === 0 && roles.length === 0) {
        return jsonError(
          "Provide OIDC code, id_token, or local demo claims (email/sub/groups).",
          400,
          { authMode }
        );
      }

      claims = {
        sub: sub || `oidc|demo|${email ?? "meridian-user"}`,
        email,
        name,
        groups,
        roles,
      };
    }

    return finalizeSsoLoginResponse({
      request,
      requestId,
      claims,
      returnTo: storedState?.returnTo ?? "/",
      redirectOnSuccess: false,
    });
  } catch (error) {
    logError("POST /api/auth/sso/callback failed", error, {
      requestId,
      route: "/api/auth/sso/callback",
    });
    return jsonError("OIDC SSO callback processing failed", 401);
  }
}
