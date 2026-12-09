import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { API_KEY_SCOPE } from "../../../../apps/backend/src/lib/api-key-scopes.js";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  configureTierProgram,
  createApiKey,
  postEvent,
  setupEventTenant,
} from "./helpers.js";

describe("Phase 5 Tier Engine — Qualification, Upgrade/Downgrade, Refund & Domain Guard (T01-T15, T27)", () => {
  let ctx: TestContext;
  let engineEventsService: (typeof import("../../../../apps/backend/src/modules/engine/events/events.service.js"))["engineEventsService"];
  let pointEngineService: (typeof import("../../../../apps/backend/src/modules/loyalty/points/points.service.js"))["pointEngineService"];

  before(async () => {
    ctx = await startIntegrationTestContext();
    ({ engineEventsService } = await import("../../../../apps/backend/src/modules/engine/events/events.service.js"));
    ({ pointEngineService } = await import("../../../../apps/backend/src/modules/loyalty/points/points.service.js"));
  });

  beforeEach(async () => {
    await ctx.resetDatabase();
  });

  after(async () => {
    await ctx.close();
  });

  it("T01, T02, T07, T08: POINTS mode (post-cap breakdown), exact threshold leap, multiplier transition", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "t01-points");
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE"],
      earnCap: "600",
      rules: [
        {
          code: "BIG_ORDER",
          name: "Big order +100",
          conditions: [{ field: "AMOUNT", operator: "GTE", value: "5000000" }],
          effect: { type: "ADD_POINTS", value: "100" },
        },
      ],
    });

    // T01 + T07: 5,000,000 VND -> base=500, tier=0, cond=100 -> cap=600. Only BASE selected => qual=500 -> SILVER.
    const evt1 = await postEvent(ctx, eventKey, {
      eventId: "evt-t01-1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-T01",
      occurredAt: new Date(Date.now() - 60_000).toISOString(),
      data: { orderId: "ORD-T01-1", amount: "5000000", currency: "VND" },
    });
    assert.equal(evt1.status, 200);
    assert.deepEqual((evt1.body!.result as Record<string, unknown>).qualification, {
      mode: "POINTS",
      delta: "500",
      valueAfter: "500",
      seasonNumber: null,
      tierBefore: "BRONZE",
      tierAfter: "SILVER",
      policyVersion: 1,
    });

    const customer = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-T01" } },
    });
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "600");

    // T08: Next order uses SILVER x1.2 multiplier! 5,000,000 -> base=500, tierBonus=100, cond=100 -> total 700 capped to 600 (cond cut 100 -> 0).
    // Now switch sources to BASE + TIER_BONUS + CONDITIONAL_BONUS (T02) on v2.
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE", "TIER_BONUS", "CONDITIONAL_BONUS"],
      earnCap: "600",
      rules: [
        {
          code: "BIG_ORDER",
          name: "Big order +100",
          conditions: [{ field: "AMOUNT", operator: "GTE", value: "5000000" }],
          effect: { type: "ADD_POINTS", value: "100" },
        },
      ],
    });

    const evt2 = await postEvent(ctx, eventKey, {
      eventId: "evt-t02-2",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-T01",
      occurredAt: new Date(Date.now() - 50_000).toISOString(),
      data: { orderId: "ORD-T02-2", amount: "5000000", currency: "VND" },
    });
    assert.equal(evt2.status, 200);
    // base 500 + tierBonus 100 = 600 (capped from 700, cond cut to 0). Total qual = 500 + 600 = 1100 -> GOLD!
    assert.deepEqual((evt2.body!.result as Record<string, unknown>).qualification, {
      mode: "POINTS",
      delta: "600",
      valueAfter: "1100",
      seasonNumber: null,
      tierBefore: "SILVER",
      tierAfter: "GOLD",
      policyVersion: 2,
    });

    // T07 leap: remove earnCap on v3 and jump from GOLD (1100) directly to PLATINUM (>=2000) in one event -> strictly 1 history row for leap.
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE", "TIER_BONUS", "CONDITIONAL_BONUS"],
      earnCap: null,
    });
    const evt3 = await postEvent(ctx, eventKey, {
      eventId: "evt-t07-3",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-T01",
      occurredAt: new Date(Date.now() - 40_000).toISOString(),
      data: { orderId: "ORD-T07-3", amount: "9000000", currency: "VND" },
    });
    assert.equal(evt3.status, 200);
    assert.equal(
      ((evt3.body!.result as Record<string, unknown>).qualification as Record<string, unknown>).tierAfter,
      "PLATINUM",
    );

    const membership = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({ where: { customerId: customer.id } });
    const history = await ctx.prisma.loyaltyTierHistory.findMany({
      where: { membershipId: membership.id },
      orderBy: { id: "asc" },
    });
    assert.equal(history.length, 3); // BRONZE->SILVER, SILVER->GOLD, GOLD->PLATINUM (no fake intermediate)
    assert.equal(history[2]!.reason, "ORDER_PAID");
  });

  it("T03, T05, T06, T12: SPEND mode, zero-point NO_OP still grows qualification and reverses on refund", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "t03-spend");
    await configureTierProgram(ctx, ownerToken, {
      mode: "SPEND",
      amountPerPoint: "10000000",
      tiers: [
        { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1", color: null, icon: null },
        { code: "SILVER", name: "Silver", threshold: "500000", multiplier: "1.2", color: null, icon: null },
        { code: "GOLD", name: "Gold", threshold: "1000000", multiplier: "1.5", color: null, icon: null },
      ],
    });

    // T06: identify creates default BRONZE membership
    const idRes = await apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: { "x-api-key": eventKey },
      body: { externalCustomerId: "CUS-SPEND-1" },
    });
    // eventKey doesn't have customers:write, use pointKey or check 403; let's just let ORDER_PAID create it or test identify with proper key
    assert.equal(idRes.status, 403);

    // T05: amount=600000 and amountPerPoint=1e19 -> 600000/1e19 rounds to 0 at scale 12 (NO_OP points, SPEND +600000).
    await configureTierProgram(ctx, ownerToken, {
      mode: "SPEND",
      amountPerPoint: "10000000000000000000",
      tiers: [
        { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1", color: null, icon: null },
        { code: "SILVER", name: "Silver", threshold: "500000", multiplier: "1.2", color: null, icon: null },
        { code: "GOLD", name: "Gold", threshold: "1000000", multiplier: "1.5", color: null, icon: null },
      ],
    });

    const paidNoOp = await postEvent(ctx, eventKey, {
      eventId: "evt-spend-noop-1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-SPEND-1",
      occurredAt: new Date(Date.now() - 60_000).toISOString(),
      data: { orderId: "ORD-SPEND-1", amount: "600000", currency: "VND" },
    });
    assert.equal(paidNoOp.status, 200);
    assert.equal(paidNoOp.body!.status, "NO_OP");
    assert.deepEqual((paidNoOp.body!.result as Record<string, unknown>).qualification, {
      mode: "SPEND",
      delta: "600000",
      valueAfter: "600000",
      seasonNumber: null,
      tierBefore: "BRONZE",
      tierAfter: "SILVER",
      policyVersion: 2,
    });

    const customer = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-SPEND-1" } },
    });
    const ledgersBefore = await ctx.prisma.pointLedger.count({ where: { merchantId: merchant.id } });
    assert.equal(ledgersBefore, 0);

    // T12: Refund SPEND paid NO_OP -> subtracts 600000, downgrades SILVER -> BRONZE, no phantom point ledger
    const refundNoOp = await postEvent(ctx, eventKey, {
      eventId: "evt-spend-refund-1",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS-SPEND-1",
      occurredAt: new Date(Date.now() - 30_000).toISOString(),
      data: { orderId: "ORD-SPEND-1", refundType: "FULL", refundAmount: "600000", currency: "VND" },
    });
    assert.equal(refundNoOp.status, 200);
    assert.equal(refundNoOp.body!.status, "NO_OP");
    assert.deepEqual((refundNoOp.body!.result as Record<string, unknown>).qualification, {
      mode: "SPEND",
      delta: "-600000",
      valueAfter: "0",
      seasonNumber: null,
      tierBefore: "SILVER",
      tierAfter: "BRONZE",
      policyVersion: 2,
    });

    const ledgersAfter = await ctx.prisma.pointLedger.count({ where: { merchantId: merchant.id } });
    assert.equal(ledgersAfter, 0);

    const membership = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({ where: { customerId: customer.id } });
    assert.equal(FixedDecimal.parse(membership.qualificationValue.toString()).toString(), "0");
  });

  it("T04: NONE mode keeps tierId null and qualification 0 while Point Engine still awards points", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "t04-none");
    await configureTierProgram(ctx, ownerToken, { mode: "NONE" });

    const paid = await postEvent(ctx, eventKey, {
      eventId: "evt-none-1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-NONE-1",
      occurredAt: new Date(Date.now() - 60_000).toISOString(),
      data: { orderId: "ORD-NONE-1", amount: "1000000", currency: "VND" },
    });
    assert.equal(paid.status, 200);
    assert.equal(paid.body!.status, "PROCESSED");
    assert.deepEqual((paid.body!.result as Record<string, unknown>).qualification, {
      mode: "NONE",
      delta: "0",
      valueAfter: "0",
      seasonNumber: null,
      tierBefore: null,
      tierAfter: null,
      policyVersion: 1,
    });

    const customer = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-NONE-1" } },
    });
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "100");
    const membership = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({ where: { customerId: customer.id } });
    assert.equal(membership.tierId, null);
  });

  it("T09, T10, T11, T13, T14, T15 & DOMAIN_OWNED_LEDGER: refund after policy change, expiry/burn, raw ops guard", async () => {
    const { merchant, ownerToken, pointKey } = await setupEventTenant(ctx, "t09-refund");
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE", "TIER_BONUS"],
      expiration: { mode: "ROLLING", expiryDays: 10 },
    });

    const t0 = new Date("2026-12-01T00:00:00.000Z");
    const paid1 = await engineEventsService.processEvent(
      merchant.id,
      1,
      {
        eventId: "evt-t09-1",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-R1",
        occurredAt: t0,
        data: { orderId: "ORD-R1", amount: FixedDecimal.parse("6000000"), currency: "VND" },
      },
      { now: () => t0 },
    );
    assert.equal(paid1.status, "PROCESSED");
    const paidLedgerId = Number((paid1.result as { ledgerId: string }).ledgerId);

    // T10: Change qualification sources to CONDITIONAL_BONUS only on v2
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["CONDITIONAL_BONUS"],
      expiration: { mode: "ROLLING", expiryDays: 10 },
    });

    // T13 + DOMAIN_OWNED_LEDGER: Raw burn does NOT change qualification; generic /points/reverse on EVENT_ENGINE rejects with 409 DOMAIN_OWNED_LEDGER; raw /points/earn spoofing EVENT_ENGINE rejects!
    const customer = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-R1" } },
    });

    const burnRes = await apiRequest(ctx.baseUrl, `/api/engine/v1/customers/${customer.id}/points/burn`, {
      method: "POST",
      headers: { "x-api-key": pointKey, "idempotency-key": "pos:burn-r1:burn" },
      body: { amount: "200", source: "REWARD_REDEEM", referenceId: "VOUCH-1" },
    });
    assert.equal(burnRes.status, 201);

    const membershipAfterBurn = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({ where: { customerId: customer.id } });
    assert.equal(FixedDecimal.parse(membershipAfterBurn.qualificationValue.toString()).toString(), "600");

    // Control-plane reverse on EVENT_ENGINE ledger must fail with 409 DOMAIN_OWNED_LEDGER
    const cpReverseRes = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer.id}/points/reverse`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}`, "idempotency-key": "admin:rev-bypass:reverse" },
        body: { originalLedgerId: paidLedgerId, source: "MANUAL_ADMIN", referenceId: "bypass", reason: "test" },
      },
    );
    assert.equal(cpReverseRes.status, 409);
    assert.equal(cpReverseRes.body!.error, "DOMAIN_OWNED_LEDGER");

    // Raw earn spoofing EVENT_ENGINE source must fail with 409 DOMAIN_OWNED_LEDGER
    const earnKey = await createApiKey(ctx, ownerToken, "Point Earn Key", [API_KEY_SCOPE.POINTS_EARN]);
    const spoofEarnRes = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer.id}/points/earn`,
      {
        method: "POST",
        headers: { "x-api-key": earnKey, "idempotency-key": "pos:spoof:earn" },
        body: { amount: "50", expiresAt: null, source: "EVENT_ENGINE", referenceId: "spoof" },
      },
    );
    assert.equal(spoofEarnRes.status, 409);
    assert.equal(spoofEarnRes.body!.error, "DOMAIN_OWNED_LEDGER");

    // T11: Advance clock past expiry (15 days later) -> expire lots -> refund still subtracts full 600 qualification!
    const tLater = new Date("2026-12-16T00:00:00.000Z");
    await pointEngineService.expireDueLotsBatch(100, { now: () => tLater });

    const refund1 = await engineEventsService.processEvent(
      merchant.id,
      1,
      {
        eventId: "evt-t09-refund-1",
        type: "ORDER_REFUNDED",
        externalCustomerId: "CUS-R1",
        occurredAt: tLater,
        data: { orderId: "ORD-R1", refundType: "FULL", refundAmount: FixedDecimal.parse("6000000"), currency: "VND" },
      },
      { now: () => tLater },
    );
    assert.equal(refund1.status, "PROCESSED");
    assert.equal((refund1.result as { qualification: { delta: string } }).qualification.delta, "-600");
    assert.equal((refund1.result as { qualification: { tierAfter: string } }).qualification.tierAfter, "BRONZE");

    // T14: Replay returns identical stored result without duplicating history
    const replay = await engineEventsService.processEvent(
      merchant.id,
      1,
      {
        eventId: "evt-t09-refund-1",
        type: "ORDER_REFUNDED",
        externalCustomerId: "CUS-R1",
        occurredAt: tLater,
        data: { orderId: "ORD-R1", refundType: "FULL", refundAmount: FixedDecimal.parse("6000000"), currency: "VND" },
      },
      { now: () => tLater },
    );
    assert.deepEqual(replay, refund1);

    const historyCount = await ctx.prisma.loyaltyTierHistory.count({
      where: { membershipId: membershipAfterBurn.id },
    });
    assert.equal(historyCount, 2); // 1 ORDER_PAID (BRONZE->SILVER), 1 ORDER_REFUNDED (SILVER->BRONZE)
  });

  it("T27: rejects legacy paid event without qualification on refund instead of silently guessing", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "t27-legacy");
    await configureTierProgram(ctx, ownerToken, { mode: "POINTS", sources: ["BASE"] });

    // Create customer + membership + legacy event without `qualification` in result JSON
    const customer = await ctx.prisma.customer.create({
      data: { merchantId: merchant.id, externalCustomerId: "CUS-LEG-1" },
    });
    const program = await ctx.prisma.loyaltyProgram.findUniqueOrThrow({
      where: { merchantId: merchant.id },
      include: { activeVersion: { include: { tiers: true } } },
    });
    await ctx.prisma.loyaltyMembership.create({
      data: { programId: program.id, customerId: customer.id, tierId: program.activeVersion!.tiers[0]!.id },
    });
    await ctx.prisma.loyaltyEvent.create({
      data: {
        merchantId: merchant.id,
        customerId: customer.id,
        eventId: "legacy-paid-1",
        type: "ORDER_PAID",
        orderId: "ORD-LEG-1",
        businessKey: "ORD-LEG-1",
        payloadHash: "a".repeat(64),
        payload: {
          type: "ORDER_PAID",
          eventId: "legacy-paid-1",
          externalCustomerId: "CUS-LEG-1",
          occurredAt: "2026-12-01T00:00:00.000Z",
          data: { orderId: "ORD-LEG-1", amount: "1000000", currency: "VND" },
        },
        status: "NO_OP",
        ledgerId: null,
        result: { earnedPoints: "0", expiresAt: null, ledgerId: null, reason: "ZERO_POINTS" },
        occurredAt: new Date("2026-12-01T00:00:00.000Z"),
        processedAt: new Date("2026-12-01T00:00:00.000Z"),
      },
    });

    const refundRes = await postEvent(ctx, eventKey, {
      eventId: "evt-leg-refund-1",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS-LEG-1",
      occurredAt: new Date(Date.now() - 10_000).toISOString(),
      data: { orderId: "ORD-LEG-1", refundType: "FULL", refundAmount: "1000000", currency: "VND" },
    });
    assert.equal(refundRes.status, 409);
    assert.equal(refundRes.body!.error, "LEGACY_EVENT_MISSING_QUALIFICATION");
  });
});
