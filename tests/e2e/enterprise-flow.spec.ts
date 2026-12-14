import { expect, test } from "@playwright/test";

test.describe("Info Cloud Enterprise Governance Flow", () => {
  test("health probe and baseline security headers respond cleanly", async ({
    request,
  }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);

    const headers = response.headers();
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-request-id"]).toBeTruthy();

    const body = await response.json();
    expect(body.status).toBe("healthy");
    expect(body.database?.status).toBe("connected");
  });

  test("Ask & Resolve enforces Certified Reuse, Duplicate Guardrail, and Tier-3 Escalation", async ({
    page,
  }) => {
    await page.goto("/");

    // 1. Certified Reuse hit (clicking demo chip executes Ask immediately)
    await page.getByRole("button", { name: /Certified Reuse/i }).click();

    await expect(page.getByText("Governed Answer Card")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Enterprise Active Customer 360" })
    ).toBeVisible();

    // 2. Duplicate Guardrail warning
    await page.getByRole("button", { name: /Duplicate Guardrail/i }).click();

    await expect(page.getByText(/prd_cust_regional_churn_v2/i)).toBeVisible();
    await expect(page.getByText(/(8[89]|9[0-6])%/)).toBeVisible();

    // 3. Tier-3 PII / Regulatory Escalation
    await page.getByRole("button", { name: /Tier-3 PII Build/i }).click();

    await expect(page.getByText("Tier-3 Dual Sign-Off Locked")).toBeVisible();
  });

  test("Persona Access Boundary masks PII for Business User and unmasks for Data Engineer", async ({
    page,
  }) => {
    // Visit a RESTRICTED_PII certified product as Business User (INTERNAL clearance)
    await page.goto("/marketplace/prd_risk_eu_kyc_audit_v2");

    await expect(
      page.getByRole("heading", { name: "EU Customer Identity & KYC Audit" })
    ).toBeVisible();
    await expect(page.getByText("[REDACTED_PII]").first()).toBeVisible();
    await expect(
      page.getByText("l.schmidt@rhein-handel.example")
    ).toHaveCount(0);

    // Switch persona to Data Engineer (RESTRICTED_PII clearance) via signed cookie login
    await page.getByRole("button", { name: "Switch active persona" }).click();
    await page.getByRole("option", { name: /Data Engineer/i }).click();

    await expect(
      page.getByText("l.schmidt@rhein-handel.example")
    ).toBeVisible();

    // Restore Business User persona for clean state
    await page.getByRole("button", { name: "Switch active persona" }).click();
    await page.getByRole("option", { name: /Business User/i }).click();
  });

  test("RBAC rejects BUSINESS_USER across review/adapters/context and enforces Tier-3 Data Owner separation of duties", async ({
    page,
    request,
  }) => {
    // Sign in as BUSINESS_USER (Priya Nair) via /api/auth/login
    const bizLogin = await request.post("/api/auth/login", {
      data: { personaId: "BUSINESS_USER" },
    });
    expect(bizLogin.ok()).toBe(true);

    const [adaptersRes, buildReqsRes] = await Promise.all([
      request.get("/api/adapters"),
      request.get("/api/build-requests?filter=tier_3"),
    ]);
    expect(adaptersRes.ok()).toBe(true);
    expect(buildReqsRes.ok()).toBe(true);

    const adaptersJson = (await adaptersRes.json()) as {
      adapters: Array<{ id: string }>;
    };
    const buildReqsJson = (await buildReqsRes.json()) as {
      buildRequests: Array<{ id: string }>;
    };

    const adapterId = adaptersJson.adapters[0]?.id;
    const tier3Id = buildReqsJson.buildRequests[0]?.id;
    expect(adapterId).toBeTruthy();
    expect(tier3Id).toBeTruthy();

    // Verify 403 across all privileged mutations when signed in as BUSINESS_USER
    const reviewForbidden = await request.post(
      `/api/build-requests/${tier3Id}/review`,
      { data: { action: "APPROVE", signOffRole: "DATA_ENGINEER" } }
    );
    expect(reviewForbidden.status()).toBe(403);

    const adapterCreateForbidden = await request.post("/api/adapters", {
      data: {
        provider: "TRINO_ICEBERG",
        displayName: "Trino Lakehouse",
        region: "us-east-1",
        nativeAgentName: "Trino SQL Agent",
      },
    });
    expect(adapterCreateForbidden.status()).toBe(403);

    const adapterTestForbidden = await request.post(
      `/api/adapters/${adapterId}/test`
    );
    expect(adapterTestForbidden.status()).toBe(403);

    const contextForbidden = await request.post("/api/context", {
      data: {
        key: "metric.unauthorized_e2e",
        title: "Unauthorized Metric",
        type: "MEANING",
        definition: "Must be rejected for Business User role.",
        domain: "Finance",
        ownerName: "Priya Nair",
      },
    });
    expect(contextForbidden.status()).toBe(403);

    // Sign in as DATA_ENGINEER (David Chen) and verify separation of duties + adapter test
    const engLogin = await request.post("/api/auth/login", {
      data: { personaId: "DATA_ENGINEER" },
    });
    expect(engLogin.ok()).toBe(true);

    // Data Engineer cannot sign off the Data Owner slot (403)
    const engAsOwnerForbidden = await request.post(
      `/api/build-requests/${tier3Id}/review`,
      { data: { action: "APPROVE", signOffRole: "DATA_OWNER" } }
    );
    expect(engAsOwnerForbidden.status()).toBe(403);

    // Data Engineer CAN execute adapter connection probe
    const adapterTestOk = await request.post(`/api/adapters/${adapterId}/test`);
    expect(adapterTestOk.status()).toBe(200);
    const testJson = (await adapterTestOk.json()) as {
      result: { connected: boolean; zeroDataMovedGb: number };
    };
    expect(testJson.result.connected).toBe(true);
    expect(testJson.result.zeroDataMovedGb).toBe(0);

    // Verify Cloud Adapters UI renders connection mode & Test Connection trigger
    await page.goto("/adapters");
    await expect(
      page.getByRole("heading", { name: /Multi-Cloud Adapters/i })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Test Connection" }).first()
    ).toBeVisible();

    // Verify Supervision Cockpit enforces distinct Data Engineer + Data Owner slots
    await page.goto("/supervision");
    await expect(
      page.getByRole("heading", { name: /Agent Supervision/i })
    ).toBeVisible();

    await page.getByRole("button", { name: "Tier 3 Dual Sign-Off" }).click();
    await expect(
      page.getByText("Tier-3 Dual Sign-Off Required Before Publishing")
    ).toBeVisible();
    await expect(page.getByText("1. Data Engineer Slot")).toBeVisible();
    await expect(page.getByText("2. Data Owner Slot")).toBeVisible();

    // Restore Business User session
    await request.post("/api/auth/login", {
      data: { personaId: "BUSINESS_USER" },
    });
  });

  test("Audit Ledger verifies intact SHA-256 hash chain and cursor pagination", async ({
    page,
    request,
  }) => {
    // API verify & cursor pagination checks
    const verifyRes = await request.get("/api/audit/verify");
    expect(verifyRes.status()).toBe(200);
    const verifyJson = (await verifyRes.json()) as {
      intact: boolean;
      verifiedCount: number;
      brokenEntryIds: string[];
    };
    expect(verifyJson.intact).toBe(true);
    expect(verifyJson.verifiedCount).toBeGreaterThanOrEqual(48);
    expect(verifyJson.brokenEntryIds).toEqual([]);

    const page1Res = await request.get("/api/audit?limit=10");
    expect(page1Res.status()).toBe(200);
    const page1 = (await page1Res.json()) as {
      logs: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(page1.logs).toHaveLength(10);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await request.get(
      `/api/audit?limit=10&cursor=${page1.nextCursor}`
    );
    expect(page2Res.status()).toBe(200);
    const page2 = (await page2Res.json()) as {
      logs: Array<{ id: string }>;
    };
    expect(page2.logs.length).toBeGreaterThan(0);

    // UI verification on /audit
    await page.goto("/audit");
    await expect(
      page.getByRole("heading", { name: "Guardrail & Audit Ledger" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Verify Hash Chain" }).click();
    await expect(page.getByText("SHA-256 Chain Intact")).toBeVisible();

    await page
      .getByLabel("Filter by event type")
      .selectOption("POLICY_REDACTION");

    await expect(page.getByText("POLICY_REDACTION").first()).toBeVisible();
  });
});
