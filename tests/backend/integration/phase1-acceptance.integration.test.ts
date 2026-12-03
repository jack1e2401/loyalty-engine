import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { API_KEY_SCOPE, type ApiKeyScope } from "../../../apps/backend/src/lib/api-key-scopes.js";
import {
  apiRequest,
  extractRefreshCookiePair,
  startIntegrationTestContext,
  TEST_ADMIN_KEY,
  TEST_JWT_SECRET,
  type TestContext,
} from "./helpers/test-server.js";

function createExpiredJwt(userId: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub: String(userId),
      iss: "loyalty-engine",
      aud: "loyalty-engine-api",
      iat: nowSec - 120,
      exp: nowSec - 60,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", TEST_JWT_SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

describe("Phase 1 Platform Foundation MySQL Acceptance Suite (A01-G06)", () => {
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

  async function provisionMerchant(input: {
    email: string;
    password?: string;
    name?: string;
    phone?: string;
    merchantName: string;
    merchantSlug: string;
  }) {
    const res = await apiRequest<{
      merchant: { id: number; name: string; slug: string; isActive: boolean };
      user: { id: number; email: string; isOwner: boolean; accountStatus: string };
    }>(ctx.baseUrl, "/api/admin/merchants", {
      method: "POST",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      body: {
        email: input.email,
        password: input.password ?? "OwnerPassword123!",
        name: input.name ?? "Owner Name",
        ...(input.phone ? { phone: input.phone } : {}),
        merchantName: input.merchantName,
        merchantSlug: input.merchantSlug,
      },
    });
    assert.equal(res.status, 201);
    assert.ok(res.body);
    return res.body;
  }

  async function loginPortal(email: string, password: string) {
    const res = await apiRequest<{
      accessToken: string;
      user: { id: number; email: string; isOwner: boolean; accountStatus: string };
    }>(ctx.baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email, password },
    });
    assert.equal(res.status, 200);
    assert.ok(res.body);
    return {
      accessToken: res.body.accessToken,
      user: res.body.user,
      refreshCookie: extractRefreshCookiePair(res.setCookies),
    };
  }

  async function createApiKey(ownerToken: string, name: string, scopes: ApiKeyScope[], expiresAt?: string) {
    const res = await apiRequest<{
      apiKey: { id: number; name: string; keyPrefix: string; scopes: string[]; revokedAt: string | null };
      plaintextKey: string;
    }>(ctx.baseUrl, "/api/merchant/api-keys", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { name, scopes, ...(expiresAt ? { expiresAt } : {}) },
    });
    assert.equal(res.status, 201);
    assert.ok(res.body);
    return res.body;
  }

  it("Health & Standard Errors: exposes health checks and uniform { error } codes", async () => {
    const health = await apiRequest<{ status: string }>(ctx.baseUrl, "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body?.status, "ok");

    const dbHealth = await apiRequest<{ status: string; database: string }>(ctx.baseUrl, "/api/health/db");
    assert.equal(dbHealth.status, 200);
    assert.deepEqual(dbHealth.body, { status: "ok", database: "connected" });

    const unknownRoute = await apiRequest(ctx.baseUrl, "/api/does-not-exist");
    assert.equal(unknownRoute.status, 404);
    assert.deepEqual(unknownRoute.body, { error: "NOT_FOUND" });
  });

  it("A01-A05. Merchant Onboarding: independent tenants, atomic creation, transaction rollback, and Admin key enforcement", async () => {
    // A05: Missing or invalid X-Admin-Key rejected
    const missingKey = await apiRequest(ctx.baseUrl, "/api/admin/merchants", {
      method: "POST",
      body: {
        email: "owner@mako.vn",
        password: "OwnerPassword123!",
        merchantName: "MAKO",
        merchantSlug: "mako",
      },
    });
    assert.equal(missingKey.status, 401);
    assert.equal(missingKey.body?.error, "ADMIN_KEY_REQUIRED");

    const wrongKey = await apiRequest(ctx.baseUrl, "/api/admin/merchants", {
      headers: { "x-admin-key": "wrong-admin-key" },
    });
    assert.equal(wrongKey.status, 401);
    assert.equal(wrongKey.body?.error, "INVALID_ADMIN_KEY");

    // A01 & A02: Create Merchant A (MAKO) & Merchant B (NOVA)
    const mako = await provisionMerchant({
      email: "owner@mako.vn",
      name: "MAKO Owner",
      phone: "0901000001",
      merchantName: "MAKO F&B",
      merchantSlug: "mako",
    });
    const nova = await provisionMerchant({
      email: "owner@nova.vn",
      name: "NOVA Owner",
      phone: "0901000002",
      merchantName: "NOVA Fashion",
      merchantSlug: "nova",
    });
    assert.equal(mako.user.isOwner, true);
    assert.equal(nova.user.isOwner, true);
    assert.notEqual(mako.merchant.id, nova.merchant.id);

    const listRes = await apiRequest<{
      merchants: Array<{ id: number; slug: string }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(ctx.baseUrl, "/api/admin/merchants?page=1&limit=1", {
      headers: { "x-admin-key": TEST_ADMIN_KEY },
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body?.merchants.length, 1);
    assert.deepEqual(listRes.body?.pagination, { page: 1, limit: 1, total: 2, totalPages: 2 });

    // A03: Duplicate owner email & duplicate merchant slug rejected cleanly
    const dupEmail = await apiRequest(ctx.baseUrl, "/api/admin/merchants", {
      method: "POST",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      body: {
        email: "owner@mako.vn",
        password: "OwnerPassword123!",
        merchantName: "Another Shop",
        merchantSlug: "another-shop",
      },
    });
    assert.equal(dupEmail.status, 409);
    assert.equal(dupEmail.body?.error, "EMAIL_TAKEN");

    // A04: Mid-transaction failure (merchantSlug fails AFTER tx.user.create) rolls back user cleanly
    const slugConflict = await apiRequest(ctx.baseUrl, "/api/admin/merchants", {
      method: "POST",
      headers: { "x-admin-key": TEST_ADMIN_KEY },
      body: {
        email: "orphan-check@mako.vn",
        password: "OwnerPassword123!",
        merchantName: "MAKO Duplicate",
        merchantSlug: "mako",
      },
    });
    assert.equal(slugConflict.status, 409);
    assert.equal(slugConflict.body?.error, "MERCHANT_SLUG_TAKEN");

    const leakedUser = await ctx.prisma.user.findUnique({ where: { email: "orphan-check@mako.vn" } });
    assert.equal(leakedUser, null);
    const leakedMerchant = await ctx.prisma.merchant.findFirst({ where: { name: "MAKO Duplicate" } });
    assert.equal(leakedMerchant, null);
  });

  it("B01-B07. Authentication & Session: login, /me, bad/expired JWT, refresh rotation, replay detection, logout", async () => {
    await provisionMerchant({ email: "owner@b-auth.vn", merchantName: "Auth Shop", merchantSlug: "auth-shop" });

    // B02: Wrong password rejected without sensitive fields
    const badLogin = await apiRequest(ctx.baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "owner@b-auth.vn", password: "WrongPassword123!" },
    });
    assert.equal(badLogin.status, 401);
    assert.deepEqual(badLogin.body, { error: "INVALID_CREDENTIALS" });

    // B01: Valid login issues JWT + HttpOnly refresh cookie
    const session1 = await loginPortal("owner@b-auth.vn", "OwnerPassword123!");
    assert.ok(session1.accessToken.length > 20);
    assert.equal(session1.user.isOwner, true);

    // B03: /api/auth/me returns user + merchant + owner flag
    const meRes = await apiRequest<{
      user: { id: number; email: string; isOwner: boolean; merchantId: number; merchantIsActive: boolean };
    }>(ctx.baseUrl, "/api/auth/me", {
      headers: { authorization: `Bearer ${session1.accessToken}` },
    });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body?.user.email, "owner@b-auth.vn");
    assert.equal(meRes.body?.user.isOwner, true);
    assert.equal(meRes.body?.user.merchantIsActive, true);

    // B04: Tampered or expired accessToken rejected
    const tamperedJwt = `${session1.accessToken.slice(0, -4)}xxxx`;
    const tamperedRes = await apiRequest(ctx.baseUrl, "/api/auth/me", {
      headers: { authorization: `Bearer ${tamperedJwt}` },
    });
    assert.equal(tamperedRes.status, 401);
    assert.equal(tamperedRes.body?.error, "UNAUTHORIZED");

    const expiredJwt = createExpiredJwt(session1.user.id);
    const expiredRes = await apiRequest(ctx.baseUrl, "/api/auth/me", {
      headers: { authorization: `Bearer ${expiredJwt}` },
    });
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.body?.error, "UNAUTHORIZED");

    // B05: Refresh rotates cookie & issues new accessToken
    const rotateRes = await apiRequest<{ accessToken: string }>(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: session1.refreshCookie },
    });
    assert.equal(rotateRes.status, 200);
    const cookie2 = extractRefreshCookiePair(rotateRes.setCookies);
    assert.notEqual(cookie2, session1.refreshCookie);

    // B06: Replay of old refresh cookie revokes entire session family
    const replayRes = await apiRequest(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: session1.refreshCookie },
    });
    assert.equal(replayRes.status, 401);
    assert.equal(replayRes.body?.error, "INVALID_REFRESH_TOKEN");

    const compromisedCookie2 = await apiRequest(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: cookie2 },
    });
    assert.equal(compromisedCookie2.status, 401);
    assert.equal(compromisedCookie2.body?.error, "INVALID_REFRESH_TOKEN");

    // B07: Logout revokes session so refresh fails afterwards
    const session2 = await loginPortal("owner@b-auth.vn", "OwnerPassword123!");
    const logoutRes = await apiRequest(ctx.baseUrl, "/api/auth/logout", {
      method: "POST",
      headers: { cookie: session2.refreshCookie },
    });
    assert.equal(logoutRes.status, 204);

    const refreshAfterLogout = await apiRequest(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: session2.refreshCookie },
    });
    assert.equal(refreshAfterLogout.status, 401);
    assert.equal(refreshAfterLogout.body?.error, "INVALID_REFRESH_TOKEN");
  });

  it("C01-C07. Merchant User Management: Staff creation, RBAC boundaries, suspend/reactivate, and DB Owner consistency", async () => {
    const provisioned = await provisionMerchant({
      email: "owner@m1.vn",
      merchantName: "Merchant 1",
      merchantSlug: "merchant-1",
    });
    const ownerSession = await loginPortal("owner@m1.vn", "OwnerPassword123!");

    // C01: Owner creates Staff
    const createStaffRes = await apiRequest<{
      user: { id: number; email: string; isOwner: boolean; accountStatus: string };
    }>(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerSession.accessToken}` },
      body: { email: "staff@m1.vn", password: "StaffPassword123!", name: "Staff 1", phone: "0905551111" },
    });
    assert.equal(createStaffRes.status, 201);
    assert.equal(createStaffRes.body?.user.isOwner, false);
    const staffId = createStaffRes.body!.user.id;

    // C07: Verify DB Owner linkage consistency
    const dbMerchant = await ctx.prisma.merchant.findUnique({
      where: { id: provisioned.merchant.id },
      select: { id: true, ownerId: true },
    });
    const dbOwner = await ctx.prisma.user.findUnique({
      where: { id: ownerSession.user.id },
      select: { merchantId: true },
    });
    assert.equal(dbMerchant?.ownerId, ownerSession.user.id);
    assert.equal(dbOwner?.merchantId, provisioned.merchant.id);

    // Pagination check on /api/merchant/users
    const listUsersRes = await apiRequest<{
      users: Array<{ id: number; isOwner: boolean }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(ctx.baseUrl, "/api/merchant/users?page=1&limit=1", {
      headers: { authorization: `Bearer ${ownerSession.accessToken}` },
    });
    assert.equal(listUsersRes.status, 200);
    assert.equal(listUsersRes.body?.users.length, 1);
    assert.equal(listUsersRes.body?.users[0]?.isOwner, true);
    assert.deepEqual(listUsersRes.body?.pagination, { page: 1, limit: 1, total: 2, totalPages: 2 });

    // C02 & C03: Staff login + cannot create staff
    const staffSession = await loginPortal("staff@m1.vn", "StaffPassword123!");
    assert.equal(staffSession.user.isOwner, false);

    const staffMe = await apiRequest(ctx.baseUrl, "/api/merchant/me", {
      headers: { authorization: `Bearer ${staffSession.accessToken}` },
    });
    assert.equal(staffMe.status, 200);

    const staffCreateUser = await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${staffSession.accessToken}` },
      body: { email: "staff2@m1.vn", password: "StaffPassword123!" },
    });
    assert.equal(staffCreateUser.status, 403);
    assert.equal(staffCreateUser.body?.error, "OWNER_REQUIRED");

    // C04: Owner cannot suspend self
    const selfSuspend = await apiRequest(ctx.baseUrl, `/api/merchant/users/${ownerSession.user.id}/status`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerSession.accessToken}` },
      body: { accountStatus: "SUSPENDED" },
    });
    assert.equal(selfSuspend.status, 403);
    assert.equal(selfSuspend.body?.error, "CANNOT_MODIFY_OWNER_STATUS");

    // C05: Suspend Staff -> active token, refresh, and login all blocked immediately
    const suspendStaff = await apiRequest(ctx.baseUrl, `/api/merchant/users/${staffId}/status`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerSession.accessToken}` },
      body: { accountStatus: "SUSPENDED" },
    });
    assert.equal(suspendStaff.status, 200);

    const staffAfterSuspend = await apiRequest(ctx.baseUrl, "/api/auth/me", {
      headers: { authorization: `Bearer ${staffSession.accessToken}` },
    });
    assert.equal(staffAfterSuspend.status, 403);
    assert.equal(staffAfterSuspend.body?.error, "ACCOUNT_SUSPENDED");

    const staffRefreshBlocked = await apiRequest(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: staffSession.refreshCookie },
    });
    assert.equal(staffRefreshBlocked.status, 403);
    assert.equal(staffRefreshBlocked.body?.error, "ACCOUNT_SUSPENDED");

    const staffLoginBlocked = await apiRequest(ctx.baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "staff@m1.vn", password: "StaffPassword123!" },
    });
    assert.equal(staffLoginBlocked.status, 403);
    assert.equal(staffLoginBlocked.body?.error, "ACCOUNT_SUSPENDED");

    // C06: Reactivate Staff -> can login again
    const reactivateStaff = await apiRequest<{ user: { accountStatus: string } }>(
      ctx.baseUrl,
      `/api/merchant/users/${staffId}/status`,
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${ownerSession.accessToken}` },
        body: { accountStatus: "ACTIVE" },
      },
    );
    assert.equal(reactivateStaff.status, 200);
    assert.equal(reactivateStaff.body?.user.accountStatus, "ACTIVE");

    const staffRelogin = await loginPortal("staff@m1.vn", "StaffPassword123!");
    assert.equal(staffRelogin.user.accountStatus, "ACTIVE");
  });

  it("C07 (fail-closed): Owner-Merchant DB inconsistency returns 409 OWNER_MERCHANT_INCONSISTENT", async () => {
    const mA = await provisionMerchant({ email: "owner@cons1.vn", merchantName: "Cons 1", merchantSlug: "cons-1" });
    const mB = await provisionMerchant({ email: "owner@cons2.vn", merchantName: "Cons 2", merchantSlug: "cons-2" });

    await ctx.prisma.user.update({
      where: { id: mA.user.id },
      data: { merchantId: mB.merchant.id },
    });

    const loginRes = await apiRequest(ctx.baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "owner@cons1.vn", password: "OwnerPassword123!" },
    });
    assert.equal(loginRes.status, 409);
    assert.equal(loginRes.body?.error, "OWNER_MERCHANT_INCONSISTENT");
  });

  it("D01-D07. API Key Management: Owner-only CRUD, no secret leakage, scopes, expiration, wrong secret, and revocation", async () => {
    await provisionMerchant({ email: "owner@k.vn", merchantName: "Key Shop", merchantSlug: "key-shop" });
    const owner = await loginPortal("owner@k.vn", "OwnerPassword123!");

    await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      body: { email: "staff@k.vn", password: "StaffPassword123!" },
    });
    const staff = await loginPortal("staff@k.vn", "StaffPassword123!");

    // D01: Owner creates keys
    const readOnlyKey = await createApiKey(owner.accessToken, "Read Key", [API_KEY_SCOPE.CUSTOMERS_READ]);
    const writeKey = await createApiKey(owner.accessToken, "Write Key", [
      API_KEY_SCOPE.CUSTOMERS_READ,
      API_KEY_SCOPE.CUSTOMERS_WRITE,
    ]);
    assert.match(writeKey.plaintextKey, /^[a-f0-9]{16}_[A-Za-z0-9_-]{43}$/);
    assert.ok(writeKey.plaintextKey.startsWith(`${writeKey.apiKey.keyPrefix}_`));

    // D02: Owner lists keys with pagination, without plaintextKey or hashedSecret
    const listRes = await apiRequest<{
      apiKeys: Array<Record<string, unknown>>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(ctx.baseUrl, "/api/merchant/api-keys?page=1&limit=10", {
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body?.apiKeys.length, 2);
    assert.deepEqual(listRes.body?.pagination, { page: 1, limit: 10, total: 2, totalPages: 1 });
    for (const item of listRes.body!.apiKeys) {
      assert.equal("plaintextKey" in item, false);
      assert.equal("hashedSecret" in item, false);
    }

    // D03: Staff denied GET, POST, DELETE on /api/merchant/api-keys
    const staffGet = await apiRequest(ctx.baseUrl, "/api/merchant/api-keys", {
      headers: { authorization: `Bearer ${staff.accessToken}` },
    });
    assert.equal(staffGet.status, 403);
    assert.equal(staffGet.body?.error, "OWNER_REQUIRED");

    const staffPost = await apiRequest(ctx.baseUrl, "/api/merchant/api-keys", {
      method: "POST",
      headers: { authorization: `Bearer ${staff.accessToken}` },
      body: { name: "Sneaky", scopes: [API_KEY_SCOPE.CUSTOMERS_READ] },
    });
    assert.equal(staffPost.status, 403);
    assert.equal(staffPost.body?.error, "OWNER_REQUIRED");

    const staffDelete = await apiRequest(ctx.baseUrl, `/api/merchant/api-keys/${writeKey.apiKey.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${staff.accessToken}` },
    });
    assert.equal(staffDelete.status, 403);
    assert.equal(staffDelete.body?.error, "OWNER_REQUIRED");

    // D04: Valid API Key works via both X-Api-Key and Authorization: Bearer
    const viaXApiKey = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { "x-api-key": readOnlyKey.plaintextKey },
    });
    assert.equal(viaXApiKey.status, 200);

    const viaBearer = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { authorization: `Bearer ${readOnlyKey.plaintextKey}` },
    });
    assert.equal(viaBearer.status, 200);

    // D05: Read-only key cannot identify customer
    const insufficient = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": readOnlyKey.plaintextKey },
      body: { externalCustomerId: "CUS-1" },
    });
    assert.equal(insufficient.status, 403);
    assert.equal(insufficient.body?.error, "INSUFFICIENT_SCOPE");

    // D06: Wrong secret & expired key rejected
    const wrongSecretKey = `${writeKey.apiKey.keyPrefix}_wrongsecretvalue1234567890abcdef123456`;
    const wrongSecretRes = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { "x-api-key": wrongSecretKey },
    });
    assert.equal(wrongSecretRes.status, 401);
    assert.equal(wrongSecretRes.body?.error, "INVALID_API_KEY");

    await ctx.prisma.merchantApiKey.update({
      where: { id: readOnlyKey.apiKey.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expiredRes = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { authorization: `Bearer ${readOnlyKey.plaintextKey}` },
    });
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.body?.error, "API_KEY_EXPIRED");

    // D07: Revoked key rejected immediately
    const revokeRes = await apiRequest(ctx.baseUrl, `/api/merchant/api-keys/${writeKey.apiKey.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    assert.equal(revokeRes.status, 200);

    const revokedRes = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { "x-api-key": writeKey.plaintextKey },
    });
    assert.equal(revokedRes.status, 401);
    assert.equal(revokedRes.body?.error, "API_KEY_REVOKED");
  });

  it("E01-E07. Customer Synchronization: identify upsert, optional email/phone, validation, partial update, and search/pagination", async () => {
    await provisionMerchant({ email: "owner@mako.vn", merchantName: "MAKO", merchantSlug: "mako" });
    const owner = await loginPortal("owner@mako.vn", "OwnerPassword123!");
    const key = await createApiKey(owner.accessToken, "iPOS", [API_KEY_SCOPE.CUSTOMERS_READ, API_KEY_SCOPE.CUSTOMERS_WRITE]);

    // E04: Missing externalCustomerId rejected
    const missingExt = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": key.plaintextKey },
      body: { email: "noext@example.vn" },
    });
    assert.equal(missingExt.status, 400);
    assert.equal(missingExt.body?.error, "INVALID_INPUT");

    // E03: Create customer without email or phone
    const minimal = await apiRequest<{ customer: { id: number; email: string | null; phone: string | null }; created: boolean }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/identify",
      {
        method: "POST",
        headers: { "x-api-key": key.plaintextKey },
        body: { externalCustomerId: "MIN-001", displayName: "Minimal Customer" },
      },
    );
    assert.equal(minimal.status, 201);
    assert.equal(minimal.body?.created, true);
    assert.equal(minimal.body?.customer.email, null);
    assert.equal(minimal.body?.customer.phone, null);

    // E01: Create customer with phone + metadata
    const first = await apiRequest<{
      customer: {
        id: number;
        externalCustomerId: string;
        email: string | null;
        phone: string | null;
        displayName: string | null;
        metadata: Record<string, unknown> | null;
      };
      created: boolean;
    }>(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": key.plaintextKey },
      body: {
        externalCustomerId: "POS-0901234567",
        phone: "0901234567",
        displayName: "Nguyen Van A",
        metadata: { source: "ipos" },
      },
    });
    assert.equal(first.status, 201);
    assert.equal(first.body?.created, true);

    // E02: Repeat identify -> 200 created: false, same DB ID
    const second = await apiRequest<{ customer: { id: number }; created: boolean }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/identify",
      {
        method: "POST",
        headers: { "x-api-key": key.plaintextKey },
        body: { externalCustomerId: "POS-0901234567" },
      },
    );
    assert.equal(second.status, 200);
    assert.equal(second.body?.created, false);
    assert.equal(second.body?.customer.id, first.body?.customer.id);

    // E06: Partial update overwrites only supplied fields, preserving phone & metadata
    const third = await apiRequest<{
      customer: {
        id: number;
        email: string | null;
        phone: string | null;
        displayName: string | null;
        metadata: Record<string, unknown> | null;
      };
      created: boolean;
    }>(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": key.plaintextKey },
      body: {
        externalCustomerId: "POS-0901234567",
        email: "nva@example.vn",
        displayName: "Nguyen Van A (VIP)",
      },
    });
    assert.equal(third.status, 200);
    assert.equal(third.body?.customer.email, "nva@example.vn");
    assert.equal(third.body?.customer.displayName, "Nguyen Van A (VIP)");
    assert.equal(third.body?.customer.phone, "0901234567");
    assert.deepEqual(third.body?.customer.metadata, { source: "ipos" });

    // E05: Second customer can share same email and phone with different externalCustomerId
    const another = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": key.plaintextKey },
      body: {
        externalCustomerId: "ZALO-998877",
        phone: "0901234567",
        email: "nva@example.vn",
      },
    });
    assert.equal(another.status, 201);

    // E07: Lookup filters + pagination metadata
    const byExternalId = await apiRequest<{ customers: Array<{ externalCustomerId: string }> }>(
      ctx.baseUrl,
      "/api/engine/v1/customers?externalCustomerId=POS-0901234567",
      { headers: { "x-api-key": key.plaintextKey } },
    );
    assert.equal(byExternalId.status, 200);
    assert.equal(byExternalId.body?.customers.length, 1);

    const byPhone = await apiRequest<{
      customers: Array<{ externalCustomerId: string }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(ctx.baseUrl, "/api/engine/v1/customers?phone=0901234567&page=1&limit=1", {
      headers: { "x-api-key": key.plaintextKey },
    });
    assert.equal(byPhone.status, 200);
    assert.equal(byPhone.body?.customers.length, 1);
    assert.deepEqual(byPhone.body?.pagination, { page: 1, limit: 1, total: 2, totalPages: 2 });

    const byEmail = await apiRequest<{ customers: Array<{ externalCustomerId: string }> }>(
      ctx.baseUrl,
      "/api/engine/v1/customers?email=nva@example.vn",
      { headers: { "x-api-key": key.plaintextKey } },
    );
    assert.equal(byEmail.status, 200);
    assert.equal(byEmail.body?.customers.length, 2);
  });

  it("E08. Concurrency: 20 simultaneous identify requests create strictly 1 customer with zero 500s", async () => {
    const provisioned = await provisionMerchant({
      email: "owner@race.vn",
      merchantName: "Race Shop",
      merchantSlug: "race-shop",
    });
    const owner = await loginPortal("owner@race.vn", "OwnerPassword123!");
    const key = await createApiKey(owner.accessToken, "Concurrent Key", [API_KEY_SCOPE.CUSTOMERS_READ, API_KEY_SCOPE.CUSTOMERS_WRITE]);

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        apiRequest<{ customer: { id: number; externalCustomerId: string }; created: boolean }>(
          ctx.baseUrl,
          "/api/engine/v1/customers/identify",
          {
            method: "POST",
            headers: { "x-api-key": key.plaintextKey },
            body: {
              externalCustomerId: "RACE-CUS-001",
              ...(index === 0 ? { phone: "0908889999" } : {}),
            },
          },
        ),
      ),
    );

    const customerIds = new Set<number>();
    for (const res of results) {
      assert.ok(res.status === 200 || res.status === 201, `Unexpected status ${res.status}`);
      assert.equal(res.body?.customer.externalCustomerId, "RACE-CUS-001");
      customerIds.add(res.body!.customer.id);
    }
    assert.equal(customerIds.size, 1);

    const dbCustomers = await ctx.prisma.customer.findMany({
      where: { merchantId: provisioned.merchant.id, externalCustomerId: "RACE-CUS-001" },
    });
    assert.equal(dbCustomers.length, 1);
  });

  it("F01-F06. Multi-tenant Isolation: shared externalCustomerId, cross-tenant read/mutate/spoof defenses", async () => {
    const mA = await provisionMerchant({ email: "owner@a.vn", merchantName: "MAKO", merchantSlug: "mako-iso" });
    const mB = await provisionMerchant({ email: "owner@b.vn", merchantName: "NOVA", merchantSlug: "nova-iso" });

    const ownerA = await loginPortal("owner@a.vn", "OwnerPassword123!");
    const ownerB = await loginPortal("owner@b.vn", "OwnerPassword123!");

    const keyA = await createApiKey(ownerA.accessToken, "Key A", [API_KEY_SCOPE.CUSTOMERS_READ, API_KEY_SCOPE.CUSTOMERS_WRITE]);
    const keyB = await createApiKey(ownerB.accessToken, "Key B", [API_KEY_SCOPE.CUSTOMERS_READ, API_KEY_SCOPE.CUSTOMERS_WRITE]);

    const staffBRes = await apiRequest<{ user: { id: number; accountStatus: string } }>(
      ctx.baseUrl,
      "/api/merchant/users",
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerB.accessToken}` },
        body: { email: "staff@b.vn", password: "StaffPassword123!" },
      },
    );
    assert.equal(staffBRes.status, 201);

    // F01: Both merchants can use externalCustomerId "CUS-001" independently
    const cusBRes = await apiRequest<{ customer: { id: number; merchantId: number } }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/identify",
      {
        method: "POST",
        headers: { "x-api-key": keyB.plaintextKey },
        body: { externalCustomerId: "CUS-001", email: "b@customer.vn", displayName: "Customer from NOVA" },
      },
    );
    assert.equal(cusBRes.status, 201);
    const cusBId = cusBRes.body!.customer.id;

    const cusARes = await apiRequest<{ customer: { id: number; merchantId: number } }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/identify",
      {
        method: "POST",
        headers: { "x-api-key": keyA.plaintextKey },
        body: { externalCustomerId: "CUS-001", email: "a@customer.vn", displayName: "Nguyen Van B" },
      },
    );
    assert.equal(cusARes.status, 201);
    assert.equal(cusARes.body?.customer.merchantId, mA.merchant.id);
    assert.notEqual(cusARes.body?.customer.id, cusBId);

    // F02 & F06: Listing with Key A (even spoofing ?merchantId=mB) returns only Merchant A customers
    const crossList = await apiRequest<{ customers: Array<{ merchantId: number; email: string | null }> }>(
      ctx.baseUrl,
      `/api/engine/v1/customers?merchantId=${mB.merchant.id}`,
      { headers: { "x-api-key": keyA.plaintextKey } },
    );
    assert.equal(crossList.status, 200);
    assert.equal(crossList.body?.customers.length, 1);
    assert.equal(crossList.body?.customers[0]?.merchantId, mA.merchant.id);

    // F06 (write): Passing merchantId in identify body is rejected
    const spoofBody = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": keyA.plaintextKey },
      body: { externalCustomerId: "CUS-SPOOF", merchantId: mB.merchant.id },
    });
    assert.equal(spoofBody.status, 400);

    // F03: Key A cannot access Merchant B's customer ID
    const crossGet = await apiRequest(ctx.baseUrl, `/api/engine/v1/customers/${cusBId}`, {
      headers: { "x-api-key": keyA.plaintextKey },
    });
    assert.equal(crossGet.status, 404);
    assert.equal(crossGet.body?.error, "CUSTOMER_NOT_FOUND");

    // F04: Owner A cannot suspend Merchant B's staff
    const crossSuspend = await apiRequest(ctx.baseUrl, `/api/merchant/users/${staffBRes.body!.user.id}/status`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      body: { accountStatus: "SUSPENDED" },
    });
    assert.equal(crossSuspend.status, 404);
    const staffBStillActive = await ctx.prisma.user.findUnique({ where: { id: staffBRes.body!.user.id } });
    assert.equal(staffBStillActive?.accountStatus, "ACTIVE");

    // F05: Owner A cannot revoke Merchant B's API key, and Key B still works
    const crossRevoke = await apiRequest(ctx.baseUrl, `/api/merchant/api-keys/${keyB.apiKey.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
    });
    assert.equal(crossRevoke.status, 404);

    const keyBStillWorks = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { "x-api-key": keyB.plaintextKey },
    });
    assert.equal(keyBStillWorks.status, 200);
  });

  it("G01-G06. Merchant Lifecycle: suspend Merchant A blocks A (Owner/Staff/API Key), spares B, restores cleanly without reactivating suspended Staff/revoked Keys", async () => {
    const mA = await provisionMerchant({ email: "owner@mako-life.vn", merchantName: "MAKO", merchantSlug: "mako-life" });
    await provisionMerchant({ email: "owner@nova-life.vn", merchantName: "NOVA", merchantSlug: "nova-life" });

    const ownerA = await loginPortal("owner@mako-life.vn", "OwnerPassword123!");
    const ownerB = await loginPortal("owner@nova-life.vn", "OwnerPassword123!");

    await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      body: { email: "active-staff@mako.vn", password: "StaffPassword123!" },
    });
    const activeStaffA = await loginPortal("active-staff@mako.vn", "StaffPassword123!");

    const suspendedStaffRes = await apiRequest<{ user: { id: number } }>(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      body: { email: "locked-staff@mako.vn", password: "StaffPassword123!" },
    });
    await apiRequest(ctx.baseUrl, `/api/merchant/users/${suspendedStaffRes.body!.user.id}/status`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
      body: { accountStatus: "SUSPENDED" },
    });

    const activeKeyA = await createApiKey(ownerA.accessToken, "Active Key A", [API_KEY_SCOPE.CUSTOMERS_READ, API_KEY_SCOPE.CUSTOMERS_WRITE]);
    const revokedKeyA = await createApiKey(ownerA.accessToken, "Revoked Key A", [API_KEY_SCOPE.CUSTOMERS_READ]);
    await apiRequest(ctx.baseUrl, `/api/merchant/api-keys/${revokedKeyA.apiKey.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
    });
    const activeKeyB = await createApiKey(ownerB.accessToken, "Active Key B", [API_KEY_SCOPE.CUSTOMERS_READ]);

    // Create customer before suspending Merchant A
    await apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": activeKeyA.plaintextKey },
      body: { externalCustomerId: "CUS-KEEP-001", displayName: "Preserved Customer" },
    });

    // G01: Lock Merchant A
    const suspendA = await apiRequest<{ merchant: { isActive: boolean } }>(
      ctx.baseUrl,
      `/api/admin/merchants/${mA.merchant.id}/status`,
      {
        method: "PATCH",
        headers: { "x-admin-key": TEST_ADMIN_KEY },
        body: { isActive: false },
      },
    );
    assert.equal(suspendA.status, 200);
    assert.equal(suspendA.body?.merchant.isActive, false);

    // G02: Owner A + Active Staff A blocked on login, refresh, and API calls
    for (const blockedToken of [ownerA.accessToken, activeStaffA.accessToken]) {
      const apiRes = await apiRequest(ctx.baseUrl, "/api/merchant/me", {
        headers: { authorization: `Bearer ${blockedToken}` },
      });
      assert.equal(apiRes.status, 403);
      assert.equal(apiRes.body?.error, "MERCHANT_NOT_ACTIVE");
    }

    const staffRefreshBlocked = await apiRequest(ctx.baseUrl, "/api/auth/refresh", {
      method: "POST",
      headers: { cookie: activeStaffA.refreshCookie },
    });
    assert.equal(staffRefreshBlocked.status, 403);
    assert.equal(staffRefreshBlocked.body?.error, "MERCHANT_NOT_ACTIVE");

    const ownerLoginBlocked = await apiRequest(ctx.baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "owner@mako-life.vn", password: "OwnerPassword123!" },
    });
    assert.equal(ownerLoginBlocked.status, 403);
    assert.equal(ownerLoginBlocked.body?.error, "MERCHANT_NOT_ACTIVE");

    // G03: API Key A blocked
    const keyABlocked = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { "x-api-key": activeKeyA.plaintextKey },
    });
    assert.equal(keyABlocked.status, 403);
    assert.equal(keyABlocked.body?.error, "MERCHANT_NOT_ACTIVE");

    // G04: Merchant B unaffected
    const ownerBMe = await apiRequest(ctx.baseUrl, "/api/merchant/me", {
      headers: { authorization: `Bearer ${ownerB.accessToken}` },
    });
    assert.equal(ownerBMe.status, 200);
    const keyBRes = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { "x-api-key": activeKeyB.plaintextKey },
    });
    assert.equal(keyBRes.status, 200);

    // G05: Reactivate Merchant A -> Owner, Active Staff, Active API Key, and Customers restored
    const activateA = await apiRequest<{ merchant: { isActive: boolean } }>(
      ctx.baseUrl,
      `/api/admin/merchants/${mA.merchant.id}/status`,
      {
        method: "PATCH",
        headers: { "x-admin-key": TEST_ADMIN_KEY },
        body: { isActive: true },
      },
    );
    assert.equal(activateA.status, 200);
    assert.equal(activateA.body?.merchant.isActive, true);

    const ownerRestored = await apiRequest(ctx.baseUrl, "/api/merchant/me", {
      headers: { authorization: `Bearer ${ownerA.accessToken}` },
    });
    assert.equal(ownerRestored.status, 200);

    const staffRestored = await apiRequest(ctx.baseUrl, "/api/merchant/me", {
      headers: { authorization: `Bearer ${activeStaffA.accessToken}` },
    });
    assert.equal(staffRestored.status, 200);

    const customersRestored = await apiRequest<{ customers: Array<{ externalCustomerId: string }> }>(
      ctx.baseUrl,
      "/api/engine/v1/customers?externalCustomerId=CUS-KEEP-001",
      { headers: { "x-api-key": activeKeyA.plaintextKey } },
    );
    assert.equal(customersRestored.status, 200);
    assert.equal(customersRestored.body?.customers.length, 1);

    // G06: Previously suspended Staff & revoked API Key remain inactive
    const lockedStaffLogin = await apiRequest(ctx.baseUrl, "/api/auth/login", {
      method: "POST",
      body: { email: "locked-staff@mako.vn", password: "StaffPassword123!" },
    });
    assert.equal(lockedStaffLogin.status, 403);
    assert.equal(lockedStaffLogin.body?.error, "ACCOUNT_SUSPENDED");

    const revokedKeyStillBlocked = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers", {
      headers: { "x-api-key": revokedKeyA.plaintextKey },
    });
    assert.equal(revokedKeyStillBlocked.status, 401);
    assert.equal(revokedKeyStillBlocked.body?.error, "API_KEY_REVOKED");
  });
});
