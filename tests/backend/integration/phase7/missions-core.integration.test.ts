import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  createAndActivateMission,
  createApiKey,
  createCustomer,
  postEvent,
  setupMissionsTenant,
} from "./helpers.js";

describe("Phase 7 Mission Engine — Core, Deduplication, Window, Budget Race & Security (M01-M06, M14)", () => {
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

  it("M01: processes ORDER_COUNT, SPEND_TOTAL (VND only), CHECKIN, and CUSTOM_EVENT_COUNT with verified scopes", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m01-tenant");
    const customer = await createCustomer(ctx, engineKey, "cust-m01");

    const now = Date.now();
    const startsAt = new Date(now - 60_000).toISOString();
    const endsAt = new Date(now + 3_600_000).toISOString();

    const mOrderCount = await createAndActivateMission(ctx, ownerToken, {
      name: "2 Orders",
      type: "ORDER_COUNT",
      target: 2,
      rewardPoints: "50",
      budgetTotal: "200",
      startsAt,
      endsAt,
    });
    const mSpend = await createAndActivateMission(ctx, ownerToken, {
      name: "Spend 100k VND",
      type: "SPEND_TOTAL",
      target: "100000",
      rewardPoints: "80",
      budgetTotal: "200",
      startsAt,
      endsAt,
    });
    const mCheckin = await createAndActivateMission(ctx, ownerToken, {
      name: "Daily Check-in",
      type: "CHECKIN",
      target: 1,
      rewardPoints: "25",
      budgetTotal: "100",
      startsAt,
      endsAt,
    });
    const mCustom = await createAndActivateMission(ctx, ownerToken, {
      name: "Complete Profile",
      type: "CUSTOM_EVENT_COUNT",
      customEventName: "profile.completed",
      target: 1,
      rewardPoints: "30",
      budgetTotal: "100",
      startsAt,
      endsAt,
    });

    // 1. Order 1: 60,000 VND -> ORDER_COUNT 1/2, SPEND_TOTAL 60000/100000 (no mission grant yet)
    const ord1 = await postEvent(ctx, engineKey, {
      eventId: "m01-ord-1",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M01-1", amount: "60000", currency: "VND" },
    });
    assert.equal(ord1.status, 200);

    // 2. Order 2: 50,000 VND -> ORDER_COUNT 2/2 (+50), SPEND_TOTAL 110000/100000 (+80)
    const ord2 = await postEvent(ctx, engineKey, {
      eventId: "m01-ord-2",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M01-2", amount: "50000", currency: "VND" },
    });
    assert.equal(ord2.status, 200);

    // 3. CHECKIN -> +25
    const chk = await postEvent(ctx, engineKey, {
      eventId: "m01-chk-1",
      type: "CHECKIN",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: {},
    });
    assert.equal(chk.status, 200);

    // 4. CUSTOM_EVENT -> +30
    const custEvt = await postEvent(ctx, engineKey, {
      eventId: "m01-cust-1",
      type: "CUSTOM_EVENT",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { eventName: "profile.completed", actionId: "act-1" },
    });
    assert.equal(custEvt.status, 200);

    // Verify customer missions endpoint & summary
    const custMissionsRes = await apiRequest<{
      missions: Array<{ missionId: number; progressStatus: string; earnedPoints: string }>;
    }>(ctx.baseUrl, `/api/engine/v1/customers/${customer.id}/missions`, {
      method: "GET",
      headers: { "x-api-key": engineKey },
    });
    assert.equal(custMissionsRes.status, 200);
    assert.equal(custMissionsRes.body!.missions.length, 4);
    for (const m of custMissionsRes.body!.missions) {
      assert.equal(m.progressStatus, "COMPLETED");
    }

    // Verify scope enforcement on missions:read
    const readOnlyEventsKey = await createApiKey(ctx, ownerToken, "no-missions-read", ["events:read"]);
    const forbiddenMissions = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer.id}/missions`,
      {
        method: "GET",
        headers: { "x-api-key": readOnlyEventsKey },
      },
    );
    assert.equal(forbiddenMissions.status, 403);

    const summaryRes = await apiRequest<{
      counts: { active: number };
      budget: { totalUsed: string };
    }>(ctx.baseUrl, "/api/merchant/loyalty/missions/summary", {
      method: "GET",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.body!.counts.active, 4);
    assert.equal(summaryRes.body!.budget.totalUsed, "185"); // 50 + 80 + 25 + 30

    // Base earn (6 + 5 = 11) + mission grants (50 + 80 + 25 + 30 = 185) = 196
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "196");

    const progresses = await ctx.prisma.missionProgress.findMany({
      where: { merchantId: merchant.id, customerId: customer.id },
      orderBy: { missionId: "asc" },
    });
    assert.equal(progresses.length, 4);
    assert.ok(progresses.every((p) => p.status === "COMPLETED" && p.activeGrantLedgerId !== null));
    assert.ok(mOrderCount.id && mSpend.id && mCheckin.id && mCustom.id);
  });

  it("M02: deduplicates duplicate eventId, duplicate actionId across eventIds, and duplicate UTC day check-in", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m02-tenant");
    const customer = await createCustomer(ctx, engineKey, "cust-m02");

    const now = Date.now();
    const startsAt = new Date(now - 60_000).toISOString();
    const endsAt = new Date(now + 3_600_000).toISOString();

    await createAndActivateMission(ctx, ownerToken, {
      name: "Checkin x2",
      type: "CHECKIN",
      target: 2,
      rewardPoints: "50",
      budgetTotal: "100",
      startsAt,
      endsAt,
    });
    await createAndActivateMission(ctx, ownerToken, {
      name: "Referral x2",
      type: "CUSTOM_EVENT_COUNT",
      customEventName: "user.referred",
      target: 2,
      rewardPoints: "100",
      budgetTotal: "200",
      startsAt,
      endsAt,
    });

    // Check-in 1
    const chkOccurredAt = new Date().toISOString();
    const chk1 = await postEvent(ctx, engineKey, {
      eventId: "m02-chk-1",
      type: "CHECKIN",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: chkOccurredAt,
      data: {},
    });
    assert.equal(chk1.status, 200);

    // Same eventId replay -> 200 idempotent, no extra progress
    const chk1Replay = await postEvent(ctx, engineKey, {
      eventId: "m02-chk-1",
      type: "CHECKIN",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: chkOccurredAt,
      data: {},
    });
    assert.equal(chk1Replay.status, 200);

    // Different eventId same UTC day -> 409 DUPLICATE_BUSINESS_EVENT
    const chk2SameDay = await postEvent(ctx, engineKey, {
      eventId: "m02-chk-2",
      type: "CHECKIN",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: {},
    });
    assert.equal(chk2SameDay.status, 409);
    assert.equal(chk2SameDay.body?.error, "DUPLICATE_BUSINESS_EVENT");

    // Custom event 1
    const cust1 = await postEvent(ctx, engineKey, {
      eventId: "m02-cust-1",
      type: "CUSTOM_EVENT",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { eventName: "user.referred", actionId: "ref-abc" },
    });
    assert.equal(cust1.status, 200);

    // Different eventId same actionId -> 409 DUPLICATE_BUSINESS_EVENT
    const cust2DupAction = await postEvent(ctx, engineKey, {
      eventId: "m02-cust-2",
      type: "CUSTOM_EVENT",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { eventName: "user.referred", actionId: "ref-abc" },
    });
    assert.equal(cust2DupAction.status, 409);
    assert.equal(cust2DupAction.body?.error, "DUPLICATE_BUSINESS_EVENT");

    const progresses = await ctx.prisma.missionProgress.findMany({
      where: { merchantId: merchant.id, customerId: customer.id },
    });
    assert.equal(progresses.length, 2);
    for (const p of progresses) {
      assert.equal(p.progressValue.toString(), "1");
      assert.equal(p.status, "IN_PROGRESS");
      assert.equal(p.activeGrantLedgerId, null);
    }
  });

  it("M03: blocks grants before startsAt, after endsAt, and while PAUSED; enforces freeze after activation", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m03-tenant");
    const customer = await createCustomer(ctx, engineKey, "cust-m03");

    const now = Date.now();
    // Future mission
    const futureMission = await createAndActivateMission(ctx, ownerToken, {
      name: "Future Mission",
      type: "ORDER_COUNT",
      target: 1,
      rewardPoints: "50",
      budgetTotal: "100",
      startsAt: new Date(now + 600_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    // Active mission that will be paused
    const pausedMission = await createAndActivateMission(ctx, ownerToken, {
      name: "Paused Mission",
      type: "ORDER_COUNT",
      target: 1,
      rewardPoints: "50",
      budgetTotal: "100",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    // Freeze check: cannot edit target after activation
    const frozenPatch = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/missions/${pausedMission.id}`,
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { target: 5 },
      },
    );
    assert.equal(frozenPatch.status, 409);
    assert.equal(frozenPatch.body?.error, "MISSION_FROZEN_AFTER_ACTIVATION");

    const pauseRes = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/missions/${pausedMission.id}/pause`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}` },
      },
    );
    assert.equal(pauseRes.status, 200);

    // Already-expired mission
    const expiredMission = await createAndActivateMission(ctx, ownerToken, {
      name: "Expired Mission",
      type: "ORDER_COUNT",
      target: 1,
      rewardPoints: "50",
      budgetTotal: "100",
      startsAt: new Date(now - 3_600_000).toISOString(),
      endsAt: new Date(now - 60_000).toISOString(),
    });

    const ordRes = await postEvent(ctx, engineKey, {
      eventId: "m03-ord-1",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M03-1", amount: "10000", currency: "VND" },
    });
    assert.equal(ordRes.status, 200);

    const progresses = await ctx.prisma.missionProgress.findMany({
      where: {
        merchantId: merchant.id,
        missionId: { in: [futureMission.id, pausedMission.id, expiredMission.id] },
      },
    });
    assert.equal(progresses.length, 0);
  });

  it("M04: handles exact target threshold and multiple overlapping missions atomically", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m04-tenant");
    const customer = await createCustomer(ctx, engineKey, "cust-m04");

    const now = Date.now();
    const startsAt = new Date(now - 60_000).toISOString();
    const endsAt = new Date(now + 3_600_000).toISOString();

    const m1 = await createAndActivateMission(ctx, ownerToken, {
      name: "Exact 1 order",
      type: "ORDER_COUNT",
      target: 1,
      rewardPoints: "40",
      budgetTotal: "100",
      startsAt,
      endsAt,
    });
    const m2 = await createAndActivateMission(ctx, ownerToken, {
      name: "Exact 50k spend",
      type: "SPEND_TOTAL",
      target: "50000",
      rewardPoints: "60",
      budgetTotal: "100",
      startsAt,
      endsAt,
    });

    const res = await postEvent<{
      result: { missionEffects?: Array<{ missionId: number; grantedPoints: string; statusAfter: string }> };
    }>(ctx, engineKey, {
      eventId: "m04-ord-1",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M04-1", amount: "50000", currency: "VND" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body!.result.missionEffects?.length, 2);

    // 5 base + 40 + 60 = 105
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "105");
    assert.ok(m1.id && m2.id);
  });

  it("M05: parallel budget last-grant race awards strictly one winner, sets WAITING_BUDGET on loser, and retries after budget increase", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m05-tenant");
    const c1 = await createCustomer(ctx, engineKey, "cust-m05-1");
    const c2 = await createCustomer(ctx, engineKey, "cust-m05-2");

    const now = Date.now();
    const mission = await createAndActivateMission(ctx, ownerToken, {
      name: "Limited Budget Referral",
      type: "CUSTOM_EVENT_COUNT",
      customEventName: "promo.joined",
      target: 1,
      rewardPoints: "100",
      budgetTotal: "100",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    const [r1, r2] = await Promise.all([
      postEvent(ctx, engineKey, {
        eventId: "m05-evt-1",
        type: "CUSTOM_EVENT",
        externalCustomerId: c1.externalCustomerId,
        occurredAt: new Date().toISOString(),
        data: { eventName: "promo.joined", actionId: "act-c1" },
      }),
      postEvent(ctx, engineKey, {
        eventId: "m05-evt-2",
        type: "CUSTOM_EVENT",
        externalCustomerId: c2.externalCustomerId,
        occurredAt: new Date().toISOString(),
        data: { eventName: "promo.joined", actionId: "act-c2" },
      }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    const missionAfterRace = await ctx.prisma.mission.findUnique({ where: { id: mission.id } });
    assert.equal(missionAfterRace!.budgetUsed.toString(), "100");

    const progresses = await ctx.prisma.missionProgress.findMany({
      where: { merchantId: merchant.id, missionId: mission.id },
      orderBy: { customerId: "asc" },
    });
    assert.equal(progresses.length, 2);
    const completed = progresses.filter((p) => p.status === "COMPLETED");
    const waiting = progresses.filter((p) => p.status === "WAITING_BUDGET");
    assert.equal(completed.length, 1);
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0]!.activeGrantLedgerId, null);

    // Increase budgetTotal to 200
    const patchRes = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/missions/${mission.id}`,
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { budgetTotal: "200" },
      },
    );
    assert.equal(patchRes.status, 200);

    // Waiting customer triggers another qualifying event -> now grants!
    const waitingCustomerExternalId =
      waiting[0]!.customerId === c1.id ? c1.externalCustomerId : c2.externalCustomerId;
    const retryRes = await postEvent(ctx, engineKey, {
      eventId: "m05-evt-retry",
      type: "CUSTOM_EVENT",
      externalCustomerId: waitingCustomerExternalId,
      occurredAt: new Date().toISOString(),
      data: { eventName: "promo.joined", actionId: "act-retry" },
    });
    assert.equal(retryRes.status, 200);

    const finalProgress = await ctx.prisma.missionProgress.findUnique({
      where: {
        merchantId_missionId_customerId: {
          merchantId: merchant.id,
          missionId: mission.id,
          customerId: waiting[0]!.customerId,
        },
      },
    });
    assert.equal(finalProgress!.status, "COMPLETED");
    assert.ok(finalProgress!.activeGrantLedgerId !== null);
  });

  it("M06: zero-earn paid order (NO_OP) still processes ORDER_COUNT and SPEND_TOTAL missions", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m06-tenant", {
      amountPerPoint: "1000000000000000", // 1e15 VND per point -> small order earns 0 points
    });
    const customer = await createCustomer(ctx, engineKey, "cust-m06");

    const now = Date.now();
    await createAndActivateMission(ctx, ownerToken, {
      name: "Small Order Count",
      type: "ORDER_COUNT",
      target: 1,
      rewardPoints: "50",
      budgetTotal: "100",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    const ordRes = await postEvent<{
      status: string;
      result: { reason?: string; missionEffects?: Array<{ grantedPoints: string }> };
    }>(ctx, engineKey, {
      eventId: "m06-ord-1",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M06-1", amount: "1", currency: "VND" },
    });
    assert.equal(ordRes.status, 200);
    assert.equal(ordRes.body!.status, "NO_OP");
    assert.equal(ordRes.body!.result.reason, "ZERO_POINTS");
    assert.equal(ordRes.body!.result.missionEffects?.length, 1);
    assert.equal(ordRes.body!.result.missionEffects![0]!.grantedPoints, "50");

    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "50");
  });

  it("M14: rejects malicious custom fields, unknown customers, cross-tenant access, and raw reverse bypass of MISSION_ENGINE", async () => {
    const tenantA = await setupMissionsTenant(ctx, "m14-a");
    const tenantB = await setupMissionsTenant(ctx, "m14-b");
    const custA = await createCustomer(ctx, tenantA.engineKey, "cust-m14");

    const now = Date.now();
    const missionA = await createAndActivateMission(ctx, tenantA.ownerToken, {
      name: "Mission A",
      type: "CHECKIN",
      target: 1,
      rewardPoints: "75",
      budgetTotal: "100",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    // Malicious fields on CHECKIN / CUSTOM_EVENT
    const badCheckin = await postEvent(ctx, tenantA.engineKey, {
      eventId: "m14-bad-1",
      type: "CHECKIN",
      externalCustomerId: custA.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { points: "9999" },
    });
    assert.equal(badCheckin.status, 400);

    const badCustom = await postEvent(ctx, tenantA.engineKey, {
      eventId: "m14-bad-2",
      type: "CUSTOM_EVENT",
      externalCustomerId: custA.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { eventName: "ORDER_PAID", actionId: "a1" },
    });
    assert.equal(badCustom.status, 400);

    // Non-existent customer on CHECKIN -> 404 CUSTOMER_NOT_FOUND
    const missingCust = await postEvent(ctx, tenantA.engineKey, {
      eventId: "m14-missing-cust",
      type: "CHECKIN",
      externalCustomerId: "non-existent-cust",
      occurredAt: new Date().toISOString(),
      data: {},
    });
    assert.equal(missingCust.status, 404);
    assert.equal(missingCust.body?.error, "CUSTOMER_NOT_FOUND");

    // Complete mission A -> get grant ledger
    const okChk = await postEvent(ctx, tenantA.engineKey, {
      eventId: "m14-ok-1",
      type: "CHECKIN",
      externalCustomerId: custA.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: {},
    });
    assert.equal(okChk.status, 200);

    const progress = await ctx.prisma.missionProgress.findUnique({
      where: {
        merchantId_missionId_customerId: {
          merchantId: tenantA.merchant.id,
          missionId: missionA.id,
          customerId: custA.id,
        },
      },
    });
    assert.ok(progress?.activeGrantLedgerId);

    // Generic /points/reverse cannot reverse MISSION_ENGINE ledger
    const reverseRes = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${custA.id}/points/reverse`,
      {
        method: "POST",
        headers: {
          "x-api-key": tenantA.engineKey,
          "idempotency-key": "m14:bypass:reverse",
        },
        body: {
          originalLedgerId: progress!.activeGrantLedgerId,
          source: "POS",
          referenceId: "bypass",
          reason: "Attempt bypass",
        },
      },
    );
    assert.equal(reverseRes.status, 409);
    assert.equal(reverseRes.body?.error, "DOMAIN_OWNED_LEDGER");

    // Cross-tenant isolation: Tenant B cannot read Tenant A's mission or customer missions
    const crossMission = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/missions/${missionA.id}`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${tenantB.ownerToken}` },
      },
    );
    assert.equal(crossMission.status, 404);

    const crossCustMissions = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${custA.id}/missions`,
      {
        method: "GET",
        headers: { "x-api-key": tenantB.engineKey },
      },
    );
    assert.equal(crossCustMissions.status, 404);
  });
});
