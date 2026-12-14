import { ClearanceLevel, CloudProvider, PersonaRole, RiskTier } from "@prisma/client";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { POST as adaptersPOST } from "@/app/api/adapters/route";
import { POST as remediatePOST } from "@/app/api/adapters/[id]/remediate/route";
import { POST as testAdapterPOST } from "@/app/api/adapters/[id]/test/route";
import { POST as askPOST } from "@/app/api/ask/route";
import { GET as auditGET } from "@/app/api/audit/route";
import { GET as verifyAuditGET } from "@/app/api/audit/verify/route";
import { GET as getAuthSession } from "@/app/api/auth/session/route";
import { POST as reviewPOST } from "@/app/api/build-requests/[id]/review/route";
import { POST as contextPOST } from "@/app/api/context/route";
import { GET as getHealth } from "@/app/api/health/route";
import { getAdapterExecutionMode, getCloudDriver } from "@/lib/adapters/drivers";
import { analyzePromptGovernance } from "@/lib/ai/semantic-engine";
import { computeAuditEntryHash, verifyAuditChain } from "@/lib/audit";
import {
  SESSION_COOKIE_NAME,
  getAuthModeInfo,
  requireRoleSession,
  resolveAuthenticatedSession,
  signSessionCookie,
  verifySessionCookie,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, resetRateLimitStore } from "@/lib/rate-limit";
import { parseSecretRef, redactSecrets } from "@/lib/secrets";
import { middleware } from "@/middleware";

function cookieHeaderForPersona(persona: {
  id: string;
  name: string;
  email: string;
  role: PersonaRole;
  department: string;
  clearanceLevel: ClearanceLevel;
  isDataOwner?: boolean;
  mfaEnabled?: boolean;
}): string {
  const token = signSessionCookie({
    id: persona.id,
    name: persona.name,
    email: persona.email,
    role: persona.role,
    department: persona.department,
    clearanceLevel: persona.clearanceLevel,
    isDataOwner: Boolean(persona.isDataOwner),
    mfaEnabled: persona.mfaEnabled ?? true,
  });
  return `${SESSION_COOKIE_NAME}=${token}`;
}

describe("enterprise security: HMAC sessions, RBAC & Bearer keys", () => {
  it("signs and verifies HMAC-SHA256 session cookies and rejects tampering", () => {
    const token = signSessionCookie({
      id: "persona_eng_1",
      name: "David Chen",
      email: "david.chen@meridian-group.com",
      role: PersonaRole.DATA_ENGINEER,
      department: "Enterprise Data Platform",
      clearanceLevel: ClearanceLevel.RESTRICTED_PII,
      isDataOwner: false,
      mfaEnabled: true,
    });

    const verified = verifySessionCookie(token);
    expect(verified).not.toBeNull();
    expect(verified?.role).toBe(PersonaRole.DATA_ENGINEER);
    expect(verified?.clearanceLevel).toBe(ClearanceLevel.RESTRICTED_PII);

    const [payload, sig] = token.split(".");
    expect(verifySessionCookie(`${payload}.tampered_sig`)).toBeNull();
    expect(verifySessionCookie(`tampered_${payload}.${sig}`)).toBeNull();

    const expired = signSessionCookie({
      id: "persona_expired",
      name: "Priya Nair",
      email: "priya.nair@meridian-group.com",
      role: PersonaRole.BUSINESS_USER,
      department: "Global Retail Operations",
      clearanceLevel: ClearanceLevel.INTERNAL,
      issuedAt: Date.now() - 20_000,
      expiresAt: Date.now() - 10_000,
    });
    expect(verifySessionCookie(expired)).toBeNull();
  });

  it("enforces requireRoleSession 401/403 boundaries for cookie and Bearer tokens", async () => {
    const unauthReq = new Request("http://localhost:3000/api/build-requests/1/review", {
      method: "POST",
    });
    const unauthRes = await requireRoleSession(unauthReq, [PersonaRole.DATA_ENGINEER]);
    expect(unauthRes.session).toBeUndefined();
    expect(unauthRes.response?.status).toBe(401);

    const bizCookie = signSessionCookie({
      id: "persona_biz",
      name: "Priya Nair",
      email: "priya.nair@meridian-group.com",
      role: PersonaRole.BUSINESS_USER,
      department: "Global Retail Operations",
      clearanceLevel: ClearanceLevel.INTERNAL,
    });
    const bizReq = new Request("http://localhost:3000/api/build-requests/1/review", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${bizCookie}` },
    });
    const forbiddenRes = await requireRoleSession(bizReq, [PersonaRole.DATA_ENGINEER]);
    expect(forbiddenRes.response?.status).toBe(403);

    const engCookie = signSessionCookie({
      id: "persona_eng",
      name: "David Chen",
      email: "david.chen@meridian-group.com",
      role: PersonaRole.DATA_ENGINEER,
      department: "Enterprise Data Platform",
      clearanceLevel: ClearanceLevel.RESTRICTED_PII,
      isDataOwner: false,
    });
    const engReq = new Request("http://localhost:3000/api/build-requests/1/review", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${engCookie}` },
    });
    const engAllowed = await requireRoleSession(engReq, [PersonaRole.DATA_ENGINEER]);
    expect(engAllowed.session?.role).toBe(PersonaRole.DATA_ENGINEER);

    const ownerRequired = await requireRoleSession(
      engReq,
      [PersonaRole.DATA_ENGINEER],
      { requireDataOwner: true }
    );
    expect(ownerRequired.response?.status).toBe(403);

    const prevKey = process.env.AGENT_API_KEY;
    process.env.AGENT_API_KEY = "test_agent_bearer_secret_12345";
    try {
      const validBearerReq = new Request("http://localhost:3000/api/ask", {
        headers: { authorization: "Bearer test_agent_bearer_secret_12345" },
      });
      const agentSession = await resolveAuthenticatedSession(validBearerReq);
      expect(agentSession?.role).toBe(PersonaRole.AI_AGENT);
      expect(agentSession?.authMethod).toBe("AGENT_BEARER_KEY");

      const badBearerReq = new Request("http://localhost:3000/api/ask", {
        headers: { authorization: "Bearer wrong_key" },
      });
      expect(await resolveAuthenticatedSession(badBearerReq)).toBeNull();
    } finally {
      if (prevKey === undefined) {
        delete process.env.AGENT_API_KEY;
      } else {
        process.env.AGENT_API_KEY = prevKey;
      }
    }
  });

  it("reports auth mode accurately depending on OIDC configuration", () => {
    const info = getAuthModeInfo();
    expect(["LOCAL_IDP_DEMO", "OIDC_ENTERPRISE_SSO"]).toContain(info.mode);
    expect(info.cookieName).toBe(SESSION_COOKIE_NAME);
  });
});

describe("enterprise security: secrets redaction, rate limiter & middleware", () => {
  it("parses vault/cloud secret references and recursively redacts sensitive keys", () => {
    expect(parseSecretRef("vault://secret/data/snowflake#2")).toMatchObject({
      provider: "HASHICORP_VAULT",
      path: "secret/data/snowflake",
      version: "2",
    });
    expect(parseSecretRef("gcp-sm://projects/meridian/secrets/bq_token")).toMatchObject({
      provider: "GCP_SECRET_MANAGER",
    });
    expect(parseSecretRef("aws-sm://meridian/redshift/creds")).toMatchObject({
      provider: "AWS_SECRETS_MANAGER",
    });

    const sanitized = redactSecrets({
      adapter: "Snowflake",
      nested: {
        client_secret: "super-secret-value-xyz",
        accessToken: "ya29.real_token_value",
        safeRegion: "aws-us-east-1",
      },
    });
    expect(JSON.stringify(sanitized)).not.toContain("super-secret-value-xyz");
    expect(JSON.stringify(sanitized)).not.toContain("ya29.real_token_value");
    expect(sanitized.adapter).toBe("Snowflake");
    expect(sanitized.nested.safeRegion).toBe("aws-us-east-1");
  });

  it("enforces sliding-window rate limits and window recovery", () => {
    resetRateLimitStore();
    const baseNow = 1_700_000_000_000;

    expect(checkRateLimit("test-client", 2, 1000, baseNow).allowed).toBe(true);
    expect(checkRateLimit("test-client", 2, 1000, baseNow + 100).allowed).toBe(true);

    const blocked = checkRateLimit("test-client", 2, 1000, baseNow + 200);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);

    const recovered = checkRateLimit("test-client", 2, 1000, baseNow + 1200);
    expect(recovered.allowed).toBe(true);
  });

  it("applies security headers and blocks cross-origin mutating API CSRF calls in middleware", async () => {
    resetRateLimitStore();

    const validReq = new NextRequest("http://localhost:3000/api/health", {
      method: "GET",
    });
    const validRes = middleware(validReq);
    expect(validRes.status).toBe(200);
    expect(validRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(validRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(validRes.headers.get("x-request-id")).toBeTruthy();

    const csrfReq = new NextRequest("http://localhost:3000/api/ask", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "https://evil-attacker.example",
      },
    });
    const csrfRes = middleware(csrfReq);
    expect(csrfRes.status).toBe(403);
    const csrfJson = (await csrfRes.json()) as { error: string };
    expect(csrfJson.error).toContain("CSRF");
  });
});

describe("API hardening: RBAC routes, separation of duties, drivers, audit verify & pagination", () => {
  it("blocks BUSINESS_USER (403) and unauthenticated callers (401) across review, adapters, and context routes", async () => {
    const [bizUser, adapter, tier3Req] = await Promise.all([
      prisma.userPersona.findFirstOrThrow({
        where: { role: PersonaRole.BUSINESS_USER, isDataOwner: false },
      }),
      prisma.cloudAdapter.findFirstOrThrow(),
      prisma.buildRequest.findFirstOrThrow({
        where: { riskTier: RiskTier.TIER_3_REGULATORY_PII },
      }),
    ]);

    const bizCookie = cookieHeaderForPersona(bizUser);

    // Unauthenticated callers receive 401
    const unauthAdapterRes = await adaptersPOST(
      new Request("http://localhost:3000/api/adapters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(unauthAdapterRes.status).toBe(401);

    const unauthReviewRes = await reviewPOST(
      new Request(`http://localhost:3000/api/build-requests/${tier3Req.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "APPROVE" }),
      }),
      { params: Promise.resolve({ id: tier3Req.id }) }
    );
    expect(unauthReviewRes.status).toBe(401);

    // BUSINESS_USER receives 403 across every privileged route
    const reviewForbidden = await reviewPOST(
      new Request(`http://localhost:3000/api/build-requests/${tier3Req.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: bizCookie },
        body: JSON.stringify({ action: "APPROVE", signOffRole: "DATA_ENGINEER" }),
      }),
      { params: Promise.resolve({ id: tier3Req.id }) }
    );
    expect(reviewForbidden.status).toBe(403);

    const adapterCreateForbidden = await adaptersPOST(
      new Request("http://localhost:3000/api/adapters", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: bizCookie },
        body: JSON.stringify({
          provider: CloudProvider.TRINO_ICEBERG,
          displayName: "Trino Iceberg Lake",
          region: "us-east-1",
          nativeAgentName: "Trino SQL Agent",
        }),
      })
    );
    expect(adapterCreateForbidden.status).toBe(403);

    const adapterTestForbidden = await testAdapterPOST(
      new Request(`http://localhost:3000/api/adapters/${adapter.id}/test`, {
        method: "POST",
        headers: { cookie: bizCookie },
      }),
      { params: Promise.resolve({ id: adapter.id }) }
    );
    expect(adapterTestForbidden.status).toBe(403);

    const remediateForbidden = await remediatePOST(
      new Request(`http://localhost:3000/api/adapters/${adapter.id}/remediate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: bizCookie },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: adapter.id }) }
    );
    expect(remediateForbidden.status).toBe(403);

    const contextForbidden = await contextPOST(
      new Request("http://localhost:3000/api/context", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: bizCookie },
        body: JSON.stringify({
          key: "metric.test_forbidden",
          title: "Unauthorized Metric",
          type: "MEANING",
          definition: "Should be blocked for Business User sessions.",
          domain: "Finance",
          ownerName: "Priya Nair",
        }),
      })
    );
    expect(contextForbidden.status).toBe(403);
  });

  it("enforces Tier-3 Data Owner privilege and separation of duties across distinct identities", async () => {
    const [engineer, dataOwner, adapter, tier3Req] = await Promise.all([
      prisma.userPersona.findFirstOrThrow({
        where: { role: PersonaRole.DATA_ENGINEER },
      }),
      prisma.userPersona.findFirstOrThrow({
        where: { isDataOwner: true },
      }),
      prisma.cloudAdapter.findFirstOrThrow(),
      prisma.buildRequest.findFirstOrThrow({
        where: { riskTier: RiskTier.TIER_3_REGULATORY_PII },
      }),
    ]);

    const engCookie = cookieHeaderForPersona(engineer);
    const ownerCookie = cookieHeaderForPersona(dataOwner);

    // Data Engineer without isDataOwner cannot sign Data Owner slot -> 403
    const engAsOwner = await reviewPOST(
      new Request(`http://localhost:3000/api/build-requests/${tier3Req.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: engCookie },
        body: JSON.stringify({ action: "APPROVE", signOffRole: "DATA_OWNER" }),
      }),
      { params: Promise.resolve({ id: tier3Req.id }) }
    );
    expect(engAsOwner.status).toBe(403);

    // Data Owner without DATA_ENGINEER role cannot sign Data Engineer slot -> 403
    const ownerAsEngineer = await reviewPOST(
      new Request(`http://localhost:3000/api/build-requests/${tier3Req.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ action: "APPROVE", signOffRole: "DATA_ENGINEER" }),
      }),
      { params: Promise.resolve({ id: tier3Req.id }) }
    );
    expect(ownerAsEngineer.status).toBe(403);

    // Same verified identity cannot sign both Data Engineer and Data Owner on Tier-3
    const dualIdentityToken = signSessionCookie({
      id: engineer.id,
      name: engineer.name,
      email: engineer.email,
      role: PersonaRole.DATA_ENGINEER,
      department: engineer.department,
      clearanceLevel: ClearanceLevel.RESTRICTED_PII,
      isDataOwner: true,
    });

    const tempTier3 = await prisma.buildRequest.create({
      data: {
        requesterId: engineer.id,
        naturalLanguagePrompt: "Separation of duties verification fixture",
        intentSummary: "Temporary Tier-3 test fixture",
        proposedProductSlug: "prd_temp_sod_check_v1",
        proposedProductName: "Temporary SoD Verification",
        proposedDomain: "Risk & Compliance",
        resolutionPath: "BUILD_NEW",
        targetCloudId: adapter.id,
        riskTier: RiskTier.TIER_3_REGULATORY_PII,
        status: "AWAITING_DUAL_SIGNOFF",
        estimatedCostPer1kUsd: 0.08,
        agentPlanSteps: { steps: [], checks: [] },
        engineerApproval: {
          actorId: engineer.id,
          actorEmail: engineer.email,
          approvedBy: engineer.name,
          role: "DATA_ENGINEER",
          signedAt: new Date().toISOString(),
        },
      },
    });

    try {
      const sodRes = await reviewPOST(
        new Request(`http://localhost:3000/api/build-requests/${tempTier3.id}/review`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            cookie: `${SESSION_COOKIE_NAME}=${dualIdentityToken}`,
          },
          body: JSON.stringify({ action: "APPROVE", signOffRole: "DATA_OWNER" }),
        }),
        { params: Promise.resolve({ id: tempTier3.id }) }
      );
      expect(sodRes.status).toBe(403);
      const sodJson = (await sodRes.json()) as { error: string };
      expect(sodJson.error.toLowerCase()).toContain("separation of duties");
    } finally {
      await prisma.buildRequest.delete({ where: { id: tempTier3.id } });
    }
  });

  it("executes POST /api/adapters/[id]/test as DATA_ENGINEER and reports executionMode cleanly", async () => {
    const [engineer, adapter] = await Promise.all([
      prisma.userPersona.findFirstOrThrow({
        where: { role: PersonaRole.DATA_ENGINEER },
      }),
      prisma.cloudAdapter.findFirstOrThrow({
        where: { provider: CloudProvider.GCP_BIGQUERY },
      }),
    ]);

    const res = await testAdapterPOST(
      new Request(`http://localhost:3000/api/adapters/${adapter.id}/test`, {
        method: "POST",
        headers: { cookie: cookieHeaderForPersona(engineer) },
      }),
      { params: Promise.resolve({ id: adapter.id }) }
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: {
        provider: string;
        executionMode: string;
        connected: boolean;
        zeroDataMovedGb: number;
      };
      adapter: { connectionMode: string; executionMode: string };
    };
    expect(body.result.provider).toBe(CloudProvider.GCP_BIGQUERY);
    expect(body.result.connected).toBe(true);
    expect(body.result.zeroDataMovedGb).toBe(0);
    expect(["SANDBOX_SIMULATION", "LIVE_WAREHOUSE"]).toContain(body.result.executionMode);
    expect(body.adapter.connectionMode).toBe(body.result.executionMode);
  });

  it("ignores spoofed personaId on POST /api/ask and surfaces semantic engineMode & executionMode", async () => {
    const bizUser = await prisma.userPersona.findFirstOrThrow({
      where: { role: PersonaRole.BUSINESS_USER, isDataOwner: false },
    });

    const res = await askPOST(
      new Request("http://localhost:3000/api/ask", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: cookieHeaderForPersona(bizUser),
        },
        body: JSON.stringify({
          prompt: "Show enterprise active customer 360",
          personaId: "DATA_ENGINEER", // Attempted privilege escalation must be ignored
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      persona: { role: string };
      engineMode: string;
      executionMode: string;
      trace: {
        engineMode: string;
        executionMode: string;
        policyChecked: { actorClearance: string; wasRedacted?: boolean };
      };
      product: { wasRedacted?: boolean; sampleQueryResult: Array<Record<string, unknown>> };
    };

    expect(body.persona.role).toBe(PersonaRole.BUSINESS_USER);
    expect(body.trace.policyChecked.actorClearance).toBe(ClearanceLevel.INTERNAL);
    expect(body.product.wasRedacted).toBe(true);
    expect(body.product.sampleQueryResult[0]?.primary_contact_email).toBe("[REDACTED_PII]");
    expect(["LOCAL_BM25_SEMANTIC", "LIVE_LLM"]).toContain(body.trace.engineMode);
    expect(["SANDBOX_SIMULATION", "LIVE_WAREHOUSE"]).toContain(body.trace.executionMode);
  });

  it("paginates GET /api/audit with cursor and verifies intact hash chain via /api/audit/verify", async () => {
    const page1Res = await auditGET(
      new Request("http://localhost:3000/api/audit?limit=5")
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      logs: Array<{ id: string }>;
      total: number;
      nextCursor: string | null;
    };
    expect(page1.logs).toHaveLength(5);
    expect(page1.total).toBeGreaterThanOrEqual(48);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await auditGET(
      new Request(`http://localhost:3000/api/audit?limit=5&cursor=${page1.nextCursor}`)
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      logs: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(page2.logs).toHaveLength(5);
    const page1Ids = new Set(page1.logs.map((l) => l.id));
    expect(page2.logs.some((l) => page1Ids.has(l.id))).toBe(false);

    // Verify full audit hash chain via API route & direct helper (zero dirty unchained rows)
    const verifyRes = await verifyAuditGET(
      new Request("http://localhost:3000/api/audit/verify")
    );
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as {
      intact: boolean;
      verifiedCount: number;
      brokenEntryIds: string[];
      rootHash: string | null;
      latestHash: string | null;
    };
    expect(verifyBody.intact).toBe(true);
    expect(verifyBody.verifiedCount).toBeGreaterThanOrEqual(48);
    expect(verifyBody.brokenEntryIds).toEqual([]);
    expect(verifyBody.rootHash).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyBody.latestHash).toMatch(/^[a-f0-9]{64}$/);

    const directChain = await verifyAuditChain(prisma);
    expect(directChain.intact).toBe(true);
    expect(directChain.brokenEntryIds).toEqual([]);
  });

  it("verifies deterministic audit hash, sandbox drivers, semantic engine & health/session endpoints", async () => {
    const ts = new Date("2026-12-10T10:00:00.000Z");
    const h1 = computeAuditEntryHash({
      seqNumber: 1,
      previousHash: null,
      actorId: "actor_1",
      actorName: "David Chen",
      personaRole: "DATA_ENGINEER",
      eventType: "CERTIFIED_QUERY",
      summary: "Original summary",
      cloudAdapter: "Snowflake",
      productSlug: "prd_fin_net_revenue_daily_v2",
      contractVersion: "v2",
      policyOutcome: "ALLOWED",
      requestId: "req_1",
      metadata: { rows: 4 },
      timestamp: ts,
    });
    const h2 = computeAuditEntryHash({
      seqNumber: 1,
      previousHash: null,
      actorId: "actor_1",
      actorName: "David Chen",
      personaRole: "DATA_ENGINEER",
      eventType: "CERTIFIED_QUERY",
      summary: "Tampered summary",
      cloudAdapter: "Snowflake",
      productSlug: "prd_fin_net_revenue_daily_v2",
      contractVersion: "v2",
      policyOutcome: "ALLOWED",
      requestId: "req_1",
      metadata: { rows: 4 },
      timestamp: ts,
    });
    expect(h1).not.toBe(h2);

    const bqMode = getAdapterExecutionMode(CloudProvider.GCP_BIGQUERY);
    expect(["SANDBOX_SIMULATION", "LIVE_WAREHOUSE"]).toContain(bqMode);

    const snowflakeDriver = getCloudDriver(CloudProvider.SNOWFLAKE);
    const sql = snowflakeDriver.generateDialectSql({
      domain: "Finance",
      riskTier: RiskTier.TIER_3_REGULATORY_PII,
      sensitiveColumns: ["customer_email"],
    });
    expect(sql).toContain("SELECT");
    expect(sql.toUpperCase()).toContain("FINANCE");

    const analysis = await analyzePromptGovernance(
      "EU customer email conversion and Basel III exposure",
      [],
      []
    );
    expect(analysis.riskTier).toBe(RiskTier.TIER_3_REGULATORY_PII);
    expect(["LOCAL_BM25_SEMANTIC", "LIVE_LLM"]).toContain(analysis.engineMode);

    const healthRes = await getHealth(new Request("http://localhost:3000/api/health"));
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as {
      status: string;
      database: { status: string; latencyMs: number };
      adapters: { count: number };
    };
    expect(healthBody.status).toBe("healthy");
    expect(healthBody.database.status).toBe("connected");
    expect(healthBody.adapters.count).toBeGreaterThanOrEqual(5);

    const sessionRes = await getAuthSession(
      new Request("http://localhost:3000/api/auth/session")
    );
    expect(sessionRes.status).toBe(200);
    const sessionBody = (await sessionRes.json()) as {
      authenticated: boolean;
      defaultPersona: { role: string } | null;
    };
    expect(sessionBody.authenticated).toBe(false);
    expect(sessionBody.defaultPersona?.role).toBe(PersonaRole.BUSINESS_USER);
  });
});
