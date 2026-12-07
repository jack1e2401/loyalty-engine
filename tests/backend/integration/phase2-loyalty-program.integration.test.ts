import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { API_KEY_SCOPE, type ApiKeyScope } from "../../../apps/backend/src/lib/api-key-scopes.js";
import {
  apiRequest,
  startIntegrationTestContext,
  TEST_ADMIN_KEY,
  type TestContext,
} from "./helpers/test-server.js";

function makePointsConfig(overrides: Record<string, unknown> = {}) {
  return {
    earn: {
      base: { amountPerPoint: "10000" },
      cap: null,
      rules: [
        {
          code: "WEEKEND_2X",
          name: "Weekend 2x",
          conditions: [{ field: "DAY_OF_WEEK", operator: "IN", value: ["SATURDAY", "SUNDAY"] }],
          effect: { type: "MULTIPLY_POINTS", value: "2" },
        },
      ],
    },
    expiration: { mode: "ROLLING", expiryDays: 365 },
    qualification: { mode: "POINTS", sources: ["BASE", "TIER_BONUS", "CONDITIONAL_BONUS"] },
    tiers: [
      { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1", color: "#CD7F32", icon: null },
      { code: "SILVER", name: "Silver", threshold: "1000", multiplier: "1.2", color: "#C0C0C0", icon: null },
      { code: "GOLD", name: "Gold", threshold: "5000", multiplier: "1.5", color: "#FFD700", icon: null },
    ],
    season: { enabled: false, durationMonths: null, resetMapping: null },
    ...overrides,
  };
}

describe("Phase 2 Loyalty Program MySQL Acceptance Suite", () => {
  let ctx: TestContext;

  before(async () => {
    ctx = await startIntegrationTestContext();
  });

  beforeEach(async () => {
    await ctx.resetDatabase();
  });

  after(async () => {
    await ctx.close();
  });

  async function provisionMerchant(slug: string, email: string) {
    const res = await apiRequest<{
      merchant: { id: number; slug: string };
      user: { id: number; email: string };
    }>(ctx.baseUrl, "/api/admin/merchants", {
      method: "POST",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      body: {
        email,
        password: "OwnerPassword123!",
        name: "Owner",
        merchantName: `Merchant ${slug}`,
        merchantSlug: slug,
      },
    });
    assert.equal(res.status, 201);
    return res.body!;
  }

  async function login(email: string, password = "OwnerPassword123!") {
    const res = await apiRequest<{ accessToken: string }>(ctx.baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email, password },
    });
    assert.equal(res.status, 200);
    return res.body!.accessToken;
  }

  async function createApiKey(ownerToken: string, scopes: ApiKeyScope[]) {
    const res = await apiRequest<{ plaintextKey: string }>(ctx.baseUrl, "/api/merchant/api-keys", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { name: "POS Key", scopes },
    });
    assert.equal(res.status, 201);
    return res.body!.plaintextKey;
  }

  it("P01-P10: Program lifecycle, pending CRUD, preview, apply edge cases & tier remap", async () => {
    await provisionMerchant("acme", "owner@acme.test");
    const token = await login("owner@acme.test");
    const apiKey = await createApiKey(token, [
      API_KEY_SCOPE.CUSTOMERS_WRITE,
      API_KEY_SCOPE.CUSTOMERS_READ,
      API_KEY_SCOPE.PROGRAMS_READ,
    ]);

    // P01: No program configured yet -> GET 404 PROGRAM_NOT_CONFIGURED, identify still works with membership: null
    const emptyProg = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(emptyProg.status, 404);
    assert.equal(emptyProg.body?.error, "PROGRAM_NOT_CONFIGURED");

    const preCustomer = await apiRequest<{
      customer: { id: number };
      created: boolean;
      membership: unknown;
    }>(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": apiKey },
      body: { externalCustomerId: "EXT-PRE-1", displayName: "Before Program" },
    });
    assert.equal(preCustomer.status, 201);
    assert.equal(preCustomer.body?.membership, null);

    // P03: Invalid config -> 400 INVALID_LOYALTY_CONFIG, nothing persisted
    const badPut = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body: makePointsConfig({
        tiers: [{ code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "0" }],
      }),
    });
    assert.equal(badPut.status, 400);
    assert.equal(badPut.body?.error, "INVALID_LOYALTY_CONFIG");

    // P02: Create Program + V1 atomically -> 201, pendingConfig null, no backfill of old customer
    const createRes = await apiRequest<{
      programId: number;
      activePolicy: { version: number; config: { tiers: Array<{ code: string }> } };
      pendingConfig: unknown;
      activationMode: string;
    }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body: makePointsConfig(),
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body?.activePolicy.version, 1);
    assert.equal(createRes.body?.pendingConfig, null);
    assert.equal(createRes.body?.activationMode, "APPLY_NOW");

    const preCustomerMembership = await apiRequest<{ enrolled: boolean; membership: unknown }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${preCustomer.body!.customer.id}/membership`,
      { headers: { "x-api-key": apiKey } },
    );
    assert.equal(preCustomerMembership.status, 200);
    assert.equal(preCustomerMembership.body?.enrolled, false);
    assert.equal(preCustomerMembership.body?.membership, null);

    // Identify old customer now -> auto-enrolls to BRONZE (Default Tier)
    const enrolledOld = await apiRequest<{
      created: boolean;
      membership: { id: number; tier: { id: number; code: string } | null } | null;
    }>(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": apiKey },
      body: { externalCustomerId: "EXT-PRE-1" },
    });
    assert.equal(enrolledOld.status, 200);
    assert.equal(enrolledOld.body?.membership?.tier?.code, "BRONZE");
    const v1BronzeTierId = enrolledOld.body!.membership!.tier!.id;

    // Apply when pendingConfig is null -> 409 NO_PENDING_CONFIG
    const applyEmpty = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(applyEmpty.status, 409);
    assert.equal(applyEmpty.body?.error, "NO_PENDING_CONFIG");

    // P04-P05: Save pending identical to active, then apply -> 200 without creating V2
    const samePut = await apiRequest<{ pendingConfig: unknown }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body: makePointsConfig(),
    });
    assert.equal(samePut.status, 200);
    assert.ok(samePut.body?.pendingConfig);

    const applyNoDiff = await apiRequest<{
      activePolicy: { version: number };
      pendingConfig: unknown;
    }>(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(applyNoDiff.status, 200);
    assert.equal(applyNoDiff.body?.activePolicy.version, 1);
    assert.equal(applyNoDiff.body?.pendingConfig, null);

    // Save pending with real change (rename Bronze -> Member, add Platinum) and preview PENDING vs ACTIVE
    const updatedCfg = makePointsConfig({
      earn: {
        base: { amountPerPoint: "5000" },
        cap: null,
        rules: [],
      },
      tiers: [
        { code: "BRONZE", name: "Member", threshold: "0", multiplier: "1", color: "#CD7F32", icon: null },
        { code: "SILVER", name: "Silver", threshold: "1000", multiplier: "1.2", color: "#C0C0C0", icon: null },
        { code: "GOLD", name: "Gold", threshold: "5000", multiplier: "1.5", color: "#FFD700", icon: null },
      ],
    });
    const savePending = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body: updatedCfg,
    });
    assert.equal(savePending.status, 200);

    // P07: Preview ACTIVE vs PENDING
    const previewActive = await apiRequest<{ totalPoints: string }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/program/preview",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: {
          policySource: "ACTIVE",
          transaction: { amount: "100000" },
          tierCode: "BRONZE",
          evaluationAt: "2027-01-11T10:00:00Z", // Monday
        },
      },
    );
    assert.equal(previewActive.status, 200);
    assert.equal(previewActive.body?.totalPoints, "10");

    const previewPending = await apiRequest<{ totalPoints: string }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/program/preview",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: {
          policySource: "PENDING",
          transaction: { amount: "100000" },
          tierCode: "BRONZE",
          evaluationAt: "2027-01-11T10:00:00Z",
        },
      },
    );
    assert.equal(previewPending.status, 200);
    assert.equal(previewPending.body?.totalPoints, "20");

    // P08 & P14: Apply non-seasonal -> V2 active, V1 immutable, membership remapped to new BRONZE tierId
    const applyV2 = await apiRequest<{
      activePolicy: { version: number };
      pendingConfig: unknown;
    }>(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(applyV2.status, 200);
    assert.equal(applyV2.body?.activePolicy.version, 2);
    assert.equal(applyV2.body?.pendingConfig, null);

    const membershipAfterApply = await apiRequest<{
      enrolled: boolean;
      membership: { tier: { id: number; code: string; name: string } | null } | null;
    }>(ctx.baseUrl, `/api/engine/v1/customers/${preCustomer.body!.customer.id}/membership`, {
      headers: { "x-api-key": apiKey },
    });
    assert.equal(membershipAfterApply.status, 200);
    assert.equal(membershipAfterApply.body?.membership?.tier?.code, "BRONZE");
    assert.equal(membershipAfterApply.body?.membership?.tier?.name, "Member");
    assert.notEqual(membershipAfterApply.body?.membership?.tier?.id, v1BronzeTierId);

    // P13: Versions history
    const versionsRes = await apiRequest<{ versions: Array<{ version: number }> }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/program/versions",
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(versionsRes.status, 200);
    assert.deepEqual(
      versionsRes.body?.versions.map((v) => v.version),
      [2, 1],
    );

    const v1Detail = await apiRequest<{ version: number; config: { tiers: Array<{ name: string }> } }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/program/versions/1",
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(v1Detail.status, 200);
    assert.equal(v1Detail.body?.config.tiers[0]?.name, "Bronze");

    // V05: Qualification mode locked after first membership
    const lockModeRes = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body: makePointsConfig({
        qualification: { mode: "NONE", sources: [] },
        tiers: [],
      }),
    });
    assert.equal(lockModeRes.status, 409);
    assert.equal(lockModeRes.body?.error, "QUALIFICATION_MODE_LOCKED");

    // P06: Save valid pending and cancel it
    const saveToCancel = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body: updatedCfg,
    });
    assert.equal(saveToCancel.status, 200);

    const cancelRes = await apiRequest<{ pendingConfig: unknown; activePolicy: { version: number } }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/program/pending",
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body?.pendingConfig, null);
    assert.equal(cancelRes.body?.activePolicy.version, 2);
  });

  it("P11-P12, V03, A01-A10: Seasonal apply block, tier-in-use, RBAC Staff vs Owner, Engine read isolation", async () => {
    await provisionMerchant("beta", "owner@beta.test");
    const ownerToken = await login("owner@beta.test");

    // Create staff user
    const staffCreate = await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { email: "staff@beta.test", password: "StaffPassword123!", name: "Staff" },
    });
    assert.equal(staffCreate.status, 201);
    const staffToken = await login("staff@beta.test", "StaffPassword123!");

    // Staff can create/read Loyalty Program via Hybrid RBAC, but cannot manage API keys
    const staffPut = await apiRequest<{ activationMode: string }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${staffToken}` },
      body: makePointsConfig({
        season: {
          enabled: true,
          durationMonths: 3,
          resetMapping: { BRONZE: "BRONZE", SILVER: "BRONZE", GOLD: "SILVER" },
        },
      }),
    });
    assert.equal(staffPut.status, 201);
    assert.equal(staffPut.body?.activationMode, "SEASONAL_RESET");

    const staffKeyAttempt = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/merchant/api-keys", {
      headers: { authorization: `Bearer ${staffToken}` },
    });
    assert.equal(staffKeyAttempt.status, 403);
    assert.equal(staffKeyAttempt.body?.error, "OWNER_REQUIRED");

    // P11-P12: Save pending in seasonal mode, then Apply is rejected with 409 INVALID_ACTIVATION_MODE
    const savePendingSeasonal = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${staffToken}` },
      body: makePointsConfig({
        earn: { base: { amountPerPoint: "20000" }, cap: null, rules: [] },
        season: {
          enabled: true,
          durationMonths: 3,
          resetMapping: { BRONZE: "BRONZE", SILVER: "BRONZE", GOLD: "SILVER" },
        },
      }),
    });
    assert.equal(savePendingSeasonal.status, 200);

    const bypassApply = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${staffToken}` },
    });
    assert.equal(bypassApply.status, 409);
    assert.equal(bypassApply.body?.error, "INVALID_ACTIVATION_MODE");

    // Engine API Key with programs:read reads active policy only (no pendingConfig exposed)
    const progKey = await createApiKey(ownerToken, [API_KEY_SCOPE.PROGRAMS_READ]);
    const custKey = await createApiKey(ownerToken, [API_KEY_SCOPE.CUSTOMERS_READ]);

    const engineProg = await apiRequest<Record<string, unknown>>(ctx.baseUrl, "/api/engine/v1/loyalty/program", {
      headers: { "x-api-key": progKey },
    });
    assert.equal(engineProg.status, 200);
    assert.equal("pendingConfig" in engineProg.body!, false);

    // Wrong scope rejected
    const wrongScope = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/engine/v1/loyalty/program", {
      headers: { "x-api-key": custKey },
    });
    assert.equal(wrongScope.status, 403);

    // API Key calling Control Plane rejected; JWT calling Engine Plane rejected
    const keyOnControl = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
      headers: { "x-api-key": progKey },
    });
    assert.equal(keyOnControl.status, 401);

    const jwtOnEngine = await apiRequest(ctx.baseUrl, "/api/engine/v1/loyalty/program", {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(jwtOnEngine.status, 401);

    // V03: Tier in use cannot be deleted
    const writeKey = await createApiKey(ownerToken, [API_KEY_SCOPE.CUSTOMERS_WRITE]);
    await apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": writeKey },
      body: { externalCustomerId: "BETA-1" },
    });

    const deleteInUseTier = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: makePointsConfig({
        tiers: [{ code: "STARTER", name: "Starter", threshold: "0", multiplier: "1" }],
        season: { enabled: true, durationMonths: 3, resetMapping: { STARTER: "STARTER" } },
      }),
    });
    assert.equal(deleteInUseTier.status, 409);
    assert.equal(deleteInUseTier.body?.error, "TIER_IN_USE");
  });
});
