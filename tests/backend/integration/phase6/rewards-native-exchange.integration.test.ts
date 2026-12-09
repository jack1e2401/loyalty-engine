import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  createCustomer,
  createRewardApi,
  earnPointsForCustomer,
  exchangeRewardApi,
  setupRewardsTenant,
} from "./helpers.js";

describe("Phase 6 Rewards & Voucher Engine — Native Exchange & Catalog (R01-R07, R18)", () => {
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

  it("R01: rejects invalid FIXED_AMOUNT and PERCENTAGE values and maxDiscountAmount on FIXED_AMOUNT with zero DB writes", async () => {
    const { merchant, ownerToken } = await setupRewardsTenant(ctx, "r01");

    const invalidCases = [
      { name: "Bad Fixed Dec", pointCost: "100", type: "FIXED_AMOUNT", value: "5000.5", validityDays: 10 },
      { name: "Bad Fixed Max", pointCost: "100", type: "FIXED_AMOUNT", value: 10000, maxDiscountAmount: 5000, validityDays: 10 },
      { name: "Bad Pct Over", pointCost: "100", type: "PERCENTAGE", value: "100.5", validityDays: 10 },
      { name: "Bad Pct 3dec", pointCost: "100", type: "PERCENTAGE", value: "10.123", validityDays: 10 },
      { name: "Bad Pct Zero", pointCost: "100", type: "PERCENTAGE", value: "0", validityDays: 10 },
    ];

    for (const payload of invalidCases) {
      const res = await createRewardApi(ctx, ownerToken, payload);
      assert.equal(res.status, 400);
    }

    const count = await ctx.prisma.reward.count({ where: { merchantId: merchant.id } });
    assert.equal(count, 0);
  });

  it("R02: Native exchange success creates one REWARD_ENGINE burn, one ISSUED voucher with POS terms, and increments stock", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r02");
    const customer = await createCustomer(ctx, engineKey, "cust-r02");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "500", "test:r02:earn1");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "10% Off Max 50k",
      pointCost: "200",
      type: "PERCENTAGE",
      value: "10.5",
      minOrderAmount: 100000,
      maxDiscountAmount: 50000,
      validityDays: 14,
      stockTotal: 5,
    });
    assert.equal(rewardRes.status, 201);
    const rewardId = Number(rewardRes.body!.id);

    const exRes = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r02-1", {
      externalCustomerId: "cust-r02",
    });
    assert.equal(exRes.status, 201);
    assert.equal(exRes.body!.replayed, false);
    const redemption = exRes.body!.redemption;
    assert.equal(redemption.state, "COMPLETED");

    const voucher = redemption.voucher as Record<string, unknown>;
    assert.equal(voucher.state, "ISSUED");
    assert.equal(voucher.type, "PERCENTAGE");
    assert.equal(voucher.value, "10.5");
    assert.equal(voucher.minOrderAmount, "100000");
    assert.equal(voucher.maxDiscountAmount, "50000");

    const dbReward = await ctx.prisma.reward.findUniqueOrThrow({ where: { id: rewardId } });
    assert.equal(dbReward.issuedCount, 1);

    const burnLedger = await ctx.prisma.pointLedger.findUniqueOrThrow({
      where: { id: Number(redemption.burnLedgerId) },
    });
    assert.equal(burnLedger.type, "BURN");
    assert.equal(burnLedger.source, "REWARD_ENGINE");
    assert.equal(burnLedger.amount.toString(), "-200");

    await assertCustomerWalletInvariants(ctx, merchant.id, customer.id, "300");
  });

  it("R03: rejects exchange when points are insufficient or expired without issuing voucher or changing stock", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r03");
    const customer = await createCustomer(ctx, engineKey, "cust-r03");
    const soonExpiry = new Date(Date.now() + 500).toISOString();
    await earnPointsForCustomer(ctx, engineKey, customer.id, "300", "test:r03:earn1", soonExpiry);

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "300pt Voucher",
      pointCost: "300",
      type: "FIXED_AMOUNT",
      value: 30000,
      validityDays: 7,
      stockTotal: 2,
    });
    const rewardId = Number(rewardRes.body!.id);

    // Wait for lot to expire
    await new Promise((r) => setTimeout(r, 700));

    const exRes = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r03-expired", {
      customerId: customer.id,
    });
    assert.equal(exRes.status, 409);
    assert.equal((exRes.body as unknown as { error: string }).error, "INSUFFICIENT_POINTS");

    const dbReward = await ctx.prisma.reward.findUniqueOrThrow({ where: { id: rewardId } });
    assert.equal(dbReward.issuedCount, 0);
    assert.equal(await ctx.prisma.voucher.count({ where: { merchantId: merchant.id } }), 0);
  });

  it("R04: finite stock last unit parallel race allows exactly one success and rejects the other without burn", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r04");
    const c1 = await createCustomer(ctx, engineKey, "cust-r04-1");
    const c2 = await createCustomer(ctx, engineKey, "cust-r04-2");
    await earnPointsForCustomer(ctx, engineKey, c1.id, "200", "test:r04:c1");
    await earnPointsForCustomer(ctx, engineKey, c2.id, "200", "test:r04:c2");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Last Slot",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 20000,
      validityDays: 7,
      stockTotal: 1,
    });
    const rewardId = Number(rewardRes.body!.id);

    const [res1, res2] = await Promise.all([
      exchangeRewardApi(ctx, engineKey, rewardId, "ex-r04-1", { customerId: c1.id }),
      exchangeRewardApi(ctx, engineKey, rewardId, "ex-r04-2", { customerId: c2.id }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const dbReward = await ctx.prisma.reward.findUniqueOrThrow({ where: { id: rewardId } });
    assert.equal(dbReward.issuedCount, 1);
    assert.equal(await ctx.prisma.voucher.count({ where: { merchantId: merchant.id } }), 1);

    const winnerId = res1.status === 201 ? c1.id : c2.id;
    const loserId = res1.status === 201 ? c2.id : c1.id;
    await assertCustomerWalletInvariants(ctx, merchant.id, winnerId, "100");
    await assertCustomerWalletInvariants(ctx, merchant.id, loserId, "200");
  });

  it("R05: tracks unlimited native stock, blocks disabled rewards, and rejects stockTotal below issuedCount", async () => {
    const { ownerToken, engineKey } = await setupRewardsTenant(ctx, "r05");
    const customer = await createCustomer(ctx, engineKey, "cust-r05");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "500", "test:r05:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Unlimited Reward",
      pointCost: "50",
      type: "FIXED_AMOUNT",
      value: 10000,
      validityDays: 7,
      stockTotal: null,
    });
    const rewardId = Number(rewardRes.body!.id);

    await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r05-1", { customerId: customer.id });
    await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r05-2", { customerId: customer.id });

    // Cannot set stockTotal below issuedCount (2)
    const badStock = await apiRequest(ctx.baseUrl, `/api/merchant/loyalty/rewards/${rewardId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { stockTotal: 1 },
    });
    assert.equal(badStock.status, 409);

    // Disable reward -> blocks new exchanges
    const disableRes = await apiRequest(ctx.baseUrl, `/api/merchant/loyalty/rewards/${rewardId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { status: "INACTIVE" },
    });
    assert.equal(disableRes.status, 200);

    const blockedEx = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r05-3", {
      customerId: customer.id,
    });
    assert.equal(blockedEx.status, 409);
    assert.equal((blockedEx.body as unknown as { error: string }).error, "REWARD_INACTIVE");
  });

  it("R06: identical exchange retry replays same result without double burn; changed payload conflicts (409)", async () => {
    const { merchant, ownerToken, engineKey } = await setupRewardsTenant(ctx, "r06");
    const c1 = await createCustomer(ctx, engineKey, "cust-r06-1");
    const c2 = await createCustomer(ctx, engineKey, "cust-r06-2");
    await earnPointsForCustomer(ctx, engineKey, c1.id, "500", "test:r06:earn1");
    await earnPointsForCustomer(ctx, engineKey, c2.id, "500", "test:r06:earn2");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Retry Test",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 15000,
      validityDays: 7,
    });
    const rewardId = Number(rewardRes.body!.id);

    const first = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r06-key", {
      customerId: c1.id,
    });
    assert.equal(first.status, 201);

    const replay = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r06-key", {
      customerId: c1.id,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body!.replayed, true);
    assert.equal(replay.body!.redemption.id, first.body!.redemption.id);

    const conflict = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r06-key", {
      customerId: c2.id,
    });
    assert.equal(conflict.status, 409);

    await assertCustomerWalletInvariants(ctx, merchant.id, c1.id, "400");
    await assertCustomerWalletInvariants(ctx, merchant.id, c2.id, "500");
  });

  it("R07: enforces strict cross-tenant and cross-customer isolation", async () => {
    const tenantA = await setupRewardsTenant(ctx, "r07-a");
    const tenantB = await setupRewardsTenant(ctx, "r07-b");

    const cA1 = await createCustomer(ctx, tenantA.engineKey, "cust-a1");
    const cA2 = await createCustomer(ctx, tenantA.engineKey, "cust-a2");
    await earnPointsForCustomer(ctx, tenantA.engineKey, cA1.id, "300", "test:r07:earn");

    const rewardA = await createRewardApi(ctx, tenantA.ownerToken, {
      name: "Tenant A Reward",
      pointCost: "100",
      type: "FIXED_AMOUNT",
      value: 10000,
      validityDays: 7,
    });
    const rewardAId = Number(rewardA.body!.id);

    const exA = await exchangeRewardApi(ctx, tenantA.engineKey, rewardAId, "ex-r07-a", {
      customerId: cA1.id,
    });
    assert.equal(exA.status, 201);
    const voucherA = exA.body!.redemption.voucher as Record<string, unknown>;

    // Tenant B cannot read or validate or redeem Tenant A's reward/voucher
    const bGetReward = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/rewards/${rewardAId}`,
      { method: "GET", headers: { authorization: `Bearer ${tenantB.ownerToken}` } },
    );
    assert.equal(bGetReward.status, 404);

    const bValidate = await apiRequest(ctx.baseUrl, "/api/engine/v1/vouchers/validate", {
      method: "POST",
      headers: { "x-api-key": tenantB.engineKey },
      body: { code: voucherA.code },
    });
    assert.equal(bValidate.status, 404);

    // cA2's voucher list does not include cA1's voucher
    const cA2Vouchers = await apiRequest<{ items: unknown[] }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${cA2.id}/vouchers`,
      { method: "GET", headers: { "x-api-key": tenantA.engineKey } },
    );
    assert.equal(cA2Vouchers.status, 200);
    assert.equal(cA2Vouchers.body!.items.length, 0);
  });

  it("R18: editing reward after exchange does not alter existing redemption or voucher snapshots", async () => {
    const { ownerToken, engineKey } = await setupRewardsTenant(ctx, "r18");
    const customer = await createCustomer(ctx, engineKey, "cust-r18");
    await earnPointsForCustomer(ctx, engineKey, customer.id, "500", "test:r18:earn");

    const rewardRes = await createRewardApi(ctx, ownerToken, {
      name: "Original Name",
      pointCost: "100",
      type: "PERCENTAGE",
      value: "10",
      minOrderAmount: 50000,
      maxDiscountAmount: 20000,
      validityDays: 7,
    });
    const rewardId = Number(rewardRes.body!.id);

    const ex = await exchangeRewardApi(ctx, engineKey, rewardId, "ex-r18-1", {
      customerId: customer.id,
    });
    assert.equal(ex.status, 201);
    const voucherId = Number((ex.body!.redemption.voucher as Record<string, unknown>).id);

    const patchRes = await apiRequest(ctx.baseUrl, `/api/merchant/loyalty/rewards/${rewardId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: {
        name: "Updated Name",
        pointCost: "250",
        value: "25",
        minOrderAmount: 100000,
        maxDiscountAmount: 80000,
      },
    });
    assert.equal(patchRes.status, 200);

    const validateRes = await apiRequest<{ valid: boolean; voucher: Record<string, unknown> }>(
      ctx.baseUrl,
      "/api/engine/v1/vouchers/validate",
      {
        method: "POST",
        headers: { "x-api-key": engineKey },
        body: { voucherId },
      },
    );
    assert.equal(validateRes.status, 200);
    assert.equal(validateRes.body!.voucher.value, "10");
    assert.equal(validateRes.body!.voucher.minOrderAmount, "50000");
    assert.equal(validateRes.body!.voucher.maxDiscountAmount, "20000");
  });
});
