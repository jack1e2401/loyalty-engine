import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  createAndActivateMission,
  createCustomer,
  postEvent,
  setupMissionsTenant,
} from "./helpers.js";

describe("Phase 7 Mission Engine — Refunds, Re-Completion, Tier Isolation & Rollback (M07-M13)", () => {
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

  it("M07, M08, M10: full refund below target reverses grant & budget; refund above target keeps grant; re-completion grants with new key", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m07-tenant");
    const customer = await createCustomer(ctx, engineKey, "cust-m07");

    const now = Date.now();
    const mission = await createAndActivateMission(ctx, ownerToken, {
      name: "2 Orders Mission",
      type: "ORDER_COUNT",
      target: 2,
      rewardPoints: "100",
      budgetTotal: "100",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    // Order 1, 2, 3 -> progress = 3 (>= target 2), grant issued on Order 2
    for (const i of [1, 2, 3]) {
      const res = await postEvent(ctx, engineKey, {
        eventId: `m07-ord-${i}`,
        type: "ORDER_PAID",
        externalCustomerId: customer.externalCustomerId,
        occurredAt: new Date().toISOString(),
        data: { orderId: `ORD-M07-${i}`, amount: "10000", currency: "VND" },
      });
      assert.equal(res.status, 200);
    }

    const progAfter3 = await ctx.prisma.missionProgress.findUnique({
      where: {
        merchantId_missionId_customerId: {
          merchantId: merchant.id,
          missionId: mission.id,
          customerId: customer.id,
        },
      },
    });
    const firstGrantLedgerId = progAfter3!.activeGrantLedgerId;
    assert.ok(firstGrantLedgerId !== null);
    assert.equal(progAfter3!.progressValue.toString(), "3");

    // M08: Refund Order 3 -> progress 3 -> 2 (>= target 2), grant stays!
    const ref3 = await postEvent(ctx, engineKey, {
      eventId: "m07-ref-3",
      type: "ORDER_REFUNDED",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M07-3", refundType: "FULL", refundAmount: "10000", currency: "VND" },
    });
    assert.equal(ref3.status, 200);

    const progAfterRef3 = await ctx.prisma.missionProgress.findUnique({
      where: { id: progAfter3!.id },
    });
    assert.equal(progAfterRef3!.progressValue.toString(), "2");
    assert.equal(progAfterRef3!.status, "COMPLETED");
    assert.equal(progAfterRef3!.activeGrantLedgerId, firstGrantLedgerId);

    // M07: Refund Order 2 -> progress 2 -> 1 (< target 2), grant reversed once, budget released
    const ref2 = await postEvent(ctx, engineKey, {
      eventId: "m07-ref-2",
      type: "ORDER_REFUNDED",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M07-2", refundType: "FULL", refundAmount: "10000", currency: "VND" },
    });
    assert.equal(ref2.status, 200);

    const progAfterRef2 = await ctx.prisma.missionProgress.findUnique({
      where: { id: progAfter3!.id },
    });
    assert.equal(progAfterRef2!.progressValue.toString(), "1");
    assert.equal(progAfterRef2!.status, "IN_PROGRESS");
    assert.equal(progAfterRef2!.activeGrantLedgerId, null);

    const missionAfterRef2 = await ctx.prisma.mission.findUnique({ where: { id: mission.id } });
    assert.equal(missionAfterRef2!.budgetUsed.toString(), "0");

    // Wallet has only Order 1's base 1 point
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "1");

    // M10: Re-completion via Order 4 -> grants again with new ledgerId, budgetUsed=100
    const ord4 = await postEvent(ctx, engineKey, {
      eventId: "m07-ord-4",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M07-4", amount: "10000", currency: "VND" },
    });
    assert.equal(ord4.status, 200);

    const progAfter4 = await ctx.prisma.missionProgress.findUnique({
      where: { id: progAfter3!.id },
    });
    assert.equal(progAfter4!.status, "COMPLETED");
    assert.ok(progAfter4!.activeGrantLedgerId !== null);
    assert.notEqual(progAfter4!.activeGrantLedgerId, firstGrantLedgerId);

    const missionAfter4 = await ctx.prisma.mission.findUnique({ where: { id: mission.id } });
    assert.equal(missionAfter4!.budgetUsed.toString(), "100");

    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "102"); // 1 + 1 + 100
  });

  it("M09: refund after mission reward points were expired or spent respects Phase 3 debt/expiry semantics", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m09-tenant", {
      amountPerPoint: "1000000", // 0 base earn so wallet only has mission points
      expirationMode: "ROLLING",
      expiryDays: 1,
    });
    const customer = await createCustomer(ctx, engineKey, "cust-m09");

    const now = Date.now();
    const mission = await createAndActivateMission(ctx, ownerToken, {
      name: "1 Order Reward",
      type: "ORDER_COUNT",
      target: 1,
      rewardPoints: "100",
      budgetTotal: "200",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    await postEvent(ctx, engineKey, {
      eventId: "m09-ord-1",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M09-1", amount: "10000", currency: "VND" },
    });

    // Simulate customer spending 60 points before refund via Point Engine burn
    const { createApiKey } = await import("./helpers.js");
    const burnKey = await createApiKey(ctx, ownerToken, "burn-key", ["points:burn"]);
    const burnRes = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer.id}/points/burn`,
      {
        method: "POST",
        headers: {
          "x-api-key": burnKey,
          "idempotency-key": "m09:burn:60",
        },
        body: { amount: "60", source: "CHECKOUT", referenceId: "chk-1" },
      },
    );
    assert.ok(burnRes.status === 200 || burnRes.status === 201, `Burn failed: ${burnRes.status} ${JSON.stringify(burnRes.body)}`);

    // Refund order -> reverses 100 points when only 40 remain -> wallet balance becomes -60 (debt)
    const refRes = await postEvent(ctx, engineKey, {
      eventId: "m09-ref-1",
      type: "ORDER_REFUNDED",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M09-1", refundType: "FULL", refundAmount: "10000", currency: "VND" },
    });
    assert.equal(refRes.status, 200);

    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "-60");

    const missionRow = await ctx.prisma.mission.findUnique({ where: { id: mission.id } });
    assert.equal(missionRow!.budgetUsed.toString(), "0");
  });

  it("M11: legacy ORDER_PAID without missionEffects skips mission reversal cleanly on refund", async () => {
    const { merchant, engineKey } = await setupMissionsTenant(ctx, "m11-tenant");
    const customer = await createCustomer(ctx, engineKey, "cust-m11");

    // Order paid with no active missions -> no missionEffects in result
    const ordRes = await postEvent<{ result: { missionEffects?: unknown } }>(ctx, engineKey, {
      eventId: "m11-ord-1",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M11-1", amount: "20000", currency: "VND" },
    });
    assert.equal(ordRes.status, 200);
    assert.equal(ordRes.body!.result.missionEffects, undefined);

    // Refund succeeds cleanly without fabricating mission effects
    const refRes = await postEvent<{ result: { missionEffects?: unknown } }>(ctx, engineKey, {
      eventId: "m11-ref-1",
      type: "ORDER_REFUNDED",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M11-1", refundType: "FULL", refundAmount: "20000", currency: "VND" },
    });
    assert.equal(refRes.status, 200);
    assert.equal(refRes.body!.result.missionEffects, undefined);

    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "0");
  });

  it("M12: mission reward points (MISSION_ENGINE) are NEVER counted toward Tier qualification", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m12-tenant", {
      amountPerPoint: "10000",
      qualificationMode: "POINTS",
      qualificationSources: ["BASE", "TIER_BONUS", "CONDITIONAL_BONUS"],
    });
    const customer = await createCustomer(ctx, engineKey, "cust-m12");

    const now = Date.now();
    await createAndActivateMission(ctx, ownerToken, {
      name: "Big Mission Bonus",
      type: "CHECKIN",
      target: 1,
      rewardPoints: "1000", // Well above GOLD threshold (500)
      budgetTotal: "1000",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    // Identify membership first via an order of 10,000 VND (earns 1 base point)
    await postEvent(ctx, engineKey, {
      eventId: "m12-ord-1",
      type: "ORDER_PAID",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: { orderId: "ORD-M12-1", amount: "10000", currency: "VND" },
    });

    // Checkin grants 1000 mission points
    await postEvent(ctx, engineKey, {
      eventId: "m12-chk-1",
      type: "CHECKIN",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: {},
    });

    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "1001");

    // Qualification value remains 1 (not 1001) and tier remains MEMBER (not GOLD)
    const membership = await ctx.prisma.loyaltyMembership.findUnique({
      where: { customerId: customer.id },
      include: { tier: true },
    });
    assert.equal(membership!.qualificationValue.toString(), "1");
    assert.equal(membership!.tier?.code, "MEMBER");
  });

  it("M13: rollback atomicity on error after point mutation leaves zero partial mission/ledger/event state", async () => {
    const { merchant, ownerToken, engineKey } = await setupMissionsTenant(ctx, "m13-tenant");
    const customer = await createCustomer(ctx, engineKey, "cust-m13");

    const now = Date.now();
    const mission = await createAndActivateMission(ctx, ownerToken, {
      name: "Atomic Checkin",
      type: "CHECKIN",
      target: 1,
      rewardPoints: "100",
      budgetTotal: "100",
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    });

    const [{ engineEventsService }, { validateEventInput }] = await Promise.all([
      import("../../../../apps/backend/src/modules/engine/events/events.service.js"),
      import("../../../../apps/backend/src/modules/engine/events/events.validation.js"),
    ]);
    const apiKeyRow = await ctx.prisma.merchantApiKey.findFirst({
      where: { merchantId: merchant.id },
    });
    const parsedInput = validateEventInput({
      eventId: "m13-chk-fail",
      type: "CHECKIN",
      externalCustomerId: customer.externalCustomerId,
      occurredAt: new Date().toISOString(),
      data: {},
    });

    await assert.rejects(
      () =>
        engineEventsService.processEvent(merchant.id, apiKeyRow!.id, parsedInput, {
          afterPointMutationBeforeJournal: () => {
            throw new Error("SIMULATED_CRASH_BEFORE_JOURNAL");
          },
        }),
      /SIMULATED_CRASH_BEFORE_JOURNAL/,
    );

    // Everything rolled back: budgetUsed=0, no MissionProgress, no PointLedger, no LoyaltyEvent
    const missionRow = await ctx.prisma.mission.findUnique({ where: { id: mission.id } });
    assert.equal(missionRow!.budgetUsed.toString(), "0");

    const progressCount = await ctx.prisma.missionProgress.count({
      where: { merchantId: merchant.id, missionId: mission.id },
    });
    assert.equal(progressCount, 0);

    const ledgerCount = await ctx.prisma.pointLedger.count({
      where: { merchantId: merchant.id },
    });
    assert.equal(ledgerCount, 0);

    const eventCount = await ctx.prisma.loyaltyEvent.count({
      where: { merchantId: merchant.id, eventId: "m13-chk-fail" },
    });
    assert.equal(eventCount, 0);
  });

  it("Audit-1: concurrent PATCH (frozen field) vs activateMission serializes via FOR UPDATE without post-activation mutation", async () => {
    const { merchant, ownerToken } = await setupMissionsTenant(ctx, "audit1-tenant");
    const now = Date.now();
    const createRes = await apiRequest<{ id: number; target: string; status: string }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/missions",
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}` },
        body: {
          name: "Race Mission",
          type: "ORDER_COUNT",
          target: 2,
          rewardPoints: "100",
          budgetTotal: "500",
          startsAt: new Date(now - 60_000).toISOString(),
          endsAt: new Date(now + 3_600_000).toISOString(),
        },
      },
    );
    assert.equal(createRes.status, 201);
    const missionId = createRes.body!.id;

    const [patchRes, activateRes] = await Promise.all([
      apiRequest(ctx.baseUrl, `/api/merchant/loyalty/missions/${missionId}`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { target: 5 },
      }),
      apiRequest(ctx.baseUrl, `/api/merchant/loyalty/missions/${missionId}/activate`, {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}` },
      }),
    ]);

    assert.equal(activateRes.status, 200);
    const finalRow = await ctx.prisma.mission.findUnique({
      where: { merchantId_id: { merchantId: merchant.id, id: missionId } },
    });
    assert.equal(finalRow!.status, "ACTIVE");
    if (patchRes.status === 200) {
      // PATCH committed before activateMission acquired lock
      assert.equal(finalRow!.target.toString(), "5");
    } else {
      // activateMission committed first; PATCH saw ACTIVE and rejected frozen field
      assert.equal(patchRes.status, 409);
      assert.equal(patchRes.body?.error, "MISSION_FROZEN_AFTER_ACTIVATION");
      assert.equal(finalRow!.target.toString(), "2");
    }
  });
});
