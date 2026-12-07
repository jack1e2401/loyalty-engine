import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { API_KEY_SCOPE } from "../../../apps/backend/src/lib/api-key-scopes.js";
import {
  apiRequest,
  extractRefreshCookiePair,
  startIntegrationTestContext,
  TEST_ADMIN_KEY,
  type TestContext,
} from "./helpers/test-server.js";

describe("Phase 1-2 Operational Polish MySQL Acceptance Suite", () => {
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
        name: `Owner ${slug}`,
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
    return {
      accessToken: res.body!.accessToken,
      refreshCookie: extractRefreshCookiePair(res.setCookies),
    };
  }

  it("Auth & Password Lifecycle: /me permissions, change-password, admin reset-owner-password, owner reset staff password", async () => {
    const { merchant, user: owner } = await provisionMerchant("alpha", "owner@alpha.test");
    const { merchant: merchantB } = await provisionMerchant("beta", "owner@beta.test");

    const ownerSession = await login("owner@alpha.test");
    const meRes = await apiRequest<{ user: { id: number }; permissions: string[] }>(ctx.baseUrl, "/api/auth/me", {
      headers: { authorization: `Bearer ${ownerSession.accessToken}` },
    });
    assert.equal(meRes.status, 200);
    assert.ok(meRes.body?.permissions.includes("loyalty.program.read"));
    assert.ok(meRes.body?.permissions.includes("loyalty.program.apply"));

    // Create Staff user in Alpha
    const staffCreate = await apiRequest<{ user: { id: number } }>(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerSession.accessToken}` },
      body: { email: "staff@alpha.test", password: "StaffPassword123!", name: "Staff Alpha" },
    });
    assert.equal(staffCreate.status, 201);
    const staffId = staffCreate.body!.user.id;
    const staffSession = await login("staff@alpha.test", "StaffPassword123!");

    // Staff /me also includes permissions
    const staffMe = await apiRequest<{ permissions: string[] }>(ctx.baseUrl, "/api/auth/me", {
      headers: { authorization: `Bearer ${staffSession.accessToken}` },
    });
    assert.equal(staffMe.status, 200);
    assert.ok(staffMe.body?.permissions.includes("loyalty.program.write"));

    // Self change-password: wrong currentPassword -> 401
    const badChange = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/auth/change-password", {
      method: "POST",
      headers: { authorization: `Bearer ${staffSession.accessToken}` },
      body: { currentPassword: "WrongPassword123!", newPassword: "NewStaffPassword123!" },
    });
    assert.equal(badChange.status, 401);
    assert.equal(badChange.body?.error, "INVALID_CREDENTIALS");

    // Self change-password: valid -> 204, revokes refresh sessions
    const goodChange = await apiRequest(ctx.baseUrl, "/api/auth/change-password", {
      method: "POST",
      headers: { authorization: `Bearer ${staffSession.accessToken}` },
      body: { currentPassword: "StaffPassword123!", newPassword: "NewStaffPassword123!" },
    });
    assert.equal(goodChange.status, 204);

    const oldRefresh = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: staffSession.refreshCookie },
    });
    assert.equal(oldRefresh.status, 401);

    // Owner reset staff password: Staff cannot call -> 403 OWNER_REQUIRED
    const newStaffSession = await login("staff@alpha.test", "NewStaffPassword123!");
    const staffResetAttempt = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/users/${staffId}/reset-password`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${newStaffSession.accessToken}` },
        body: { newPassword: "AnotherPassword123!" },
      },
    );
    assert.equal(staffResetAttempt.status, 403);
    assert.equal(staffResetAttempt.body?.error, "OWNER_REQUIRED");

    // Owner cannot reset own password via staff endpoint -> 403 CANNOT_MODIFY_OWNER_STATUS
    const resetOwnerViaStaffEndpoint = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/users/${owner.id}/reset-password`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerSession.accessToken}` },
        body: { newPassword: "AnotherPassword123!" },
      },
    );
    assert.equal(resetOwnerViaStaffEndpoint.status, 403);
    assert.equal(resetOwnerViaStaffEndpoint.body?.error, "CANNOT_MODIFY_OWNER_STATUS");

    // Cross-tenant reset -> 404 USER_NOT_FOUND
    const betaSession = await login("owner@beta.test");
    const crossTenantReset = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/users/${staffId}/reset-password`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${betaSession.accessToken}` },
        body: { newPassword: "AnotherPassword123!" },
      },
    );
    assert.equal(crossTenantReset.status, 404);
    assert.equal(crossTenantReset.body?.error, "USER_NOT_FOUND");

    // Owner resets staff password -> 204, revokes staff refresh session
    const ownerResetStaff = await apiRequest(ctx.baseUrl, `/api/merchant/users/${staffId}/reset-password`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerSession.accessToken}` },
      body: { newPassword: "ResetByOwner123!" },
    });
    assert.equal(ownerResetStaff.status, 204);

    const revokedStaffRefresh = await apiRequest(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: newStaffSession.refreshCookie },
    });
    assert.equal(revokedStaffRefresh.status, 401);
    await login("staff@alpha.test", "ResetByOwner123!");

    // Admin reset owner password -> 404 for unknown, 204 for valid & revokes owner refresh
    const adminResetMissing = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      "/api/admin/merchants/999999/reset-owner-password",
      {
        method: "POST",
        headers: { "x-admin-key": TEST_ADMIN_KEY },
        body: { newPassword: "AdminResetOwner123!" },
      },
    );
    assert.equal(adminResetMissing.status, 404);

    const adminResetOk = await apiRequest(
      ctx.baseUrl,
      `/api/admin/merchants/${merchant.id}/reset-owner-password`,
      {
        method: "POST",
        headers: { "x-admin-key": TEST_ADMIN_KEY },
        body: { newPassword: "AdminResetOwner123!" },
      },
    );
    assert.equal(adminResetOk.status, 204);

    const revokedOwnerRefresh = await apiRequest(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: ownerSession.refreshCookie },
    });
    assert.equal(revokedOwnerRefresh.status, 401);
    await login("owner@alpha.test", "AdminResetOwner123!");
    assert.ok(merchantB.id > 0);
  });

  it("Admin merchant detail, PATCH API keys, Loyalty tierMemberCounts, memberships list & external lookup", async () => {
    const { merchant } = await provisionMerchant("gamma", "owner@gamma.test");
    await provisionMerchant("delta", "owner@delta.test");
    const gammaSession = await login("owner@gamma.test");
    const deltaSession = await login("owner@delta.test");

    // Admin detail before program
    const detailBefore = await apiRequest<{
      merchant: { id: number };
      owner: { email: string };
      stats: {
        staffCount: number;
        activeApiKeyCount: number;
        customerCount: number;
        membershipCount: number;
        hasLoyaltyProgram: boolean;
        activePolicyVersion: number | null;
      };
    }>(ctx.baseUrl, `/api/admin/merchants/${merchant.id}`, {
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(detailBefore.status, 200);
    assert.equal(detailBefore.body?.stats.hasLoyaltyProgram, false);
    assert.equal(detailBefore.body?.stats.activePolicyVersion, null);

    // Memberships list before program -> 404 PROGRAM_NOT_CONFIGURED
    const membershipsBefore = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/memberships",
      { headers: { authorization: `Bearer ${gammaSession.accessToken}` } },
    );
    assert.equal(membershipsBefore.status, 404);
    assert.equal(membershipsBefore.body?.error, "PROGRAM_NOT_CONFIGURED");

    // Create API key with customers:read only, then PATCH to add customers:write + programs:read
    const keyCreate = await apiRequest<{
      apiKey: { id: number; name: string; scopes: string[] };
      plaintextKey: string;
    }>(ctx.baseUrl, "/api/merchant/api-keys", {
      method: "POST",
      headers: { authorization: `Bearer ${gammaSession.accessToken}` },
      body: { name: "Initial Key", scopes: [API_KEY_SCOPE.CUSTOMERS_READ] },
    });
    assert.equal(keyCreate.status, 201);
    const keyId = keyCreate.body!.apiKey.id;
    const plaintextKey = keyCreate.body!.plaintextKey;

    // Cross-tenant PATCH -> 404 API_KEY_NOT_FOUND
    const crossPatch = await apiRequest<{ error: string }>(ctx.baseUrl, `/api/merchant/api-keys/${keyId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${deltaSession.accessToken}` },
      body: { name: "Hijack" },
    });
    assert.equal(crossPatch.status, 404);
    assert.equal(crossPatch.body?.error, "API_KEY_NOT_FOUND");

    // PATCH key name & scopes -> takes effect immediately without leaking secrets
    const patchOk = await apiRequest<{ apiKey: Record<string, unknown> }>(
      ctx.baseUrl,
      `/api/merchant/api-keys/${keyId}`,
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${gammaSession.accessToken}` },
        body: {
          name: "Updated POS Key",
          scopes: [API_KEY_SCOPE.CUSTOMERS_READ, API_KEY_SCOPE.CUSTOMERS_WRITE, API_KEY_SCOPE.PROGRAMS_READ],
        },
      },
    );
    assert.equal(patchOk.status, 200);
    assert.equal(patchOk.body?.apiKey.name, "Updated POS Key");
    assert.equal("hashedSecret" in patchOk.body!.apiKey, false);
    assert.equal("plaintextKey" in patchOk.body!.apiKey, false);

    // Create Loyalty Program V1
    const progCreate = await apiRequest<{ tierMemberCounts: Record<string, number> }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/program",
      {
        method: "PUT",
        headers: { authorization: `Bearer ${gammaSession.accessToken}` },
        body: {
          earn: { base: { amountPerPoint: "10000" }, cap: null, rules: [] },
          expiration: { mode: "NEVER", expiryDays: null },
          qualification: { mode: "POINTS", sources: ["BASE"] },
          tiers: [
            { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1" },
            { code: "SILVER", name: "Silver", threshold: "1000", multiplier: "1.2" },
          ],
          season: { enabled: false, durationMonths: null, resetMapping: null },
        },
      },
    );
    assert.equal(progCreate.status, 201);
    assert.deepEqual(progCreate.body?.tierMemberCounts, { BRONZE: 0, SILVER: 0 });

    // Updated API key now has customers:write -> identify customer (auto-enrolls BRONZE)
    const identifyRes = await apiRequest<{ customer: { id: number } }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/identify",
      {
        method: "POST",
        headers: { "x-api-key": plaintextKey },
        body: { externalCustomerId: "EXT-GAMMA-1", email: "alice@gamma.test", displayName: "Alice Gamma" },
      },
    );
    assert.equal(identifyRes.status, 201);

    // Verify tierMemberCounts updated
    const progGet = await apiRequest<{ tierMemberCounts: Record<string, number> }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/program",
      { headers: { authorization: `Bearer ${gammaSession.accessToken}` } },
    );
    assert.equal(progGet.status, 200);
    assert.deepEqual(progGet.body?.tierMemberCounts, { BRONZE: 1, SILVER: 0 });

    // Verify GET /api/merchant/loyalty/memberships with filter & search
    const listAll = await apiRequest<{ memberships: Array<{ customer: { externalCustomerId: string } }> }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/memberships?tierCode=BRONZE&search=Alice",
      { headers: { authorization: `Bearer ${gammaSession.accessToken}` } },
    );
    assert.equal(listAll.status, 200);
    assert.equal(listAll.body?.memberships.length, 1);
    assert.equal(listAll.body?.memberships[0]?.customer.externalCustomerId, "EXT-GAMMA-1");

    const listSilver = await apiRequest<{ memberships: unknown[] }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/memberships?tierCode=SILVER",
      { headers: { authorization: `Bearer ${gammaSession.accessToken}` } },
    );
    assert.equal(listSilver.status, 200);
    assert.equal(listSilver.body?.memberships.length, 0);

    // Engine external lookup
    const extLookup = await apiRequest<{
      enrolled: boolean;
      membership: { tier: { code: string } | null } | null;
    }>(ctx.baseUrl, "/api/engine/v1/customers/by-external/EXT-GAMMA-1/membership", {
      headers: { "x-api-key": plaintextKey },
    });
    assert.equal(extLookup.status, 200);
    assert.equal(extLookup.body?.enrolled, true);
    assert.equal(extLookup.body?.membership?.tier?.code, "BRONZE");

    const extMissing = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/by-external/UNKNOWN/membership",
      { headers: { "x-api-key": plaintextKey } },
    );
    assert.equal(extMissing.status, 404);
    assert.equal(extMissing.body?.error, "CUSTOMER_NOT_FOUND");

    // Admin detail after setup
    const detailAfter = await apiRequest<{
      stats: {
        activeApiKeyCount: number;
        customerCount: number;
        membershipCount: number;
        hasLoyaltyProgram: boolean;
        activePolicyVersion: number | null;
      };
    }>(ctx.baseUrl, `/api/admin/merchants/${merchant.id}`, {
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(detailAfter.status, 200);
    assert.equal(detailAfter.body?.stats.activeApiKeyCount, 1);
    assert.equal(detailAfter.body?.stats.customerCount, 1);
    assert.equal(detailAfter.body?.stats.membershipCount, 1);
    assert.equal(detailAfter.body?.stats.hasLoyaltyProgram, true);
    assert.equal(detailAfter.body?.stats.activePolicyVersion, 1);

    // Revoke key -> PATCH returns 409 API_KEY_REVOKED
    await apiRequest(ctx.baseUrl, `/api/merchant/api-keys/${keyId}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${gammaSession.accessToken}` },
    });
    const patchRevoked = await apiRequest<{ error: string }>(ctx.baseUrl, `/api/merchant/api-keys/${keyId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${gammaSession.accessToken}` },
      body: { name: "After Revoke" },
    });
    assert.equal(patchRevoked.status, 409);
    assert.equal(patchRevoked.body?.error, "API_KEY_REVOKED");
  });
});
