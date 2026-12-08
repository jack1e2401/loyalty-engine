import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { API_KEY_SCOPE } from "../../../../apps/backend/src/lib/api-key-scopes.js";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  configureLoyaltyProgram,
  createApiKey,
  login,
  postEvent,
  provisionMerchant,
} from "./helpers.js";

describe("Phase 3-4 Operational Polish — Event Read, Merchant Ledger/Summary, External Balance & Control Plane Reverse", () => {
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

  it("covers all 7 P0+P1 Operational Polish endpoints, RBAC (Staff vs Owner), and tenant isolation", async () => {
    // Setup Tenant A (Owner + Staff + API Keys) and Tenant B
    const { merchant: merchantA } = await provisionMerchant(ctx, "polish-a", "owner@polish-a.test");
    const ownerTokenA = await login(ctx, "owner@polish-a.test");
    await configureLoyaltyProgram(ctx, ownerTokenA, {
      amountPerPoint: "10000",
      expiration: { mode: "ROLLING", expiryDays: 5 },
    });

    const staffRes = await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: { email: "staff@polish-a.test", password: "StaffPassword123!", name: "Staff A" },
    });
    assert.equal(staffRes.status, 201);
    const staffTokenA = await login(ctx, "staff@polish-a.test", "StaffPassword123!");

    const fullKeyA = await createApiKey(ctx, ownerTokenA, "Full Event+Points Key", [
      API_KEY_SCOPE.EVENTS_WRITE,
      API_KEY_SCOPE.EVENTS_READ,
      API_KEY_SCOPE.POINTS_READ,
      API_KEY_SCOPE.POINTS_BURN,
    ]);
    const writeOnlyKeyA = await createApiKey(ctx, ownerTokenA, "Write Only Key", [
      API_KEY_SCOPE.EVENTS_WRITE,
    ]);

    const { merchant: merchantB } = await provisionMerchant(ctx, "polish-b", "owner@polish-b.test");
    const ownerTokenB = await login(ctx, "owner@polish-b.test");
    const keyB = await createApiKey(ctx, ownerTokenB, "Key B", [
      API_KEY_SCOPE.EVENTS_READ,
      API_KEY_SCOPE.POINTS_READ,
    ]);
    void merchantB;

    // Ingest 2 ORDER_PAID events for two customers in Tenant A
    const paid1 = await postEvent<{ result: { ledgerId: string } }>(ctx, fullKeyA.plainKey, {
      eventId: "evt_p_1",
      type: "ORDER_PAID",
      externalCustomerId: "EXT_CUS_1",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_P_1", amount: "100000", currency: "VND" },
    });
    assert.equal(paid1.status, 200);

    const paid2 = await postEvent<{ result: { ledgerId: string } }>(ctx, fullKeyA.plainKey, {
      eventId: "evt_p_2",
      type: "ORDER_PAID",
      externalCustomerId: "EXT_CUS_2",
      occurredAt: "2026-12-07T07:05:00Z",
      data: { orderId: "ORD_P_2", amount: "200000", currency: "VND" },
    });
    assert.equal(paid2.status, 200);

    // 1. GET /api/engine/v1/events/:eventId
    const engineEventForbidden = await apiRequest(ctx.baseUrl, "/api/engine/v1/events/evt_p_1", {
      headers: { "x-api-key": writeOnlyKeyA.plainKey },
    });
    assert.equal(engineEventForbidden.status, 403);

    const engineEventOk = await apiRequest<{ eventId: string; status: string; result: { earnedPoints: string } }>(
      ctx.baseUrl,
      "/api/engine/v1/events/evt_p_1",
      { headers: { "x-api-key": fullKeyA.plainKey } },
    );
    assert.equal(engineEventOk.status, 200);
    assert.equal(engineEventOk.body?.eventId, "evt_p_1");
    assert.equal(engineEventOk.body?.status, "PROCESSED");
    assert.equal(engineEventOk.body?.result.earnedPoints, "10");

    // Cross-tenant isolation on Engine Event lookup
    const engineEventB = await apiRequest<{ code: string }>(
      ctx.baseUrl,
      "/api/engine/v1/events/evt_p_1",
      { headers: { "x-api-key": keyB.plainKey } },
    );
    assert.equal(engineEventB.status, 404);
    assert.equal(engineEventB.body?.code, "EVENT_NOT_FOUND");

    // 2. GET /api/engine/v1/customers/by-external/:externalCustomerId/points/balance
    const extBalOk = await apiRequest<{ availableBalance: string; customerId: number }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/by-external/EXT_CUS_1/points/balance",
      { headers: { "x-api-key": fullKeyA.plainKey } },
    );
    assert.equal(extBalOk.status, 200);
    assert.equal(extBalOk.body?.availableBalance, "10");
    const customer1Id = extBalOk.body!.customerId;

    const extBalNotFound = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      "/api/engine/v1/customers/by-external/NON_EXISTENT/points/balance",
      { headers: { "x-api-key": fullKeyA.plainKey } },
    );
    assert.equal(extBalNotFound.status, 404);
    assert.equal(extBalNotFound.body?.error, "CUSTOMER_NOT_FOUND");

    // 3. GET /api/merchant/loyalty/events (Staff & Owner allowed, tenant isolated)
    const listEventsRes = await apiRequest<{
      events: Array<{ eventId: string; orderId: string; externalCustomerId: string }>;
      pagination: { total: number };
    }>(ctx.baseUrl, "/api/merchant/loyalty/events?orderId=ORD_P_1", {
      headers: { authorization: `Bearer ${staffTokenA}` },
    });
    assert.equal(listEventsRes.status, 200);
    assert.equal(listEventsRes.body?.pagination.total, 1);
    assert.equal(listEventsRes.body?.events[0]?.eventId, "evt_p_1");
    assert.equal(listEventsRes.body?.events[0]?.externalCustomerId, "EXT_CUS_1");

    // 4. GET /api/merchant/loyalty/events/:eventId
    const detailEventRes = await apiRequest<{
      eventId: string;
      merchantId: number;
      payload: { data: { orderId: string } };
      result: { earnedPoints: string };
    }>(ctx.baseUrl, "/api/merchant/loyalty/events/evt_p_2", {
      headers: { authorization: `Bearer ${staffTokenA}` },
    });
    assert.equal(detailEventRes.status, 200);
    assert.equal(detailEventRes.body?.merchantId, merchantA.id);
    assert.equal(detailEventRes.body?.payload.data.orderId, "ORD_P_2");
    assert.equal(detailEventRes.body?.result.earnedPoints, "20");

    // Cross-tenant detail blocked
    const detailEventB = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/events/evt_p_2", {
      headers: { authorization: `Bearer ${ownerTokenB}` },
    });
    assert.equal(detailEventB.status, 404);

    // 5. GET /api/merchant/loyalty/points/ledger (merchant-wide)
    const merchantLedgerRes = await apiRequest<{
      entries: Array<{ id: number; externalCustomerId: string; referenceId: string }>;
      pagination: { total: number };
    }>(ctx.baseUrl, "/api/merchant/loyalty/points/ledger?type=EARN", {
      headers: { authorization: `Bearer ${staffTokenA}` },
    });
    assert.equal(merchantLedgerRes.status, 200);
    assert.equal(merchantLedgerRes.body?.pagination.total, 2);

    // 6. GET /api/merchant/loyalty/points/summary
    const summaryRes = await apiRequest<{
      totalRawBalance: string;
      totalDebt: string;
      expiringIn7Days: string;
      expiringIn30Days: string;
      period: { totalEarned: string };
    }>(ctx.baseUrl, "/api/merchant/loyalty/points/summary", {
      headers: { authorization: `Bearer ${staffTokenA}` },
    });
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.body?.totalRawBalance, "30");
    assert.equal(summaryRes.body?.totalDebt, "0");
    assert.equal(summaryRes.body?.expiringIn7Days, "30");
    assert.equal(summaryRes.body?.expiringIn30Days, "30");
    assert.equal(summaryRes.body?.period.totalEarned, "30");

    // 7. POST /api/merchant/loyalty/customers/:customerId/points/reverse (Owner-only)
    const staffReverseForbidden = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer1Id}/points/reverse`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${staffTokenA}`,
          "idempotency-key": "portal:rev_1:reverse",
        },
        body: {
          originalLedgerId: Number(paid1.body!.result.ledgerId),
          source: "PORTAL_ADMIN",
          referenceId: "CSKH_1",
          reason: "Mistaken earn",
        },
      },
    );
    assert.equal(staffReverseForbidden.status, 403);

    // Phase 5 Guardrail: generic Control Plane reverse must reject EVENT_ENGINE ledgers with 409 DOMAIN_OWNED_LEDGER.
    const ownerReverseDomainOwned = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer1Id}/points/reverse`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerTokenA}`,
          "idempotency-key": "portal:rev_domain_owned:reverse",
        },
        body: {
          originalLedgerId: Number(paid1.body!.result.ledgerId),
          source: "PORTAL_ADMIN",
          referenceId: "CSKH_1",
          reason: "Mistaken earn",
        },
      },
    );
    assert.equal(ownerReverseDomainOwned.status, 409);
    assert.equal(ownerReverseDomainOwned.body?.error, "DOMAIN_OWNED_LEDGER");

    // Standalone (non-domain-owned) earn can still be reversed via Control Plane /points/reverse.
    const standaloneEarnKey = await createApiKey(ctx, ownerTokenA, "Standalone Points Key", [
      API_KEY_SCOPE.POINTS_EARN,
    ]);
    const standaloneEarn = await apiRequest<{ ledgerId: number }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer1Id}/points/earn`,
      {
        method: "POST",
        headers: {
          "x-api-key": standaloneEarnKey.plainKey,
          "idempotency-key": "pos:standalone_1:earn",
        },
        body: {
          amount: "10",
          expiresAt: null,
          source: "POS_MANUAL",
          referenceId: "POS_MAN_1",
        },
      },
    );
    assert.equal(standaloneEarn.status, 201);

    const ownerReverseOk = await apiRequest<{ type: string; amount: string; reversalOfId: number }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer1Id}/points/reverse`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerTokenA}`,
          "idempotency-key": "portal:rev_1:reverse",
        },
        body: {
          originalLedgerId: standaloneEarn.body!.ledgerId,
          source: "PORTAL_ADMIN",
          referenceId: "CSKH_1",
          reason: "Mistaken earn",
        },
      },
    );
    assert.equal(ownerReverseOk.status, 201);
    assert.equal(ownerReverseOk.body?.type, "REVERSE");
    assert.equal(ownerReverseOk.body?.amount, "-10");
    assert.equal(ownerReverseOk.body?.reversalOfId, standaloneEarn.body!.ledgerId);

    // Summary now reflects 30 rawBalance (30 from events + 10 standalone - 10 reversed) and -10 totalReversed
    const summaryAfter = await apiRequest<{
      totalRawBalance: string;
      period: { totalReversed: string };
    }>(ctx.baseUrl, "/api/merchant/loyalty/points/summary", {
      headers: { authorization: `Bearer ${ownerTokenA}` },
    });
    assert.equal(summaryAfter.status, 200);
    assert.equal(summaryAfter.body?.totalRawBalance, "30");
    assert.equal(summaryAfter.body?.period.totalReversed, "-10");
  });
});
