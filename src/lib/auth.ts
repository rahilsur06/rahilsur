import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
  type JsonWebKey as NodeJsonWebKey,
} from "crypto";
import { ClearanceLevel, PersonaRole, type UserPersona } from "@prisma/client";
import { NextResponse } from "next/server";
import { BRAND_CONFIG } from "@/config/brand";
import { jsonError } from "@/lib/api-response";
import { getRequestId, logWarn } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getSecret } from "@/lib/secrets";

export const SESSION_COOKIE_NAME = "info_cloud_session";
export const OIDC_STATE_COOKIE_NAME = "info_cloud_oidc_state";
export const DEFAULT_SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours

const LOCAL_DEV_FALLBACK_SECRET = createHash("sha256")
  .update("info-cloud-control-plane-local-dev-session-secret-v1")
  .digest("hex");

let warnedMissingSessionSecret = false;

export type SessionAuthMethod =
  | "SIGNED_COOKIE"
  | "OIDC_SSO"
  | "AGENT_BEARER_KEY";

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: PersonaRole;
  department: string;
  clearanceLevel: ClearanceLevel;
  isDataOwner: boolean;
  mfaEnabled: boolean;
  ssoSubject: string | null;
  authMethod: SessionAuthMethod;
  issuedAt: number;
  expiresAt: number;
};

export type SignSessionInput = {
  id: string;
  name: string;
  email: string;
  role: PersonaRole;
  department: string;
  clearanceLevel: ClearanceLevel;
  isDataOwner?: boolean;
  mfaEnabled?: boolean;
  ssoSubject?: string | null;
  authMethod?: SessionAuthMethod;
  issuedAt?: number;
  expiresAt?: number;
};

export type AuthModeInfo = {
  mode: "OIDC_ENTERPRISE_SSO" | "LOCAL_IDP_DEMO";
  oidcConfigured: boolean;
  issuer: string | null;
  clientIdConfigured: boolean;
  agentApiKeyConfigured: boolean;
  usingFallbackSessionSecret: boolean;
  cookieName: string;
  ssoProviders: string[];
};

export type RoleSessionResult =
  | { session: SessionUser; response?: never }
  | { session?: never; response: NextResponse };

export type OidcDiscoveryMetadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri?: string;
};

export type OidcClaims = {
  sub: string;
  email?: string;
  name?: string;
  groups?: string[];
  roles?: string[];
  department?: string;
  amr?: string[];
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nonce?: string;
};

export type OidcStatePayload = {
  state: string;
  nonce: string;
  redirectUri: string;
  returnTo: string;
  expiresAt: number;
};

function getSessionSecret(): string {
  const configured = getSecret("AUTH_SESSION_SECRET");
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (configured && configured.length > 0) {
    return createHash("sha256").update(configured).digest("hex");
  }

  if (process.env.NODE_ENV === "production" && !warnedMissingSessionSecret) {
    warnedMissingSessionSecret = true;
    logWarn(
      "AUTH_SESSION_SECRET is not configured; using deterministic fallback secret. Configure AUTH_SESSION_SECRET in production.",
      { component: "auth" }
    );
  }
  return LOCAL_DEV_FALLBACK_SECRET;
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function signPayloadString(encodedPayload: string): string {
  return createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
}

export function buildSessionUserFromPersona(
  persona: UserPersona,
  authMethod: SessionAuthMethod = "SIGNED_COOKIE",
  ttlSeconds = DEFAULT_SESSION_TTL_SECONDS
): SessionUser {
  const now = Date.now();

  return {
    id: persona.id,
    name: persona.name,
    email: persona.email,
    role: persona.role,
    department: persona.department,
    clearanceLevel: persona.clearanceLevel,
    isDataOwner: persona.isDataOwner,
    mfaEnabled: persona.mfaEnabled,
    ssoSubject: persona.ssoSubject,
    authMethod,
    issuedAt: now,
    expiresAt: now + ttlSeconds * 1000,
  };
}

export function signSessionCookie(
  user: SignSessionInput,
  ttlSeconds = DEFAULT_SESSION_TTL_SECONDS
): string {
  const now = Date.now();
  const payload: SessionUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    department: user.department,
    clearanceLevel: user.clearanceLevel,
    isDataOwner: Boolean(user.isDataOwner),
    mfaEnabled: user.mfaEnabled ?? true,
    ssoSubject: user.ssoSubject ?? null,
    authMethod: user.authMethod ?? "SIGNED_COOKIE",
    issuedAt: user.issuedAt ?? now,
    expiresAt: user.expiresAt ?? now + ttlSeconds * 1000,
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const signature = signPayloadString(encodedPayload);
  return `${encodedPayload}.${signature}`;
}

export function verifySessionCookie(
  cookieValue: string | undefined | null
): SessionUser | null {
  if (!cookieValue || typeof cookieValue !== "string") {
    return null;
  }

  const parts = cookieValue.trim().split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) {
    return null;
  }

  const expectedSignature = signPayloadString(encodedPayload);
  if (!constantTimeStringEqual(providedSignature, expectedSignature)) {
    return null;
  }

  try {
    const rawJson = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const parsed = JSON.parse(rawJson) as Partial<SessionUser>;

    if (
      !parsed ||
      typeof parsed.id !== "string" ||
      typeof parsed.name !== "string" ||
      typeof parsed.email !== "string" ||
      typeof parsed.department !== "string" ||
      typeof parsed.expiresAt !== "number" ||
      typeof parsed.issuedAt !== "number"
    ) {
      return null;
    }

    if (
      !parsed.role ||
      !Object.values(PersonaRole).includes(parsed.role) ||
      !parsed.clearanceLevel ||
      !Object.values(ClearanceLevel).includes(parsed.clearanceLevel)
    ) {
      return null;
    }

    if (Date.now() >= parsed.expiresAt) {
      return null;
    }

    return {
      id: parsed.id,
      name: parsed.name,
      email: parsed.email,
      role: parsed.role,
      department: parsed.department,
      clearanceLevel: parsed.clearanceLevel,
      isDataOwner: Boolean(parsed.isDataOwner),
      mfaEnabled: parsed.mfaEnabled ?? true,
      ssoSubject:
        typeof parsed.ssoSubject === "string" ? parsed.ssoSubject : null,
      authMethod: parsed.authMethod ?? "SIGNED_COOKIE",
      issuedAt: parsed.issuedAt,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

export function parseCookieHeader(
  cookieHeader: string | null | undefined
): Record<string, string> {
  if (!cookieHeader) return {};
  const cookies: Record<string, string> = {};
  for (const segment of cookieHeader.split(";")) {
    const eqIndex = segment.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = segment.slice(0, eqIndex).trim();
    const rawVal = segment.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function extractSessionCookieFromRequest(
  request: Request
): string | undefined {
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  return cookies[SESSION_COOKIE_NAME];
}

export function getSessionCookieOptions(
  request: Request,
  maxAgeSeconds = DEFAULT_SESSION_TTL_SECONDS
): {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  secure: boolean;
  maxAge: number;
} {
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  let isHttps = forwardedProto === "https";
  if (!isHttps) {
    try {
      isHttps = new URL(request.url).protocol === "https:";
    } catch {
      isHttps = false;
    }
  }

  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isHttps,
    maxAge: maxAgeSeconds,
  };
}

async function resolveAiAgentSession(): Promise<SessionUser> {
  try {
    const dbAgent = await prisma.userPersona.findFirst({
      where: { role: PersonaRole.AI_AGENT },
    });
    if (dbAgent) {
      return buildSessionUserFromPersona(dbAgent, "AGENT_BEARER_KEY");
    }
  } catch {
    // Fall back to static agent descriptor if DB is temporarily unreachable
  }

  const fallbackAgent =
    BRAND_CONFIG.personas.find((p) => p.id === "AI_AGENT") ??
    BRAND_CONFIG.personas[BRAND_CONFIG.personas.length - 1];

  const now = Date.now();
  return {
    id: "ai-agent-service-account",
    name: fallbackAgent.memberName,
    email: "copilot-svc@meridian-group.com",
    role: PersonaRole.AI_AGENT,
    department: fallbackAgent.department,
    clearanceLevel: fallbackAgent.clearanceLevel as ClearanceLevel,
    isDataOwner: false,
    mfaEnabled: true,
    ssoSubject: "spn|meridian|copilot-svc",
    authMethod: "AGENT_BEARER_KEY",
    issuedAt: now,
    expiresAt: now + DEFAULT_SESSION_TTL_SECONDS * 1000,
  };
}

/**
 * Resolves an authenticated session from either:
 * 1) `Authorization: Bearer <AGENT_API_KEY>` (for AI_AGENT automation clients), or
 * 2) Signed HttpOnly `info_cloud_session` cookie.
 */
export async function resolveAuthenticatedSession(
  request: Request
): Promise<SessionUser | null> {
  const authHeader = request.headers.get("authorization")?.trim();
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match) {
      return null;
    }
    const providedKey = match[1]?.trim();
    const configuredAgentKey = getSecret("AGENT_API_KEY");
    if (
      !providedKey ||
      !configuredAgentKey ||
      !constantTimeStringEqual(providedKey, configuredAgentKey)
    ) {
      return null;
    }
    return resolveAiAgentSession();
  }

  const cookieToken = extractSessionCookieFromRequest(request);
  return verifySessionCookie(cookieToken);
}

/**
 * Server-enforced RBAC guard returning `{ session }` when authorized or
 * `{ response: NextResponse }` (HTTP 401/403) when denied.
 */
export async function requireRoleSession(
  request: Request,
  allowedRoles?: readonly PersonaRole[],
  options?: { requireDataOwner?: boolean }
): Promise<RoleSessionResult> {
  const session = await resolveAuthenticatedSession(request);
  const requestId = getRequestId(request);

  if (!session) {
    logWarn("Unauthenticated API access blocked", {
      requestId,
      route: request.url,
    });
    return {
      response: jsonError(
        "Authentication required. Sign in via /api/auth/login or provide an authorized Agent Bearer key.",
        401
      ),
    };
  }

  if (
    allowedRoles &&
    allowedRoles.length > 0 &&
    !allowedRoles.includes(session.role)
  ) {
    logWarn("RBAC role check denied request", {
      requestId,
      route: request.url,
      actorId: session.id,
      personaRole: session.role,
      allowedRoles,
    });
    return {
      response: jsonError(
        `Forbidden: persona role ${session.role} is not authorized for this action.`,
        403,
        {
          requiredRoles: allowedRoles,
          currentRole: session.role,
        }
      ),
    };
  }

  if (options?.requireDataOwner && !session.isDataOwner) {
    logWarn("Data Owner authorization denied request", {
      requestId,
      route: request.url,
      actorId: session.id,
      personaRole: session.role,
    });
    return {
      response: jsonError(
        "Forbidden: designated Data Owner sign-off privilege is required.",
        403,
        { requireDataOwner: true, currentRole: session.role }
      ),
    };
  }

  return { session };
}

export function getAuthModeInfo(): AuthModeInfo {
  const issuer = getSecret("AUTH_OIDC_ISSUER")?.trim() || null;
  const clientId = getSecret("AUTH_OIDC_CLIENT_ID")?.trim() || null;
  const oidcConfigured = Boolean(issuer && clientId);

  return {
    mode: oidcConfigured ? "OIDC_ENTERPRISE_SSO" : "LOCAL_IDP_DEMO",
    oidcConfigured,
    issuer,
    clientIdConfigured: Boolean(clientId),
    agentApiKeyConfigured: Boolean(getSecret("AGENT_API_KEY")),
    usingFallbackSessionSecret: !getSecret("AUTH_SESSION_SECRET"),
    cookieName: SESSION_COOKIE_NAME,
    ssoProviders: oidcConfigured
      ? ["Okta Workforce Identity", "Microsoft Entra ID", "OIDC"]
      : ["Local IdP Demo (Persona Sign-In)"],
  };
}

export function signOidcStateCookie(payload: OidcStatePayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = signPayloadString(encoded);
  return `${encoded}.${sig}`;
}

export function verifyOidcStateCookie(
  cookieValue: string | undefined | null
): OidcStatePayload | null {
  if (!cookieValue) return null;
  const parts = cookieValue.trim().split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = signPayloadString(encoded);
  if (!constantTimeStringEqual(providedSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as Partial<OidcStatePayload>;
    if (
      !parsed ||
      typeof parsed.state !== "string" ||
      typeof parsed.nonce !== "string" ||
      typeof parsed.redirectUri !== "string" ||
      typeof parsed.returnTo !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }
    if (Date.now() >= parsed.expiresAt) {
      return null;
    }
    return parsed as OidcStatePayload;
  } catch {
    return null;
  }
}

export function buildOidcAuthorizationUrl(params: {
  redirectUri: string;
  state?: string;
  nonce?: string;
  loginHint?: string;
}): {
  url: string;
  state: string;
  nonce: string;
  issuer: string;
} | null {
  const issuer = getSecret("AUTH_OIDC_ISSUER")?.trim();
  const clientId = getSecret("AUTH_OIDC_CLIENT_ID")?.trim();
  if (!issuer || !clientId) {
    return null;
  }

  const state = params.state ?? randomBytes(24).toString("base64url");
  const nonce = params.nonce ?? randomBytes(24).toString("base64url");
  const normalizedIssuer = issuer.replace(/\/+$/, "");

  const explicitAuthorizeUrl = getSecret("AUTH_OIDC_AUTHORIZE_URL")?.trim();
  const isEntra =
    normalizedIssuer.includes("login.microsoftonline.com") ||
    normalizedIssuer.includes("sts.windows.net");
  const defaultAuthorizeEndpoint = isEntra
    ? `${normalizedIssuer.replace(/\/v2\.0$/, "")}/oauth2/v2.0/authorize`
    : normalizedIssuer.includes("/oauth2/")
      ? `${normalizedIssuer}/v1/authorize`
      : `${normalizedIssuer}/authorize`;

  const authorizeUrl = new URL(
    explicitAuthorizeUrl || defaultAuthorizeEndpoint
  );
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("redirect_uri", params.redirectUri);
  authorizeUrl.searchParams.set("scope", "openid profile email");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("nonce", nonce);
  if (params.loginHint) {
    authorizeUrl.searchParams.set("login_hint", params.loginHint);
  }

  return {
    url: authorizeUrl.toString(),
    state,
    nonce,
    issuer: normalizedIssuer,
  };
}

export async function discoverOidcMetadata(
  issuer: string
): Promise<OidcDiscoveryMetadata | null> {
  const normalized = issuer.replace(/\/+$/, "");
  const discoveryUrl = normalized.endsWith("/.well-known/openid-configuration")
    ? normalized
    : `${normalized}/.well-known/openid-configuration`;

  try {
    const res = await fetch(discoveryUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const metadata = (await res.json()) as Partial<OidcDiscoveryMetadata>;
    if (
      !metadata.issuer ||
      !metadata.authorization_endpoint ||
      !metadata.token_endpoint
    ) {
      return null;
    }
    return metadata as OidcDiscoveryMetadata;
  } catch {
    return null;
  }
}

type JwkWithKid = NodeJsonWebKey & {
  kid?: string;
  use?: string;
  alg?: string;
};

async function verifyJwtWithJwks(
  jwtToken: string,
  jwksUri: string | undefined
): Promise<boolean> {
  if (!jwksUri) {
    return false;
  }

  const segments = jwtToken.split(".");
  if (segments.length !== 3) {
    return false;
  }

  const [headerB64, payloadB64, signatureB64] = segments;
  if (!headerB64 || !payloadB64 || !signatureB64) {
    return false;
  }

  let header: { kid?: string; alg?: string };
  try {
    header = JSON.parse(
      Buffer.from(headerB64, "base64url").toString("utf8")
    ) as { kid?: string; alg?: string };
  } catch {
    return false;
  }

  const res = await fetch(jwksUri, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(5000),
    cache: "no-store",
  });
  if (!res.ok) return false;

  const jwks = (await res.json()) as { keys?: JwkWithKid[] };
  const keys = Array.isArray(jwks.keys) ? jwks.keys : [];
  const matchingKey =
    keys.find((k) => (header.kid ? k.kid === header.kid : true)) ?? keys[0];
  if (!matchingKey) {
    return false;
  }

  const publicKey = createPublicKey({
    key: matchingKey,
    format: "jwk",
  });
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signatureBytes = Buffer.from(signatureB64, "base64url");

  const alg = header.alg ?? "RS256";
  const digestAlg = alg.endsWith("384")
    ? "sha384"
    : alg.endsWith("512")
      ? "sha512"
      : "sha256";

  return verifySignature(digestAlg, signingInput, publicKey, signatureBytes);
}

export async function validateOidcIdToken(
  idToken: string,
  options: {
    expectedIssuer?: string;
    expectedClientId?: string;
    expectedNonce?: string;
    jwksUri?: string;
    requireSignatureVerification?: boolean;
  }
): Promise<OidcClaims> {
  const segments = idToken.split(".");
  if (segments.length !== 3) {
    throw new Error("Malformed OIDC ID token");
  }

  const payloadRaw = Buffer.from(segments[1], "base64url").toString("utf8");
  const claims = JSON.parse(payloadRaw) as OidcClaims;

  if (!claims.sub || typeof claims.sub !== "string") {
    throw new Error("OIDC ID token missing sub claim");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === "number" && claims.exp + 30 < nowSec) {
    throw new Error("OIDC ID token has expired");
  }

  if (options.expectedIssuer && claims.iss) {
    const cleanExpected = options.expectedIssuer.replace(/\/+$/, "");
    const cleanActual = claims.iss.replace(/\/+$/, "");
    if (cleanActual !== cleanExpected) {
      throw new Error("OIDC ID token issuer mismatch");
    }
  }

  if (options.expectedClientId && claims.aud) {
    const audList = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audList.includes(options.expectedClientId)) {
      throw new Error("OIDC ID token audience mismatch");
    }
  }

  if (options.expectedNonce && claims.nonce !== options.expectedNonce) {
    throw new Error("OIDC ID token nonce mismatch");
  }

  if (options.jwksUri) {
    const signatureValid = await verifyJwtWithJwks(idToken, options.jwksUri);
    if (!signatureValid) {
      throw new Error("OIDC ID token JWKS signature verification failed");
    }
  } else if (options.requireSignatureVerification) {
    throw new Error("OIDC JWKS URI is required for signature verification");
  }

  return claims;
}

export async function exchangeOidcCodeAndValidateClaims(params: {
  code: string;
  redirectUri: string;
  expectedNonce?: string;
}): Promise<OidcClaims> {
  const issuer = getSecret("AUTH_OIDC_ISSUER")?.trim();
  const clientId = getSecret("AUTH_OIDC_CLIENT_ID")?.trim();
  const clientSecret = getSecret("AUTH_OIDC_CLIENT_SECRET")?.trim();

  if (!issuer || !clientId) {
    throw new Error("OIDC issuer and client ID are not configured");
  }

  const discovery = await discoverOidcMetadata(issuer);
  const normalizedIssuer = issuer.replace(/\/+$/, "");
  const tokenEndpoint =
    getSecret("AUTH_OIDC_TOKEN_URL")?.trim() ??
    discovery?.token_endpoint ??
    `${normalizedIssuer}/oauth2/v2.0/token`;

  const bodyParams = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
  });

  const tokenRes = await fetch(tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: bodyParams.toString(),
    signal: AbortSignal.timeout(7000),
    cache: "no-store",
  });

  if (!tokenRes.ok) {
    throw new Error(`OIDC token exchange failed with status ${tokenRes.status}`);
  }

  const tokenData = (await tokenRes.json()) as {
    id_token?: string;
    access_token?: string;
  };

  if (!tokenData.id_token) {
    throw new Error("OIDC token endpoint did not return an id_token");
  }

  const claims = await validateOidcIdToken(tokenData.id_token, {
    expectedIssuer: discovery?.issuer ?? issuer,
    expectedClientId: clientId,
    expectedNonce: params.expectedNonce,
    jwksUri: discovery?.jwks_uri,
    requireSignatureVerification: Boolean(discovery?.jwks_uri),
  });

  if (!claims.email && tokenData.access_token && discovery?.userinfo_endpoint) {
    const userInfoRes = await fetch(discovery.userinfo_endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (userInfoRes.ok) {
      const userInfo = (await userInfoRes.json()) as Partial<OidcClaims>;
      return {
        ...claims,
        email: userInfo.email ?? claims.email,
        name: userInfo.name ?? claims.name,
        groups: userInfo.groups ?? claims.groups,
        roles: userInfo.roles ?? claims.roles,
        department: userInfo.department ?? claims.department,
      };
    }
  }

  return claims;
}

export function mapOidcClaimsToPersonaRole(claims: OidcClaims): {
  role: PersonaRole;
  clearanceLevel: ClearanceLevel;
  isDataOwner: boolean;
} {
  const groupTokens = [
    ...(claims.groups ?? []),
    ...(claims.roles ?? []),
  ].map((g) => g.toLowerCase());

  if (
    groupTokens.some(
      (g) =>
        g.includes("data-owner") ||
        g.includes("data_owner") ||
        g.includes("steward")
    )
  ) {
    return {
      role: PersonaRole.DATA_ENGINEER,
      clearanceLevel: ClearanceLevel.RESTRICTED_PII,
      isDataOwner: true,
    };
  }

  if (
    groupTokens.some(
      (g) =>
        g.includes("engineer") ||
        g.includes("platform-admin") ||
        g.includes("admin")
    )
  ) {
    return {
      role: PersonaRole.DATA_ENGINEER,
      clearanceLevel: ClearanceLevel.RESTRICTED_PII,
      isDataOwner: false,
    };
  }

  if (
    groupTokens.some((g) => g.includes("scientist") || g.includes("ml-risk"))
  ) {
    return {
      role: PersonaRole.DATA_SCIENTIST,
      clearanceLevel: ClearanceLevel.CONFIDENTIAL,
      isDataOwner: false,
    };
  }

  if (
    groupTokens.some((g) => g.includes("analyst") || g.includes("finance"))
  ) {
    return {
      role: PersonaRole.ANALYST,
      clearanceLevel: ClearanceLevel.CONFIDENTIAL,
      isDataOwner: false,
    };
  }

  if (
    groupTokens.some((g) => g.includes("agent") || g.includes("service-account"))
  ) {
    return {
      role: PersonaRole.AI_AGENT,
      clearanceLevel: ClearanceLevel.INTERNAL,
      isDataOwner: false,
    };
  }

  return {
    role: PersonaRole.BUSINESS_USER,
    clearanceLevel: ClearanceLevel.INTERNAL,
    isDataOwner: false,
  };
}
