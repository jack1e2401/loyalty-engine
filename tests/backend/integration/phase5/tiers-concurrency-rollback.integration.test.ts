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
  STANDARD_TIERS,
} from "./helpers.js";

describe("Phase 5 Tier Engine — Concurrency, Atomicity & Rollback (T16, T17, T18, T25)", () => {
  let ctx: TestContext;
  let engineEventsService: (typeof import("../../../../apps/backend/src/modules/engine/events/events.service.js"))["engineEventsService"];

  before(async () => {
    ctx = await startIntegrationTestContext();
    ({ engineEventsService } = await import("../../../../apps/backend/src/modules/engine/events/events.service.js"));
  });

  beforeEach(async () => {
    await ctx.resetDatabase();
  });

  after(async () => {
    await ctx.close();
  });

  it("T16 & T17: Concurrent purchases at threshold serialize per-member with exact multipliers and no lost score; duplicate events produce single effect", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "t16-conc");
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE"],
      tiers: STANDARD_TIERS,
    });

    // Pre-seed customer at 400 pts (BRONZE, x1) so first 2,000,000 VND order (+200 BASE) crosses 500 -> SILVER (x1.2).
    // Second 2,000,000 VND order MUST see SILVER (x1.2) -> 240 total points (200 BASE + 40 TIER_BONUS)!
    await postEvent(ctx, eventKey, {
      eventId: "evt-t16-seed",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-CONC",
      occurredAt: new Date(Date.now() - 60_000).toISOString(),
      data: { orderId: "ORD-T16-SEED", amount: "4000000", currency: "VND" },
    });

    const [r1, r2] = await Promise.all([
      postEvent(ctx, eventKey, {
        eventId: "evt-t16-a",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-CONC",
        occurredAt: new Date(Date.now() - 30_000).toISOString(),
        data: { orderId: "ORD-T16-A", amount: "2000000", currency: "VND" },
      }),
      postEvent(ctx, eventKey, {
        eventId: "evt-t16-b",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-CONC",
        occurredAt: new Date(Date.now() - 30_000).toISOString(),
        data: { orderId: "ORD-T16-B", amount: "2000000", currency: "VND" },
      }),
    ]);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    const earnedSet = [
      (r1.body!.result as { earnedPoints: string }).earnedPoints,
      (r2.body!.result as { earnedPoints: string }).earnedPoints,
    ].sort();
    // One order ran at BRONZE (x1 -> 200 pts), the second saw SILVER (x1.2 -> 240 pts)!
    assert.deepEqual(earnedSet, ["200", "240"]);

    const customer = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-CONC" } },
    });
    // Total wallet = 400 + 200 + 240 = 840; qualificationValue = 400 + 200 + 200 = 800
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "840");
    const mem = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({ where: { customerId: customer.id } });
    assert.equal(FixedDecimal.parse(mem.qualificationValue.toString()).toString(), "800");

    // T17: 5 concurrent identical eventId requests -> strictly 1 history row and no extra qualification
    const dupeOccurredAt = new Date(Date.now() - 10_000).toISOString();
    const dupes = await Promise.all(
      Array.from({ length: 5 }, () =>
        postEvent(ctx, eventKey, {
          eventId: "evt-t17-dupe",
          type: "ORDER_PAID",
          externalCustomerId: "CUS-CONC",
          occurredAt: dupeOccurredAt,
          data: { orderId: "ORD-T17-DUPE", amount: "2000000", currency: "VND" },
        }),
      ),
    );
    for (const d of dupes) {
      assert.equal(d.status, 200);
    }
    const memAfter = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({
      where: { customerId: customer.id },
      include: { tier: true },
    });
    assert.equal(memAfter.tier?.code, "GOLD"); // 800 + 200 = 1000
    assert.equal(FixedDecimal.parse(memAfter.qualificationValue.toString()).toString(), "1000");
    assert.equal(
      await ctx.prisma.loyaltyTierHistory.count({ where: { membershipId: mem.id } }),
      2, // BRONZE->SILVER, SILVER->GOLD
    );
  });

  it("T18: Fault injected after point & tier mutation before journal rolls back all writes including tier history, and retry succeeds", async () => {
    const { merchant, ownerToken } = await setupEventTenant(ctx, "t18-rollback");
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE"],
      tiers: STANDARD_TIERS,
    });

    let shouldFail = true;
    await assert.rejects(
      () =>
        engineEventsService.processEvent(
          merchant.id,
          1,
          {
            eventId: "evt-t18-1",
            type: "ORDER_PAID",
            externalCustomerId: "CUS-T18",
            occurredAt: new Date(Date.now() - 10_000),
            data: { orderId: "ORD-T18-1", amount: FixedDecimal.parse("6000000"), currency: "VND" },
          },
          {
            afterPointMutationBeforeJournal: () => {
              if (shouldFail) {
                shouldFail = false;
                throw new Error("INJECTED_FAULT");
              }
            },
          },
        ),
      /INJECTED_FAULT/,
    );

    // Verify complete rollback: 0 customers, 0 memberships, 0 wallets, 0 ledgers, 0 tier histories, 0 events
    assert.equal(await ctx.prisma.customer.count({ where: { merchantId: merchant.id } }), 0);
    assert.equal(await ctx.prisma.loyaltyMembership.count(), 0);
    assert.equal(await ctx.prisma.pointWallet.count({ where: { merchantId: merchant.id } }), 0);
    assert.equal(await ctx.prisma.loyaltyTierHistory.count(), 0);
    assert.equal(await ctx.prisma.loyaltyEvent.count({ where: { merchantId: merchant.id } }), 0);

    // Retry succeeds cleanly
    const retryRes = await engineEventsService.processEvent(merchant.id, 1, {
      eventId: "evt-t18-1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-T18",
      occurredAt: new Date(Date.now() - 10_000),
      data: { orderId: "ORD-T18-1", amount: FixedDecimal.parse("6000000"), currency: "VND" },
    });
    assert.equal(retryRes.status, "PROCESSED");
    assert.equal(await ctx.prisma.loyaltyTierHistory.count(), 1);
  });

  it("T25: Policy apply racing concurrent ORDER_PAID and identify serializes cleanly without stale tier/version", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "t25-race");
    const custWriteKey = await createApiKey(ctx, ownerToken, "Cust Write", [API_KEY_SCOPE.CUSTOMERS_WRITE]);

    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE"],
      tiers: STANDARD_TIERS,
    });

    // Save pending v2 (SILVER threshold 300)
    const putPending = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: {
        earn: { base: { amountPerPoint: "10000" }, cap: null, rules: [] },
        expiration: { mode: "NEVER", expiryDays: null },
        qualification: { mode: "POINTS", sources: ["BASE"] },
        tiers: [
          { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1", color: null, icon: null },
          { code: "SILVER", name: "Silver", threshold: "300", multiplier: "1.2", color: null, icon: null },
          { code: "GOLD", name: "Gold", threshold: "1000", multiplier: "1.5", color: null, icon: null },
          { code: "PLATINUM", name: "Platinum", threshold: "2000", multiplier: "2", color: null, icon: null },
        ],
        season: { enabled: false, durationMonths: null, resetMapping: null },
      },
    });
    assert.equal(putPending.status, 200);

    // Race applyPending against ORDER_PAID and identify
    const [applyRes, paidRes, idRes] = await Promise.all([
      apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}` },
      }),
      postEvent(ctx, eventKey, {
        eventId: "evt-t25-paid",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-T25-A",
        occurredAt: new Date(Date.now() - 10_000).toISOString(),
        data: { orderId: "ORD-T25-A", amount: "4000000", currency: "VND" },
      }),
      apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
        method: "POST",
        headers: { "x-api-key": custWriteKey },
        body: { externalCustomerId: "CUS-T25-B" },
      }),
    ]);

    assert.equal(applyRes.status, 200, `applyRes: ${JSON.stringify(applyRes.body)}`);
    assert.equal(paidRes.status, 200, `paidRes: ${JSON.stringify(paidRes.body)}`);
    assert.ok(idRes.status === 200 || idRes.status === 201, `idRes: ${JSON.stringify(idRes.body)}`);

    // After all settle, both memberships MUST belong to active v2!
    const program = await ctx.prisma.loyaltyProgram.findUniqueOrThrow({
      where: { merchantId: merchant.id },
      include: { activeVersion: { include: { tiers: true } } },
    });
    const v2TierIds = new Set(program.activeVersion!.tiers.map((t) => t.id));
    const memberships = await ctx.prisma.loyaltyMembership.findMany({ where: { programId: program.id } });
    assert.equal(memberships.length, 2);
    for (const m of memberships) {
      assert.ok(m.tierId !== null && v2TierIds.has(m.tierId), "Membership must point to active v2 tierId");
    }
  });
});
