import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { mockExternalVoucherProvider } from "../../../../apps/backend/src/modules/loyalty/rewards/rewards.provider.js";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  createCustomer,
  createRewardApi,
  earnPointsForCustomer,
  exchangeRewardApi,
  setupRewardsTenant,
} from "./helpers.js";

describe("Phase 6 Rewards & Voucher Engine — External Provider & Recovery (R12-R16)", () => {
  let ctx: TestContext;

  before(async () => {
    ctx = await startIntegrationTestContext();
  });

  after(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    mockExternalVoucherProvider.reset();
    await ctx.resetDatabase();
  });

  it("R12: external confirmed failure reverses points once, releases stock slot, and marks redemption FAILED", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r12");
    const customer = await createCustomer(ctx, engineKey, "cust-r12");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:r12:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "External Fail",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 20000,
      validityDays: 7,
      stockTotal: 2,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-fail",
    });
    const rewardId = Number(rewardRes.body!.id);

    mockExternalVoucherProvider.setModes({ issueMode: "CONFIRMED_FAILURE" });
    const ex = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r12-1", {
      customerId: customer.id,
    });
    assert.equal(ex.status, 422);
    assert.equal(ex.body!.redemption.state, "FAILED");
    assert.ok(ex.body!.redemption.reverseLedgerId !== null);

    const dbReward = await ctx.prisma.reward.findUniqueOrThrow({ where: { id: rewardId } });
    assert.equal(dbReward.issuedCount, 0);
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "300");
  });

  it("R13: external timeout after success returns 202 PENDING and recovery resolves same voucher without double burn or issue", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r13");
    const customer = await createCustomer(ctx, engineKey, "cust-r13");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:r13:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "External Timeout After",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 25000,
      validityDays: 7,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-after",
    });
    const rewardId = Number(rewardRes.body!.id);

    mockExternalVoucherProvider.setModes({ issueMode: "TIMEOUT_AFTER_SUCCESS" });
    const ex = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r13-1", {
      customerId: customer.id,
    });
    assert.equal(ex.status, 202);
    assert.equal(ex.body!.redemption.state, "PENDING");
    const redemptionId = Number(ex.body!.redemption.id);

    // Points burned once, no voucher yet
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "200");
    assert.equal(await ctx.prisma.voucher.count({ where: { merchantId: merchant.id } }), 0);

    // Run recovery -> getIssueStatus returns ISSUED -> finalized!
    const rec = await apiRequest<{ redemptionsResolved: number }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/redemptions/recovery/run",
      { method: "POST", headers: { authorization: `Bearer ${ownerToken}` } },
    );
    assert.equal(rec.status, 200);
    assert.equal(rec.body!.redemptionsResolved, 1);

    const getRes = await apiRequest<Record<string, unknown>>(
      ctx.baseUrl,
      `/api/engine/v1/redemptions/${redemptionId}`,
      { method: "GET", headers: { "x-api-key": engineKey } },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body!.state, "COMPLETED");
    assert.ok(getRes.body!.voucher !== null);
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "200");
  });

  it("R14: external timeout before commit recovers by retrying same externalOperationId without duplicate burn/issue", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r14");
    const customer = await createCustomer(ctx, engineKey, "cust-r14");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:r14:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "External Timeout Before",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 25000,
      validityDays: 7,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-before",
    });

    mockExternalVoucherProvider.setModes({ issueMode: "TIMEOUT_BEFORE_COMMIT" });
    const ex = await exchangeRewardApi(ctx, engineKey, Number(rewardRes.body!.id), "ex-r14-1", {
      customerId: customer.id,
    });
    assert.equal(ex.status, 202);
    assert.equal(ex.body!.redemption.state, "PENDING");
    const redemptionId = Number(ex.body!.redemption.id);

    const rec = await apiRequest<{ redemptionsResolved: number }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/redemptions/recovery/run",
      { method: "POST", headers: { authorization: `Bearer ${ownerToken}` } },
    );
    assert.equal(rec.status, 200);
    assert.equal(rec.body!.redemptionsResolved, 1);

    const dbRedemption = await ctx.prisma.rewardRedemption.findUniqueOrThrow({
      where: { id: redemptionId },
      include: { voucher: true },
    });
    assert.equal(dbRedemption.state, "COMPLETED");
    assert.ok(dbRedemption.voucher !== null);
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "200");
  });

  it("R15: unresolvable remote state transitions to MANUAL_REVIEW after max attempts with no blind refund", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r15");
    const customer = await createCustomer(ctx, engineKey, "cust-r15");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:r15:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "External Unresolvable",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 25000,
      validityDays: 7,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-unres",
    });

    mockExternalVoucherProvider.setModes({ issueMode: "UNRESOLVABLE" });
    const ex = await exchangeRewardApi(ctx, engineKey, Number(rewardRes.body!.id), "ex-r15-1", {
      customerId: customer.id,
    });
    assert.equal(ex.status, 202);
    const redemptionId = Number(ex.body!.redemption.id);

    // Run recovery twice more to exhaust MAX_PROVIDER_ATTEMPTS (3)
    await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/redemptions/recovery/run", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/redemptions/recovery/run", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });

    const dbRedemption = await ctx.prisma.rewardRedemption.findUniqueOrThrow({
      where: { id: redemptionId },
    });
    assert.equal(dbRedemption.state, "MANUAL_REVIEW");
    assert.equal(dbRedemption.reverseLedgerId, null);
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "200");
  });

  it("R16: external consume/cancel ambiguous blocks parallel compensation until confirmed and recovers cleanly", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r16");
    const customer = await createCustomer(ctx, engineKey, "cust-r16");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:r16:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "External Voucher Ops",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 25000,
      validityDays: 7,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-ops",
    });

    const ex = await exchangeRewardApi(ctx, engineKey, Number(rewardRes.body!.id), "ex-r16-1", {
      customerId: customer.id,
    });
    assert.equal(ex.status, 201);
    const voucherId = Number((ex.body!.redemption.voucher as Record<string, unknown>).id);

    // External redeem times out after success -> 202 pending op
    mockExternalVoucherProvider.setModes({ redeemMode: "TIMEOUT_AFTER_SUCCESS" });
    const redeemRes = await apiRequest(ctx.baseUrl, "/api/engine/v1/vouchers/redeem", {
      method: "POST",
      headers: { "x-api-key": engineKey, "idempotency-key": "ext-redeem-1" },
      body: { voucherId, orderId: "ORD-EXT-1" },
    });
    assert.equal(redeemRes.status, 202);

    // While redeem op is PENDING, admin cancel must be blocked (409 VOUCHER_OPERATION_IN_PROGRESS)
    const blockedCancel = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/vouchers/${voucherId}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { reason: "Should be blocked" },
      },
    );
    assert.equal(blockedCancel.status, 409);
    assert.equal((blockedCancel.body as { error: string }).error, "VOUCHER_OPERATION_IN_PROGRESS");

    // Recovery resolves pending external redeem -> voucher becomes USED
    const rec = await apiRequest<{ voucherOpsResolved: number }>(
      ctx.baseUrl,
      "/api/merchant/loyalty/redemptions/recovery/run",
      { method: "POST", headers: { authorization: `Bearer ${ownerToken}` } },
    );
    assert.equal(rec.status, 200);
    assert.equal(rec.body!.voucherOpsResolved, 1);

    const dbVoucher = await ctx.prisma.voucher.findUniqueOrThrow({ where: { id: voucherId } });
    assert.equal(dbVoucher.state, "USED");
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "200");
  });

  it("Audit-1: concurrent finalizeVoucherCancelSuccessInTx decrements Reward.issuedCount strictly once", async () => {
    const { merchant, owner, ownerToken, engineKey } = await setupRewardsTenant(ctx, "audit1");
    const customer = await createCustomer(ctx, engineKey, "cust-audit1");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:audit1:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Concurrent Finalize Cancel",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 25000,
      validityDays: 7,
      stockTotal: 5,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-audit1",
    });
    const rewardId = Number(rewardRes.body!.id);

    const ex1 = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-audit1-1", {
      customerId: customer.id,
    });
    const ex2 = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-audit1-2", {
      customerId: customer.id,
    });
    assert.equal(ex1.status, 201);
    assert.equal(ex2.status, 201);

    const voucher1Id = Number((ex1.body!.redemption.voucher as Record<string, unknown>).id);
    const op = await ctx.prisma.voucherProviderOperation.create({
      data: {
        voucherId: voucher1Id,
        merchantId: merchant.id,
        operationType: "CANCEL",
        externalOperationId: "ext-cancel-audit1",
        idempotencyKey: "cancel-audit1-key",
        requestHash: "a".repeat(64),
        reason: "Concurrent finalize test",
        state: "PENDING",
      },
    });

    const { finalizeVoucherCancelSuccessInTx } = await import(
      "../../../../apps/backend/src/modules/loyalty/rewards/rewards.vouchers.js"
    );
    const now = new Date();
    const actor = { type: "MERCHANT_USER" as const, id: owner.id, label: owner.email };
    await Promise.all([
      finalizeVoucherCancelSuccessInTx(op.id, now, actor),
      finalizeVoucherCancelSuccessInTx(op.id, new Date(now.getTime() + 1000), actor),
    ]);

    const dbReward = await ctx.prisma.reward.findUniqueOrThrow({ where: { id: rewardId } });
    assert.equal(dbReward.issuedCount, 1);

    const dbVoucher = await ctx.prisma.voucher.findUniqueOrThrow({ where: { id: voucher1Id } });
    assert.equal(dbVoucher.state, "CANCELLED");
    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "200");
  });

  it("Audit-2: replaying CONFIRMED_FAILURE external redeem/cancel with same Idempotency-Key returns 409", async () => {
    const { ownerToken, engineKey } = await setupRewardsTenant(ctx, "audit2");
    const customer = await createCustomer(ctx, engineKey, "cust-audit2");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:audit2:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Failed Replay Test",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 25000,
      validityDays: 7,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-audit2",
    });

    const ex = await exchangeRewardApi(ctx, engineKey, Number(rewardRes.body!.id), "ex-audit2-1", {
      customerId: customer.id,
    });
    assert.equal(ex.status, 201);
    const voucherId = Number((ex.body!.redemption.voucher as Record<string, unknown>).id);

    // 1. CONFIRMED_FAILURE on redeem -> 409, and replay with same key -> 409 (not 200)
    mockExternalVoucherProvider.setModes({ redeemMode: "CONFIRMED_FAILURE" });
    const redeemFail1 = await apiRequest(ctx.baseUrl, "/api/engine/v1/vouchers/redeem", {
      method: "POST",
      headers: { "x-api-key": engineKey, "idempotency-key": "fail-redeem-key" },
      body: { voucherId, orderId: "ORD-FAIL-1" },
    });
    assert.equal(redeemFail1.status, 409);

    const redeemFailReplay = await apiRequest(ctx.baseUrl, "/api/engine/v1/vouchers/redeem", {
      method: "POST",
      headers: { "x-api-key": engineKey, "idempotency-key": "fail-redeem-key" },
      body: { voucherId, orderId: "ORD-FAIL-1" },
    });
    assert.equal(redeemFailReplay.status, 409);

    // 2. CONFIRMED_FAILURE on cancel -> 409, and replay with same key -> 409 (not 200)
    mockExternalVoucherProvider.setModes({ cancelMode: "CONFIRMED_FAILURE" });
    const cancelFail1 = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/vouchers/${voucherId}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}`, "idempotency-key": "fail-cancel-key" },
        body: { reason: "Fail cancel test" },
      },
    );
    assert.equal(cancelFail1.status, 409);

    const cancelFailReplay = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/vouchers/${voucherId}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${ownerToken}`, "idempotency-key": "fail-cancel-key" },
        body: { reason: "Fail cancel test" },
      },
    );
    assert.equal(cancelFailReplay.status, 409);

    const dbVoucher = await ctx.prisma.voucher.findUniqueOrThrow({ where: { id: voucherId } });
    assert.equal(dbVoucher.state, "ISSUED");
  });

  it("Audit-3: provider exception on one pending item does not abort recovery of subsequent items", async () => {
    const { ownerToken, engineKey } = await setupRewardsTenant(ctx, "audit3");
    const customer = await createCustomer(ctx, engineKey, "cust-audit3");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "500", "test:audit3:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Batch Exception Isolation",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 20000,
      validityDays: 7,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-audit3",
    });
    const rewardId = Number(rewardRes.body!.id);

    mockExternalVoucherProvider.setModes({ issueMode: "TIMEOUT_AFTER_SUCCESS" });
    const ex1 = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-audit3-1", {
      customerId: customer.id,
    });
    const ex2 = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-audit3-2", {
      customerId: customer.id,
    });
    assert.equal(ex1.status, 202);
    assert.equal(ex2.status, 202);

    const r1Id = Number(ex1.body!.redemption.id);
    const r2Id = Number(ex2.body!.redemption.id);
    const r1OpId = String(ex1.body!.redemption.externalOperationId);

    const originalGetIssueStatus = mockExternalVoucherProvider.getIssueStatus.bind(
      mockExternalVoucherProvider,
    );
    mockExternalVoucherProvider.getIssueStatus = async (operationId: string) => {
      if (operationId === r1OpId) {
        throw new Error("Simulated transient network explosion");
      }
      return originalGetIssueStatus(operationId);
    };

    try {
      const rec = await apiRequest<{ redemptionsScanned: number; redemptionsResolved: number }>(
        ctx.baseUrl,
        "/api/merchant/loyalty/redemptions/recovery/run",
        { method: "POST", headers: { authorization: `Bearer ${ownerToken}` } },
      );
      assert.equal(rec.status, 200);
      assert.equal(rec.body!.redemptionsScanned, 2);
      assert.equal(rec.body!.redemptionsResolved, 1);

      const dbR1 = await ctx.prisma.rewardRedemption.findUniqueOrThrow({ where: { id: r1Id } });
      assert.equal(dbR1.state, "PENDING");
      assert.equal(dbR1.lastErrorCode, "PROVIDER_EXCEPTION");
      assert.equal(dbR1.leaseUntil, null);

      const dbR2 = await ctx.prisma.rewardRedemption.findUniqueOrThrow({
        where: { id: r2Id },
        include: { voucher: true },
      });
      assert.equal(dbR2.state, "COMPLETED");
      assert.ok(dbR2.voucher !== null);
    } finally {
      mockExternalVoucherProvider.getIssueStatus = originalGetIssueStatus;
    }
  });
});
