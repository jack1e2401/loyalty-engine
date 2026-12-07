import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  configureLoyaltyProgram,
  postEvent,
  setupEventTenant,
} from "./helpers.js";

describe("Phase 4 Event Engine — Concurrency & Atomic Rollback (E02, E13, E14, E20)", () => {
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

  it("E02: Concurrent ORDER_PAID for brand new Customer creates strictly 1 Customer and 1 EARN per order", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "e02");
    await configureLoyaltyProgram(ctx, ownerToken, { amountPerPoint: "10000" });

    const orderCount = 10;
    const responses = await Promise.all(
      Array.from({ length: orderCount }, (_, idx) =>
        postEvent(ctx, eventKey.plainKey, {
          eventId: `evt_conc_new_${idx}`,
          type: "ORDER_PAID",
          externalCustomerId: "CUS_BRAND_NEW",
          occurredAt: "2026-12-07T07:00:00Z",
          data: {
            orderId: `ORD_CONC_NEW_${idx}`,
            amount: "100000",
            currency: "VND",
          },
        }),
      ),
    );

    for (const res of responses) {
      assert.equal(res.status, 200, `Unexpected status ${res.status}: ${JSON.stringify(res.body)}`);
    }

    const customers = await ctx.prisma.customer.findMany({
      where: { merchantId: merchant.id, externalCustomerId: "CUS_BRAND_NEW" },
    });
    assert.equal(customers.length, 1);

    const events = await ctx.prisma.loyaltyEvent.findMany({ where: { merchantId: merchant.id } });
    assert.equal(events.length, orderCount);

    const ledgers = await ctx.prisma.pointLedger.findMany({ where: { merchantId: merchant.id } });
    assert.equal(ledgers.length, orderCount);

    await assertCustomerWalletInvariants(ctx, merchant.id, customers[0]!.id, "100");
  });

  it("E13: Concurrent same-eventId, concurrent different-eventId same order, and concurrent duplicate refund", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "e13");
    await configureLoyaltyProgram(ctx, ownerToken, { amountPerPoint: "10000" });

    // 1. 10 concurrent identical ORDER_PAID requests with same eventId
    const sameIdResponses = await Promise.all(
      Array.from({ length: 10 }, () =>
        postEvent<{ status: string; result: { ledgerId: string } }>(ctx, eventKey.plainKey, {
          eventId: "evt_race_same_id",
          type: "ORDER_PAID",
          externalCustomerId: "CUS_RACE",
          occurredAt: "2026-12-07T07:00:00Z",
          data: { orderId: "ORD_RACE_1", amount: "100000", currency: "VND" },
        }),
      ),
    );
    for (const res of sameIdResponses) {
      assert.equal(res.status, 200);
      assert.equal(res.body?.status, "PROCESSED");
    }
    const ledgerIds = new Set(sameIdResponses.map((r) => r.body!.result.ledgerId));
    assert.equal(ledgerIds.size, 1);

    // 2. 6 concurrent ORDER_PAID requests with different eventIds for the same orderId
    const diffIdResponses = await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        postEvent(ctx, eventKey.plainKey, {
          eventId: `evt_race_diff_${idx}`,
          type: "ORDER_PAID",
          externalCustomerId: "CUS_RACE",
          occurredAt: "2026-12-07T07:00:00Z",
          data: { orderId: "ORD_RACE_2", amount: "50000", currency: "VND" },
        }),
      ),
    );
    const successes = diffIdResponses.filter((r) => r.status === 200);
    const conflicts = diffIdResponses.filter((r) => r.status === 409);
    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 5);

    // 3. 6 concurrent ORDER_REFUNDED requests with different eventIds for ORD_RACE_1
    const refundResponses = await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        postEvent(ctx, eventKey.plainKey, {
          eventId: `evt_race_ref_${idx}`,
          type: "ORDER_REFUNDED",
          externalCustomerId: "CUS_RACE",
          occurredAt: "2026-12-07T08:00:00Z",
          data: {
            orderId: "ORD_RACE_1",
            refundType: "FULL",
            refundAmount: "100000",
            currency: "VND",
          },
        }),
      ),
    );
    assert.equal(refundResponses.filter((r) => r.status === 200).length, 1);
    assert.equal(refundResponses.filter((r) => r.status === 409).length, 5);

    const customer = await ctx.prisma.customer.findUniqueOrThrow({
      where: {
        merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS_RACE" },
      },
    });
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "5");
  });

  it("E14: Error injected after point mutation before journal insert rolls back Customer, Wallet, Ledger, Lot & retries cleanly", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "e14");
    await configureLoyaltyProgram(ctx, ownerToken, { amountPerPoint: "10000" });

    const [{ engineEventsService }, { validateEventInput }] = await Promise.all([
      import("../../../../apps/backend/src/modules/engine/events/events.service.js"),
      import("../../../../apps/backend/src/modules/engine/events/events.validation.js"),
    ]);

    const input = validateEventInput({
      eventId: "evt_e14_rollback",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_E14",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_E14", amount: "125000", currency: "VND" },
    });

    await assert.rejects(
      () =>
        engineEventsService.processEvent(merchant.id, eventKey.id, input, {
          afterPointMutationBeforeJournal: () => {
            throw new Error("INJECTED_FAILURE_BEFORE_JOURNAL");
          },
        }),
      /INJECTED_FAILURE_BEFORE_JOURNAL/,
    );

    // Everything must be rolled back: no Customer, no PointWallet, no PointLedger, no PointLot, no LoyaltyEvent
    assert.equal(await ctx.prisma.customer.count({ where: { merchantId: merchant.id } }), 0);
    assert.equal(await ctx.prisma.pointWallet.count({ where: { merchantId: merchant.id } }), 0);
    assert.equal(await ctx.prisma.pointLedger.count({ where: { merchantId: merchant.id } }), 0);
    assert.equal(await ctx.prisma.pointLot.count(), 0);
    assert.equal(await ctx.prisma.loyaltyEvent.count({ where: { merchantId: merchant.id } }), 0);

    // Retry with same eventId succeeds cleanly once
    const retryRes = await postEvent<{
      status: string;
      result: { earnedPoints: string; ledgerId: string };
    }>(ctx, eventKey.plainKey, {
      eventId: "evt_e14_rollback",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_E14",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_E14", amount: "125000", currency: "VND" },
    });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.body?.status, "PROCESSED");
    assert.equal(retryRes.body?.result.earnedPoints, "12.5");

    const customer = await ctx.prisma.customer.findUniqueOrThrow({
      where: {
        merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS_E14" },
      },
    });
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "12.5");
  });
});
