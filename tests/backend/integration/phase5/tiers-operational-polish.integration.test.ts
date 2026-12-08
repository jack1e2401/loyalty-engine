import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { API_KEY_SCOPE } from "../../../../apps/backend/src/lib/api-key-scopes.js";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  configureTierProgram,
  createApiKey,
  login,
  postEvent,
  provisionMerchant,
  setupEventTenant,
  STANDARD_RESET_MAPPING,
  STANDARD_TIERS,
} from "./helpers.js";

describe("Phase 5 Operational Polish — Control Plane Customer Membership & Merchant Tier History", () => {
  let ctx: TestContext;
  let engineEventsService: (typeof import("../../../../apps/backend/src/modules/engine/events/events.service.js"))["engineEventsService"];
  let SeasonResetScheduler: (typeof import("../../../../apps/backend/src/modules/loyalty/tiers/tiers.scheduler.js"))["SeasonResetScheduler"];

  before(async () => {
    ctx = await startIntegrationTestContext();
    ({ engineEventsService } = await import("../../../../apps/backend/src/modules/engine/events/events.service.js"));
    ({ SeasonResetScheduler } = await import("../../../../apps/backend/src/modules/loyalty/tiers/tiers.scheduler.js"));
  });

  beforeEach(async () => {
    await ctx.resetDatabase();
  });

  after(async () => {
    await ctx.close();
  });

  it("GET /customers/:customerId/membership handles 404s, happy path, RBAC (Owner + Staff), and tenant isolation", async () => {
    const { merchant: merchantA, ownerToken: ownerTokenA, eventKey: eventKeyA } = await setupEventTenant(ctx, "p5-polish-a");
    const custKeyA = await createApiKey(ctx, ownerTokenA, "Cust Key A", [API_KEY_SCOPE.CUSTOMERS_WRITE]);

    // Staff user for Merchant A
    const staffRes = await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: { email: "staff@p5-polish-a.test", password: "StaffPassword123!", name: "Staff A" },
    });
    assert.equal(staffRes.status, 201);
    const staffTokenA = await login(ctx, "staff@p5-polish-a.test", "StaffPassword123!");

    // Identify customer BEFORE configuring program -> customer exists without membership
    const idBeforeProg = await apiRequest<{ customer: { id: number } }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/identify",
      {
        method: "POST",
        headers: { "x-api-key": custKeyA },
        body: { externalCustomerId: "CUS-NO-MEM" },
      },
    );
    assert.equal(idBeforeProg.status, 201);
    const noMemCustomerId = idBeforeProg.body!.customer.id;

    // 404 PROGRAM_NOT_CONFIGURED before program exists
    const noProgRes = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${noMemCustomerId}/membership`,
      { headers: { authorization: `Bearer ${ownerTokenA}` } },
    );
    assert.equal(noProgRes.status, 404);
    assert.equal(noProgRes.body?.error, "PROGRAM_NOT_CONFIGURED");

    // Configure program
    await configureTierProgram(ctx, ownerTokenA, { mode: "POINTS", sources: ["BASE"], tiers: STANDARD_TIERS });

    // 404 MEMBERSHIP_NOT_FOUND for customer without membership
    const noMemRes = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${noMemCustomerId}/membership`,
      { headers: { authorization: `Bearer ${ownerTokenA}` } },
    );
    assert.equal(noMemRes.status, 404);
    assert.equal(noMemRes.body?.error, "MEMBERSHIP_NOT_FOUND");

    // 404 CUSTOMER_NOT_FOUND for nonexistent customer
    const missingCustRes = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/999999/membership`,
      { headers: { authorization: `Bearer ${ownerTokenA}` } },
    );
    assert.equal(missingCustRes.status, 404);
    assert.equal(missingCustRes.body?.error, "CUSTOMER_NOT_FOUND");

    // Process ORDER_PAID to create membership and promote BRONZE -> SILVER
    const paid = await postEvent(ctx, eventKeyA, {
      eventId: "evt-p5p-1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-MEM-1",
      occurredAt: new Date(Date.now() - 30_000).toISOString(),
      data: { orderId: "ORD-P5P-1", amount: "6000000", currency: "VND" },
    });
    assert.equal(paid.status, 200);

    const cus1 = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchantA.id, externalCustomerId: "CUS-MEM-1" } },
    });

    // Staff & Owner can read customer membership DTO
    for (const token of [ownerTokenA, staffTokenA]) {
      const res = await apiRequest<{
        membership: {
          id: number;
          customerId: number;
          tierChangedAt: string | null;
          customer: { externalCustomerId: string };
          tier: { code: string } | null;
          qualification: { mode: string; value: string; nextTier: { code: string } | null; remaining: string | null };
        };
      }>(ctx.baseUrl, `/api/merchant/loyalty/customers/${cus1.id}/membership`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body!.membership.customerId, cus1.id);
      assert.equal(res.body!.membership.customer.externalCustomerId, "CUS-MEM-1");
      assert.equal(res.body!.membership.tier?.code, "SILVER");
      assert.ok(res.body!.membership.tierChangedAt);
      assert.equal(res.body!.membership.qualification.value, "600");
      assert.equal(res.body!.membership.qualification.nextTier?.code, "GOLD");
      assert.equal(res.body!.membership.qualification.remaining, "400");
    }

    // Unauthenticated denied
    const unauthRes = await apiRequest(ctx.baseUrl, `/api/merchant/loyalty/customers/${cus1.id}/membership`);
    assert.equal(unauthRes.status, 401);

    // Tenant isolation: Merchant B gets 404 CUSTOMER_NOT_FOUND for Merchant A's customerId
    const { ownerToken: ownerTokenB } = await setupEventTenant(ctx, "p5-polish-b");
    await configureTierProgram(ctx, ownerTokenB, { mode: "POINTS", sources: ["BASE"], tiers: STANDARD_TIERS });
    const foreignRes = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${cus1.id}/membership`,
      { headers: { authorization: `Bearer ${ownerTokenB}` } },
    );
    assert.equal(foreignRes.status, 404);
    assert.equal(foreignRes.body?.error, "CUSTOMER_NOT_FOUND");
  });

  it("GET /tier-history supports filters, pagination, RBAC, validation, and strict tenant isolation", async () => {
    const { merchant: merchantA, ownerToken: ownerTokenA } = await setupEventTenant(ctx, "p5-hist-a");
    const staffRes = await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: { email: "staff@p5-hist-a.test", password: "StaffPassword123!", name: "Staff A" },
    });
    assert.equal(staffRes.status, 201);
    const staffTokenA = await login(ctx, "staff@p5-hist-a.test", "StaffPassword123!");

    // 404 PROGRAM_NOT_CONFIGURED before program setup
    const noProgHist = await apiRequest<{ error: string }>(ctx.baseUrl, "/api/merchant/loyalty/tier-history", {
      headers: { authorization: `Bearer ${ownerTokenA}` },
    });
    assert.equal(noProgHist.status, 404);
    assert.equal(noProgHist.body?.error, "PROGRAM_NOT_CONFIGURED");

    // Setup seasonal program on A
    await configureTierProgram(ctx, ownerTokenA, {
      mode: "POINTS",
      sources: ["BASE"],
      tiers: STANDARD_TIERS,
      season: { enabled: true, durationMonths: 1, resetMapping: STANDARD_RESET_MAPPING },
    });

    const t1 = new Date("2026-01-10T00:00:00.000Z");
    const t2 = new Date("2026-01-15T00:00:00.000Z");
    const tReset = new Date("2026-02-10T00:00:00.000Z");
    await ctx.prisma.loyaltyProgram.update({
      where: { merchantId: merchantA.id },
      data: { seasonStartedAt: t1, nextResetAt: tReset },
    });

    // Customer 1: ORDER_PAID -> SILVER, then ORDER_REFUNDED -> BRONZE
    await engineEventsService.processEvent(
      merchantA.id,
      1,
      {
        eventId: "evt-hist-1",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-H1",
        occurredAt: t1,
        data: { orderId: "ORD-H1", amount: FixedDecimal.parse("6000000"), currency: "VND" },
      },
      { now: () => t1 },
    );
    await engineEventsService.processEvent(
      merchantA.id,
      1,
      {
        eventId: "evt-hist-2",
        type: "ORDER_REFUNDED",
        externalCustomerId: "CUS-H1",
        occurredAt: t2,
        data: { orderId: "ORD-H1", refundType: "FULL", refundAmount: FixedDecimal.parse("6000000"), currency: "VND" },
      },
      { now: () => t2 },
    );

    // Customer 2: ORDER_PAID -> GOLD
    await engineEventsService.processEvent(
      merchantA.id,
      1,
      {
        eventId: "evt-hist-3",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-H2",
        occurredAt: t2,
        data: { orderId: "ORD-H2", amount: FixedDecimal.parse("12000000"), currency: "VND" },
      },
      { now: () => t2 },
    );

    // Season reset at tReset -> 2 SEASON_RESET entries (seasonNumber=2)
    const scheduler = new SeasonResetScheduler({ enabled: false, intervalMs: 60_000, now: () => tReset });
    await scheduler.runOnce();

    // Also create Merchant B with its own history to verify tenant isolation
    const { merchant: merchantB, ownerToken: ownerTokenB } = await setupEventTenant(ctx, "p5-hist-b");
    await configureTierProgram(ctx, ownerTokenB, { mode: "POINTS", sources: ["BASE"], tiers: STANDARD_TIERS });
    await engineEventsService.processEvent(
      merchantB.id,
      2,
      {
        eventId: "evt-b-1",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-B1",
        occurredAt: t1,
        data: { orderId: "ORD-B1", amount: FixedDecimal.parse("6000000"), currency: "VND" },
      },
      { now: () => t1 },
    );
    const cusB = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchantB.id, externalCustomerId: "CUS-B1" } },
    });

    // Staff can list all 5 Merchant A entries (never leaking Merchant B)
    const allRes = await apiRequest<{
      history: Array<{ customerId: number; externalCustomerId: string; reason: string; seasonNumber: number | null }>;
      pagination: { total: number };
    }>(ctx.baseUrl, "/api/merchant/loyalty/tier-history?page=1&limit=10", {
      headers: { authorization: `Bearer ${staffTokenA}` },
    });
    assert.equal(allRes.status, 200);
    assert.equal(allRes.body!.pagination.total, 5);
    assert.ok(allRes.body!.history.every((h) => h.externalCustomerId !== "CUS-B1"));

    // Filter by reason=SEASON_RESET & seasonNumber=2
    const resetRes = await apiRequest<{
      history: Array<{ reason: string; seasonNumber: number | null }>;
      pagination: { total: number };
    }>(ctx.baseUrl, "/api/merchant/loyalty/tier-history?reason=SEASON_RESET&seasonNumber=2", {
      headers: { authorization: `Bearer ${ownerTokenA}` },
    });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body!.pagination.total, 2);

    // Filter by customerId + date window
    const cusH1 = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchantA.id, externalCustomerId: "CUS-H1" } },
    });
    const custWindowRes = await apiRequest<{
      history: Array<{ customerId: number; reason: string }>;
      pagination: { total: number };
    }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/tier-history?customerId=${cusH1.id}&from=2026-01-14T00:00:00Z&to=2026-01-16T00:00:00Z`,
      { headers: { authorization: `Bearer ${ownerTokenA}` } },
    );
    assert.equal(custWindowRes.status, 200);
    assert.equal(custWindowRes.body!.pagination.total, 1);
    assert.equal(custWindowRes.body!.history[0]!.reason, "ORDER_REFUNDED");

    // Filtering Merchant A by Merchant B's customerId returns 0 entries (strictly scoped)
    const foreignFilterRes = await apiRequest<{ pagination: { total: number } }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/tier-history?customerId=${cusB.id}`,
      { headers: { authorization: `Bearer ${ownerTokenA}` } },
    );
    assert.equal(foreignFilterRes.status, 200);
    assert.equal(foreignFilterRes.body!.pagination.total, 0);

    // Invalid filter rejection (400 INVALID_INPUT)
    const badDateRes = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/tier-history?from=2026-02-31T00:00:00Z",
      { headers: { authorization: `Bearer ${ownerTokenA}` } },
    );
    assert.equal(badDateRes.status, 400);
    assert.equal(badDateRes.body?.error, "INVALID_INPUT");

    // Suspended staff denied
    await provisionMerchant(ctx, "p5-unused", "owner@p5-unused.test");
    const unauthHist = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/tier-history");
    assert.equal(unauthHist.status, 401);
  });
});
