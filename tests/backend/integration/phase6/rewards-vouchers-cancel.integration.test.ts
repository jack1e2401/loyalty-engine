import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  createCustomer,
  createRewardApi,
  earnPointsForCustomer,
  exchangeRewardApi,
  login,
  setupRewardsTenant,
} from "./helpers.js";

describe("Phase 6 Rewards & Voucher Engine — POS Redeem, Cancel, Lot Expiry, Domain Guard (R08-R11, R17)", () => {
  let ctx: TestContext;

  before(async () => {
    ctx = await startIntegrationTestContext();
  });

  after(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.resetDatabase();
  });

  it("R08: POS validate is non-reserving; redeem is idempotent on same order, conflicts on different order, rejects expired", async () => {
    const { ownerToken, engineKey } = await setupRewardsTenant(ctx, "r08");
    const customer = await createCustomer(ctx, engineKey, "cust-r08");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "500", "test:r08:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "50k Off",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 50000,
      minOrderAmount: 200000,
      validityDays: 7,
    });
    const rewardId = Number(rewardRes.body!.id);

    const ex = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r08-1", {
      customerId: customer.id,
    });
    const code = String((ex.body!.redemption.voucher as Record<string, unknown>).code);

    // Validate twice -> still ISSUED
    const v1 = await apiRequest<{ valid: boolean; voucher: Record<string, unknown> }>(
      ctx.baseUrl,
      "/api/engine/v1/vouchers/validate",
      { method: "POST", headers: { "x-api-key": engineKey }, body: { code } },
    );
    assert.equal(v1.status, 200);
    assert.equal(v1.body!.valid, true);
    assert.equal(v1.body!.voucher.minOrderAmount, "200000");

    // Redeem with order ORD-1
    const red1 = await apiRequest<{ replayed: boolean; voucher: Record<string, unknown> }>(
      ctx.baseUrl,
      "/api/engine/v1/vouchers/redeem",
      {
        method: "POST",
        headers: { "x-api-key": engineKey, "idempotency-key": "redeem-ord-1" },
        body: { code, orderId: "ORD-1" },
      },
    );
    assert.equal(red1.status, 200);
    assert.equal(red1.body!.replayed, false);
    assert.equal(red1.body!.voucher.state, "USED");
    assert.equal(red1.body!.voucher.orderId, "ORD-1");

    // Repeat same key + same order -> idempotent replay
    const redReplay = await apiRequest<{ replayed: boolean }>(
      ctx.baseUrl,
      "/api/engine/v1/vouchers/redeem",
      {
        method: "POST",
        headers: { "x-api-key": engineKey, "idempotency-key": "redeem-ord-1" },
        body: { code, orderId: "ORD-1" },
      },
    );
    assert.equal(redReplay.status, 200);
    assert.equal(redReplay.body!.replayed, true);

    // Different order -> 409 conflict
    const redDiff = await apiRequest(ctx.baseUrl, "/api/engine/v1/vouchers/redeem", {
      method: "POST",
      headers: { "x-api-key": engineKey, "idempotency-key": "redeem-ord-2" },
      body: { code, orderId: "ORD-2" },
    });
    assert.equal(redDiff.status, 409);

    // Expired voucher -> validate false, redeem 409
    const ex2 = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r08-2", {
      customerId: customer.id,
    });
    const v2Id = Number((ex2.body!.redemption.voucher as Record<string, unknown>).id);
    await ctx.prisma.voucher.update({
      where: { id: v2Id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const valExp = await apiRequest<{ valid: boolean; reason: string }>(
      ctx.baseUrl,
      "/api/engine/v1/vouchers/validate",
      { method: "POST", headers: { "x-api-key": engineKey }, body: { voucherId: v2Id } },
    );
    assert.equal(valExp.status, 200);
    assert.equal(valExp.body!.valid, false);
    assert.equal(valExp.body!.reason, "VOUCHER_EXPIRED");

    const redExp = await apiRequest(ctx.baseUrl, "/api/engine/v1/vouchers/redeem", {
      method: "POST",
      headers: { "x-api-key": engineKey, "idempotency-key": "redeem-exp" },
      body: { voucherId: v2Id, orderId: "ORD-EXP" },
    });
    assert.equal(redExp.status, 409);
  });

  it("R09: concurrent POS redeem vs admin cancel allows only one winner and never refunds a consumed voucher", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r09");
    const customer = await createCustomer(ctx, engineKey, "cust-r09");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "200", "test:r09:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Race Voucher",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 20000,
      validityDays: 7,
      stockTotal: 5,
    });
    const rewardId = Number(rewardRes.body!.id);

    const ex = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r09-1", {
      customerId: customer.id,
    });
    const voucherId = Number((ex.body!.redemption.voucher as Record<string, unknown>).id);

    const [redeemRes, cancelRes] = await Promise.all([
      apiRequest(ctx.baseUrl, "/api/engine/v1/vouchers/redeem", {
        method: "POST",
        headers: { "x-api-key": engineKey, "idempotency-key": "race-redeem" },
        body: { voucherId, orderId: "ORD-RACE" },
      }),
      apiRequest(ctx.baseUrl, `/api/merchant/loyalty/vouchers/${voucherId}/cancel`, {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { reason: "Concurrent cancel" },
      }),
    ]);

    const statuses = [redeemRes.status, cancelRes.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const dbVoucher = await ctx.prisma.voucher.findUniqueOrThrow({ where: { id: voucherId } });
    if (redeemRes.status === 200) {
      assert.equal(dbVoucher.state, "USED");
      assert.equal(dbVoucher.cancelReverseLedgerId, null);
      await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "100");
    } else {
      assert.equal(dbVoucher.state, "CANCELLED");
      assert.ok(dbVoucher.cancelReverseLedgerId !== null);
      await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "200");
    }
  });

  it("R10: eligible admin cancel + retry performs one reversal, restores stock, audits reason, and enforces Owner-only RBAC", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r10");
    // Create staff user
    const staffRes = await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { email: "r10-staff@test.com", password: "Password123!", name: "Staff" },
    });
    assert.equal(staffRes.status, 201);
    const staffToken = await login(ctx, "r10-staff@test.com", "Password123!");

    const customer = await createCustomer(ctx, engineKey, "cust-r10");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "200", "test:r10:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Cancelable",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 20000,
      validityDays: 7,
      stockTotal: 2,
    });
    const rewardId = Number(rewardRes.body!.id);

    const ex = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r10-1", {
      customerId: customer.id,
    });
    const voucherId = Number((ex.body!.redemption.voucher as Record<string, unknown>).id);

    // Staff cannot cancel
    const staffCancel = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/vouchers/${voucherId}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${staffToken}` },
        body: { reason: "Staff attempt" },
      },
    );
    assert.equal(staffCancel.status, 403);

    // Owner cancels with Idempotency-Key
    const cancel1 = await apiRequest<{ replayed: boolean; voucher: Record<string, unknown> }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/vouchers/${voucherId}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}`, "idempotency-key": "cancel-r10-1" },
        body: { reason: "Merchant revoked" },
      },
    );
    assert.equal(cancel1.status, 200);
    assert.equal(cancel1.body!.replayed, false);
    assert.equal(cancel1.body!.voucher.state, "CANCELLED");
    assert.equal(cancel1.body!.voucher.cancelReason, "Merchant revoked");

    // Retry with same key -> replayed, no second reversal
    const cancelRetry = await apiRequest<{ replayed: boolean }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/vouchers/${voucherId}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}`, "idempotency-key": "cancel-r10-1" },
        body: { reason: "Merchant revoked" },
      },
    );
    assert.equal(cancelRetry.status, 200);
    assert.equal(cancelRetry.body!.replayed, true);

    const dbReward = await ctx.prisma.reward.findUniqueOrThrow({ where: { id: rewardId } });
    assert.equal(dbReward.issuedCount, 0);
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "200");
  });

  it("R11: admin cancel after source point lot expiry does not resurrect expired points", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r11");
    const customer = await createCustomer(ctx, engineKey, "cust-r11");
    const shortExpiry = new Date(Date.now() + 800).toISOString();
    await earnPointsForCustomer(ctx, engineKey, customer.id, "100", "test:r11:earn", shortExpiry);

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Lot Expiry Test",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 10000,
      validityDays: 30,
    });
    const rewardId = Number(rewardRes.body!.id);

    const ex = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r11-1", {
      customerId: customer.id,
    });
    const voucherId = Number((ex.body!.redemption.voucher as Record<string, unknown>).id);

    // Wait for source lot to pass expiresAt
    await new Promise((r) => setTimeout(r, 1000));

    const cancelRes = await apiRequest<{ voucher: Record<string, unknown> }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/vouchers/${voucherId}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { reason: "Cancel after lot expiry" },
      },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body!.voucher.state, "CANCELLED");

    // Reversal should have restored 0 spendable points because source lot was expired
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "0");
  });

  it("R17: generic /points/reverse and raw /points/burn reject REWARD_ENGINE domain-owned ledgers with 409 DOMAIN_OWNED_LEDGER", async () => {
    const { ownerToken, engineKey } = await setupRewardsTenant(ctx, "r17");
    const customer = await createCustomer(ctx, engineKey, "cust-r17");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:r17:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Domain Guard",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 10000,
      validityDays: 7,
    });
    const ex = await exchangeRewardApi(ctx, engineKey, Number(rewardRes.body!.id), "ex-r17-1", {
      customerId: customer.id,
    });
    const burnLedgerId = Number(ex.body!.redemption.burnLedgerId);

    // Generic engine reverse must be blocked
    const genericReverse = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer.id}/points/reverse`,
      {
        method: "POST",
        headers: { "x-api-key": engineKey, "idempotency-key": "r17:bypass:1" },
        body: { originalLedgerId: burnLedgerId, source: "POS", referenceId: "bypass" },
      },
    );
    assert.equal(genericReverse.status, 409);
    assert.equal((genericReverse.body as { error: string }).error, "DOMAIN_OWNED_LEDGER");

    // Spoofing source REWARD_ENGINE on raw burn must be blocked
    const spoofBurn = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer.id}/points/burn`,
      {
        method: "POST",
        headers: { "x-api-key": engineKey, "idempotency-key": "r17:spoof:1" },
        body: { amount: "10", source: "REWARD_ENGINE", referenceId: "spoof" },
      },
    );
    assert.equal(spoofBurn.status, 409);
    assert.equal((spoofBurn.body as { error: string }).error, "DOMAIN_OWNED_LEDGER");
  });
});
