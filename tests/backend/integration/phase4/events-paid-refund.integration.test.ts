import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { API_KEY_SCOPE } from "../../../../apps/backend/src/lib/api-key-scopes.js";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  configureLoyaltyProgram,
  createApiKey,
  postEvent,
  setupEventTenant,
} from "./helpers.js";

describe("Phase 4 Event Engine — Paid, Refund, Replay, Validation & Security (E01, E03-E12, E15-E20)", () => {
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

  it("E01, E04, E05, E06, E07, E08, E10, E15: Paid -> canonical replay -> conflict -> business dup -> policy change -> full refund", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "e01");
    await configureLoyaltyProgram(ctx, ownerToken, {
      amountPerPoint: "10000",
      earnCap: null,
      expiration: { mode: "NEVER", expiryDays: null },
    });

    // E01: Pre-existing customer receives 12.5 points for 125000 VND
    await apiRequest(ctx.baseUrl, "/api/engine/v1/customers/identify", {
      method: "POST",
      headers: {
        "x-api-key": (
          await createApiKey(ctx, ownerToken, "CustKey", [API_KEY_SCOPE.CUSTOMERS_WRITE])
        ).plainKey,
      },
      body: { externalCustomerId: "CUS_001", email: "cus1@test.local" },
    });

    const paidRes = await postEvent<{
      eventId: string;
      type: string;
      status: string;
      result: { earnedPoints: string; expiresAt: string | null; ledgerId: string };
    }>(ctx, eventKey.plainKey, {
      eventId: "pos01:evt_paid_123",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_001",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "pos01:ORD_123", amount: "125000", currency: "VND" },
    });

    assert.equal(paidRes.status, 200);
    assert.equal(paidRes.body?.status, "PROCESSED");
    assert.equal(paidRes.body?.result.earnedPoints, "12.5");
    assert.equal(paidRes.body?.result.expiresAt, null);
    const originalLedgerId = paidRes.body!.result.ledgerId;
    assert.ok(Number(originalLedgerId) > 0);

    // Verify customer email was not overwritten by auto-identify
    const customerRow = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS_001" } },
    });
    assert.equal(customerRow.email, "cus1@test.local");

    // Verify ledger business key and source
    const ledgerRow = await ctx.prisma.pointLedger.findUniqueOrThrow({
      where: { id: Number(originalLedgerId) },
    });
    assert.equal(ledgerRow.idempotencyKey, "event:v1:earn:pos01:ORD_123");
    assert.equal(ledgerRow.source, "EVENT_ENGINE");
    assert.equal(ledgerRow.referenceId, "pos01:ORD_123");

    // E04 / E15: Retry same eventId + canonically equivalent payload (125000.00 +07:00)
    const replayRes = await postEvent(ctx, eventKey.plainKey, {
      eventId: "pos01:evt_paid_123",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_001",
      occurredAt: "2026-12-07T14:00:00+07:00",
      data: { orderId: "pos01:ORD_123", amount: "125000.00", currency: "vnd" },
    });
    assert.equal(replayRes.status, 200);
    assert.deepEqual(replayRes.body, paidRes.body);
    assert.equal(await ctx.prisma.loyaltyEvent.count({ where: { merchantId: merchant.id } }), 1);
    assert.equal(await ctx.prisma.pointLedger.count({ where: { merchantId: merchant.id } }), 1);

    // E05: Same eventId with modified amount/order/customer/type -> 409 EVENT_ID_CONFLICT
    const conflictRes = await postEvent<{ code: string; retryable: boolean }>(
      ctx,
      eventKey.plainKey,
      {
        eventId: "pos01:evt_paid_123",
        type: "ORDER_PAID",
        externalCustomerId: "CUS_001",
        occurredAt: "2026-12-07T07:00:00Z",
        data: { orderId: "pos01:ORD_123", amount: "130000", currency: "VND" },
      },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.body?.code, "EVENT_ID_CONFLICT");
    assert.equal(conflictRes.body?.retryable, false);
    assert.equal(await ctx.prisma.pointLedger.count({ where: { merchantId: merchant.id } }), 1);

    // E06: Different eventId, same ORDER_PAID orderId -> 409 DUPLICATE_BUSINESS_EVENT
    const dupBizRes = await postEvent<{ code: string; retryable: boolean }>(
      ctx,
      eventKey.plainKey,
      {
        eventId: "pos01:evt_paid_123_dup",
        type: "ORDER_PAID",
        externalCustomerId: "CUS_001",
        occurredAt: "2026-12-07T07:00:00Z",
        data: { orderId: "pos01:ORD_123", amount: "125000", currency: "VND" },
      },
    );
    assert.equal(dupBizRes.status, 409);
    assert.equal(dupBizRes.body?.code, "DUPLICATE_BUSINESS_EVENT");
    assert.equal(dupBizRes.body?.retryable, false);
    assert.equal(await ctx.prisma.loyaltyEvent.count({ where: { merchantId: merchant.id } }), 1);

    // E07: Change policy after commit; retry E01 still replays 12.5
    await configureLoyaltyProgram(ctx, ownerToken, {
      amountPerPoint: "1000",
      earnCap: null,
      expiration: { mode: "NEVER", expiryDays: null },
    });
    const replayAfterPolicyChange = await postEvent(ctx, eventKey.plainKey, {
      eventId: "pos01:evt_paid_123",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_001",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "pos01:ORD_123", amount: "125000", currency: "VND" },
    });
    assert.equal(replayAfterPolicyChange.status, 200);
    assert.deepEqual(replayAfterPolicyChange.body, paidRes.body);

    // E08: Full refund reverses original 12.5 points (ignores new policy)
    const refundRes = await postEvent<{
      eventId: string;
      type: string;
      status: string;
      result: { reversedPoints: string; ledgerId: string; originalLedgerId: string };
    }>(ctx, eventKey.plainKey, {
      eventId: "pos01:evt_refund_123",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_001",
      occurredAt: "2026-12-07T08:00:00Z",
      data: {
        orderId: "pos01:ORD_123",
        refundType: "FULL",
        refundAmount: "125000",
        currency: "VND",
      },
    });
    assert.equal(refundRes.status, 200);
    assert.equal(refundRes.body?.status, "PROCESSED");
    assert.equal(refundRes.body?.result.reversedPoints, "12.5");
    assert.equal(refundRes.body?.result.originalLedgerId, originalLedgerId);

    // E10: Refund replay & duplicate business event
    const refundReplay = await postEvent(ctx, eventKey.plainKey, {
      eventId: "pos01:evt_refund_123",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_001",
      occurredAt: "2026-12-07T08:00:00Z",
      data: {
        orderId: "pos01:ORD_123",
        refundType: "FULL",
        refundAmount: "125000",
        currency: "VND",
      },
    });
    assert.equal(refundReplay.status, 200);
    assert.deepEqual(refundReplay.body, refundRes.body);

    const refundDup = await postEvent<{ code: string }>(ctx, eventKey.plainKey, {
      eventId: "pos01:evt_refund_123_dup",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_001",
      occurredAt: "2026-12-07T08:00:00Z",
      data: {
        orderId: "pos01:ORD_123",
        refundType: "FULL",
        refundAmount: "125000",
        currency: "VND",
      },
    });
    assert.equal(refundDup.status, 409);
    assert.equal(refundDup.body?.code, "DUPLICATE_BUSINESS_EVENT");

    await assertCustomerWalletInvariants(ctx, merchant.id, customerRow.id, "0");
  });

  it("E03, E06, E07, E09: Zero-award NO_OP Paid, business duplicate on NO_OP, and NO_OP Refund", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "e03");

    // Before program is configured -> 409 PROGRAM_NOT_CONFIGURED, no Customer or NO_OP saved
    const noProgramRes = await postEvent<{ code: string; retryable: boolean }>(
      ctx,
      eventKey.plainKey,
      {
        eventId: "evt_no_prog",
        type: "ORDER_PAID",
        externalCustomerId: "CUS_NP",
        occurredAt: "2026-12-07T07:00:00Z",
        data: { orderId: "ORD_NP", amount: "10000", currency: "VND" },
      },
    );
    assert.equal(noProgramRes.status, 409);
    assert.equal(noProgramRes.body?.code, "PROGRAM_NOT_CONFIGURED");
    assert.equal(noProgramRes.body?.retryable, false);
    assert.equal(await ctx.prisma.customer.count({ where: { merchantId: merchant.id } }), 0);
    assert.equal(await ctx.prisma.loyaltyEvent.count({ where: { merchantId: merchant.id } }), 0);

    // Configure amountPerPoint = "100000000000000" (1e14) so amount "1" rounds to 0 at scale 12 -> NO_OP
    await configureLoyaltyProgram(ctx, ownerToken, { amountPerPoint: "100000000000000", earnCap: null });

    const paidNoOp = await postEvent<{
      status: string;
      result: { earnedPoints: string; ledgerId: null; reason: string };
    }>(ctx, eventKey.plainKey, {
      eventId: "evt_paid_noop_1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_NOOP",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_NOOP_1", amount: "1", currency: "VND" },
    });
    assert.equal(paidNoOp.status, 200);
    assert.equal(paidNoOp.body?.status, "NO_OP");
    assert.equal(paidNoOp.body?.result.earnedPoints, "0");
    assert.equal(paidNoOp.body?.result.ledgerId, null);
    assert.equal(paidNoOp.body?.result.reason, "ZERO_POINTS");
    assert.equal(await ctx.prisma.pointLedger.count({ where: { merchantId: merchant.id } }), 0);

    // E06 on NO_OP: different eventId, same orderId -> 409 DUPLICATE_BUSINESS_EVENT
    const dupNoOp = await postEvent<{ code: string }>(ctx, eventKey.plainKey, {
      eventId: "evt_paid_noop_2",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_NOOP",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_NOOP_1", amount: "1", currency: "VND" },
    });
    assert.equal(dupNoOp.status, 409);
    assert.equal(dupNoOp.body?.code, "DUPLICATE_BUSINESS_EVENT");

    // E07 on NO_OP: policy changes to award points, retry evt_paid_noop_1 still replays NO_OP
    await configureLoyaltyProgram(ctx, ownerToken, { amountPerPoint: "1", earnCap: null });
    const replayNoOp = await postEvent(ctx, eventKey.plainKey, {
      eventId: "evt_paid_noop_1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_NOOP",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_NOOP_1", amount: "1", currency: "VND" },
    });
    assert.equal(replayNoOp.status, 200);
    assert.deepEqual(replayNoOp.body, paidNoOp.body);

    // E09: Refund when Paid is NO_OP -> Refund NO_OP without PointLedger
    const refundNoOp = await postEvent<{
      status: string;
      result: { reversedPoints: string; ledgerId: null; originalLedgerId: null; reason: string };
    }>(ctx, eventKey.plainKey, {
      eventId: "evt_refund_noop_1",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_NOOP",
      occurredAt: "2026-12-07T08:00:00Z",
      data: {
        orderId: "ORD_NOOP_1",
        refundType: "FULL",
        refundAmount: "1",
        currency: "VND",
      },
    });
    assert.equal(refundNoOp.status, 200);
    assert.equal(refundNoOp.body?.status, "NO_OP");
    assert.equal(refundNoOp.body?.result.reversedPoints, "0");
    assert.equal(refundNoOp.body?.result.ledgerId, null);
    assert.equal(refundNoOp.body?.result.reason, "ORIGINAL_PAID_NO_OP");
    assert.equal(await ctx.prisma.pointLedger.count({ where: { merchantId: merchant.id } }), 0);
  });

  it("E11 & E12: Refund validation/mismatch and out-of-order Refund before Paid", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "e11");
    await configureLoyaltyProgram(ctx, ownerToken, { amountPerPoint: "10000" });

    // E12: Refund arrives before Paid -> 409 ORIGINAL_EVENT_NOT_FOUND (retryable: true), no Customer created
    const earlyRefund = await postEvent<{ code: string; retryable: boolean }>(
      ctx,
      eventKey.plainKey,
      {
        eventId: "evt_ref_early",
        type: "ORDER_REFUNDED",
        externalCustomerId: "CUS_LATE",
        occurredAt: "2026-12-07T07:30:00Z",
        data: {
          orderId: "ORD_LATE",
          refundType: "FULL",
          refundAmount: "100000",
          currency: "VND",
        },
      },
    );
    assert.equal(earlyRefund.status, 409);
    assert.equal(earlyRefund.body?.code, "ORIGINAL_EVENT_NOT_FOUND");
    assert.equal(earlyRefund.body?.retryable, true);
    assert.equal(await ctx.prisma.customer.count({ where: { merchantId: merchant.id } }), 0);
    assert.equal(await ctx.prisma.loyaltyEvent.count({ where: { merchantId: merchant.id } }), 0);

    // Now Paid arrives
    const paidRes = await postEvent<{ status: string }>(ctx, eventKey.plainKey, {
      eventId: "evt_paid_late",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_LATE",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_LATE", amount: "100000", currency: "VND" },
    });
    assert.equal(paidRes.status, 200);
    assert.equal(paidRes.body?.status, "PROCESSED");

    // E11: Partial refund -> 400 PARTIAL_REFUND_UNSUPPORTED
    const partialRes = await postEvent<{ code: string; retryable: boolean }>(
      ctx,
      eventKey.plainKey,
      {
        eventId: "evt_ref_partial",
        type: "ORDER_REFUNDED",
        externalCustomerId: "CUS_LATE",
        occurredAt: "2026-12-07T08:00:00Z",
        data: {
          orderId: "ORD_LATE",
          refundType: "PARTIAL",
          refundAmount: "50000",
          currency: "VND",
        },
      },
    );
    assert.equal(partialRes.status, 400);
    assert.equal(partialRes.body?.code, "PARTIAL_REFUND_UNSUPPORTED");
    assert.equal(partialRes.body?.retryable, false);

    // E11: Full refund with mismatched amount or customer -> 409 REFUND_MISMATCH
    const mismatchAmount = await postEvent<{ code: string; retryable: boolean }>(
      ctx,
      eventKey.plainKey,
      {
        eventId: "evt_ref_bad_amt",
        type: "ORDER_REFUNDED",
        externalCustomerId: "CUS_LATE",
        occurredAt: "2026-12-07T08:00:00Z",
        data: {
          orderId: "ORD_LATE",
          refundType: "FULL",
          refundAmount: "99000",
          currency: "VND",
        },
      },
    );
    assert.equal(mismatchAmount.status, 409);
    assert.equal(mismatchAmount.body?.code, "REFUND_MISMATCH");

    const mismatchCustomer = await postEvent<{ code: string }>(ctx, eventKey.plainKey, {
      eventId: "evt_ref_bad_cus",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_OTHER",
      occurredAt: "2026-12-07T08:00:00Z",
      data: {
        orderId: "ORD_LATE",
        refundType: "FULL",
        refundAmount: "100000",
        currency: "VND",
      },
    });
    assert.equal(mismatchCustomer.status, 409);
    assert.equal(mismatchCustomer.body?.code, "REFUND_MISMATCH");

    // E12: Retry original refund eventId now succeeds
    const retryRefund = await postEvent<{
      status: string;
      result: { reversedPoints: string };
    }>(ctx, eventKey.plainKey, {
      eventId: "evt_ref_early",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_LATE",
      occurredAt: "2026-12-07T07:30:00Z",
      data: {
        orderId: "ORD_LATE",
        refundType: "FULL",
        refundAmount: "100000",
        currency: "VND",
      },
    });
    assert.equal(retryRefund.status, 200);
    assert.equal(retryRefund.body?.status, "PROCESSED");
    assert.equal(retryRefund.body?.result.reversedPoints, "10");

    // Paid retry after refund only replays, does not re-earn
    const replayPaid = await postEvent(ctx, eventKey.plainKey, {
      eventId: "evt_paid_late",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_LATE",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_LATE", amount: "100000", currency: "VND" },
    });
    assert.equal(replayPaid.status, 200);
    assert.equal(await ctx.prisma.pointLedger.count({ where: { merchantId: merchant.id } }), 2);
  });

  it("E16, E17, E18: Auth/scope, 16kb limit, validation, and cross-tenant isolation", async () => {
    const tenantA = await setupEventTenant(ctx, "e16-a");
    await configureLoyaltyProgram(ctx, tenantA.ownerToken, { amountPerPoint: "10000" });

    const tenantB = await setupEventTenant(ctx, "e16-b");
    await configureLoyaltyProgram(ctx, tenantB.ownerToken, { amountPerPoint: "10000" });

    const pointsOnlyKey = await createApiKey(ctx, tenantA.ownerToken, "No Events Scope", [
      API_KEY_SCOPE.POINTS_EARN,
    ]);

    // E16: Missing/invalid API key or missing events:write scope
    const unauth = await apiRequest(ctx.baseUrl, "/api/engine/v1/events", {
      method: "POST",
      body: {},
    });
    assert.equal(unauth.status, 401);

    const forbidden = await postEvent(ctx, pointsOnlyKey.plainKey, {
      eventId: "evt_forb",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_1",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_1", amount: "10000", currency: "VND" },
    });
    assert.equal(forbidden.status, 403);

    // E16: Spoofed merchantId / ledgerId rejected
    const spoofed = await postEvent<{ code: string }>(ctx, tenantA.eventKey.plainKey, {
      eventId: "evt_spoof",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_1",
      occurredAt: "2026-12-07T07:00:00Z",
      merchantId: tenantB.merchant.id,
      data: { orderId: "ORD_1", amount: "10000", currency: "VND" },
    });
    assert.equal(spoofed.status, 400);
    assert.equal(spoofed.body?.code, "INVALID_EVENT");

    // 16kb body limit enforced
    const oversized = await postEvent(ctx, tenantA.eventKey.plainKey, {
      eventId: "evt_big",
      type: "ORDER_PAID",
      externalCustomerId: "x".repeat(17 * 1024),
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_1", amount: "10000", currency: "VND" },
    });
    assert.equal(oversized.status, 413);

    // E18: Unsupported currency
    const badCurrency = await postEvent<{ code: string }>(ctx, tenantA.eventKey.plainKey, {
      eventId: "evt_usd",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_1",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_1", amount: "10000", currency: "USD" },
    });
    assert.equal(badCurrency.status, 400);
    assert.equal(badCurrency.body?.code, "INVALID_EVENT");

    // E17: Tenant A processes ORD_SHARED; Tenant B can independently process same eventId/orderId/customerId
    const paidA = await postEvent(ctx, tenantA.eventKey.plainKey, {
      eventId: "evt_shared_1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_SHARED",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_SHARED", amount: "100000", currency: "VND" },
    });
    assert.equal(paidA.status, 200);

    // Tenant B refunding ORD_SHARED before Tenant B has Paid -> 409 ORIGINAL_EVENT_NOT_FOUND (cannot see A's Paid)
    const refundBNotFound = await postEvent<{ code: string }>(ctx, tenantB.eventKey.plainKey, {
      eventId: "evt_shared_ref",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_SHARED",
      occurredAt: "2026-12-07T08:00:00Z",
      data: {
        orderId: "ORD_SHARED",
        refundType: "FULL",
        refundAmount: "100000",
        currency: "VND",
      },
    });
    assert.equal(refundBNotFound.status, 409);
    assert.equal(refundBNotFound.body?.code, "ORIGINAL_EVENT_NOT_FOUND");

    // Tenant B can independently earn with same eventId/orderId/customerId
    const paidB = await postEvent(ctx, tenantB.eventKey.plainKey, {
      eventId: "evt_shared_1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_SHARED",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_SHARED", amount: "200000", currency: "VND" },
    });
    assert.equal(paidB.status, 200);
    assert.equal((paidB.body as { result: { earnedPoints: string } }).result.earnedPoints, "20");
  });

  it("E19: Refund after customer burned points (debt) and refund after 100% expiry", async () => {
    const { merchant, ownerToken, eventKey, pointKey } = await setupEventTenant(ctx, "e19");
    await configureLoyaltyProgram(ctx, ownerToken, {
      amountPerPoint: "10000",
      expiration: { mode: "NEVER", expiryDays: null },
    });

    // 1. Debt case: Earn 10 points -> Burn 6 points -> Full Refund claws back 10 -> raw balance = -6
    const paidBurn = await postEvent(ctx, eventKey.plainKey, {
      eventId: "evt_paid_burn",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_DEBT",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_DEBT", amount: "100000", currency: "VND" },
    });
    assert.equal(paidBurn.status, 200);

    const cusDebt = await ctx.prisma.customer.findUniqueOrThrow({
      where: {
        merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS_DEBT" },
      },
    });

    const burnRes = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${cusDebt.id}/points/burn`,
      {
        method: "POST",
        headers: {
          "x-api-key": pointKey.plainKey,
          "idempotency-key": "burn:1:checkout",
        },
        body: {
          amount: "6",
          source: "REWARD_CHECKOUT",
          referenceId: "BURN_1",
        },
      },
    );
    assert.equal(burnRes.status, 201);

    const refundDebt = await postEvent<{
      status: string;
      result: { reversedPoints: string; ledgerId: string };
    }>(ctx, eventKey.plainKey, {
      eventId: "evt_ref_debt",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_DEBT",
      occurredAt: "2026-12-07T08:00:00Z",
      data: {
        orderId: "ORD_DEBT",
        refundType: "FULL",
        refundAmount: "100000",
        currency: "VND",
      },
    });
    assert.equal(refundDebt.status, 200);
    assert.equal(refundDebt.body?.status, "PROCESSED");
    assert.equal(refundDebt.body?.result.reversedPoints, "10");
    await assertCustomerWalletInvariants(ctx, merchant.id, cusDebt.id, "-6");

    // 2. 100% Expired case: Paid with ROLLING 1 day -> expire lot -> Refund creates 0-point REVERSE ledger
    await configureLoyaltyProgram(ctx, ownerToken, {
      amountPerPoint: "10000",
      expiration: { mode: "ROLLING", expiryDays: 1 },
    });

    const paidExp = await postEvent<{ result: { ledgerId: string } }>(ctx, eventKey.plainKey, {
      eventId: "evt_paid_exp",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_EXP",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_EXP", amount: "100000", currency: "VND" },
    });
    assert.equal(paidExp.status, 200);

    const cusExp = await ctx.prisma.customer.findUniqueOrThrow({
      where: {
        merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS_EXP" },
      },
    });
    const earnLot = await ctx.prisma.pointLot.findUniqueOrThrow({
      where: { earnLedgerId: Number(paidExp.body!.result.ledgerId) },
    });
    // Move expiresAt into the past so Phase 3 sweep expires 100% of the lot before reversal
    await ctx.prisma.pointLot.update({
      where: { id: earnLot.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const refundExp = await postEvent<{
      status: string;
      result: { reversedPoints: string; ledgerId: string | null; originalLedgerId: string | null };
    }>(ctx, eventKey.plainKey, {
      eventId: "evt_ref_exp",
      type: "ORDER_REFUNDED",
      externalCustomerId: "CUS_EXP",
      occurredAt: "2026-12-07T08:00:00Z",
      data: {
        orderId: "ORD_EXP",
        refundType: "FULL",
        refundAmount: "100000",
        currency: "VND",
      },
    });
    assert.equal(refundExp.status, 200);
    assert.equal(refundExp.body?.status, "PROCESSED");
    assert.equal(
      FixedDecimal.parse(refundExp.body!.result.reversedPoints).toString(),
      "0",
    );
    assert.ok(refundExp.body?.result.ledgerId !== null);
    assert.equal(refundExp.body?.result.originalLedgerId, paidExp.body!.result.ledgerId);
    await assertCustomerWalletInvariants(ctx, merchant.id, cusExp.id, "0");
  });
});
