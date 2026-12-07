import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import { HttpError } from "../../../../apps/backend/src/lib/http-error.js";
import {
  apiRequest,
  startIntegrationTestContext,
  type TestContext,
} from "../helpers/test-server.js";
import {
  assertWalletInvariants,
  identifyCustomer,
  setupStandardTenant,
} from "./helpers.js";

describe("Phase 3 Point Engine — Reversal & Debt (T09-T21, T50)", () => {
  let ctx: TestContext;
  let pointEngineService: (typeof import("../../../../apps/backend/src/modules/loyalty/points/points.service.js"))["pointEngineService"];

  before(async () => {
    ctx = await startIntegrationTestContext();
    const svcMod = await import("../../../../apps/backend/src/modules/loyalty/points/points.service.js");
    pointEngineService = svcMod.pointEngineService;
  });

  beforeEach(async () => {
    await ctx.resetDatabase();
  });

  after(async () => {
    await ctx.close();
  });

  it("T09-T14: Reverse EARN clawback, debt repayment, expired exclusion, other live lots, debt restoration", async () => {
    const { merchant, fullKey } = await setupStandardTenant(ctx, "t09");
    const actor = { type: "API_KEY" as const, id: fullKey.id };

    const c1 = await identifyCustomer(ctx, fullKey.plainKey, "c-t09");
    const t0 = new Date("2026-12-01T00:00:00.000Z");
    const earn1 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c1.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: null,
        source: "pos",
        referenceId: "e1",
        idempotencyKey: "pos:t09-e1:earn",
        actor,
      },
      { now: () => t0 },
    );
    await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c1.id,
        amount: FixedDecimal.parse("80"),
        source: "pos",
        referenceId: "b1",
        idempotencyKey: "pos:t09-b1:burn",
        actor,
      },
      { now: () => t0 },
    );
    const rev1 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c1.id,
        originalLedgerId: earn1.ledgerId,
        source: "pos",
        referenceId: "r1",
        idempotencyKey: "pos:t09-r1:reverse",
        reason: "Order refund",
        actor,
      },
      { now: () => t0 },
    );
    assert.equal(rev1.amount, "-100");
    assert.equal(rev1.balanceAfter, "-80");
    assert.equal(rev1.metadata.debtCreated, "80");

    await assert.rejects(
      () =>
        pointEngineService.burn(
          {
            merchantId: merchant.id,
            customerId: c1.id,
            amount: FixedDecimal.parse("1"),
            source: "pos",
            referenceId: "b-neg",
            idempotencyKey: "pos:t09-bneg:burn",
            actor,
          },
          { now: () => t0 },
        ),
      (err: unknown) => err instanceof HttpError && err.statusCode === 409,
    );

    const earnDebt1 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c1.id,
        amount: FixedDecimal.parse("50"),
        expiresAt: null,
        source: "pos",
        referenceId: "ed1",
        idempotencyKey: "pos:t10-ed1:earn",
        actor,
      },
      { now: () => t0 },
    );
    assert.equal(earnDebt1.balanceAfter, "-30");
    assert.equal(earnDebt1.metadata.debtApplied, "50");
    const lotEd1 = await ctx.prisma.pointLot.findUniqueOrThrow({ where: { earnLedgerId: earnDebt1.ledgerId } });
    assert.equal(FixedDecimal.parse(lotEd1.remainingAmount.toString()).toString(), "0");

    const earnDebt2 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c1.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: null,
        source: "pos",
        referenceId: "ed2",
        idempotencyKey: "pos:t10-ed2:earn",
        actor,
      },
      { now: () => t0 },
    );
    assert.equal(earnDebt2.balanceAfter, "70");
    assert.equal(earnDebt2.metadata.debtApplied, "30");
    const lotEd2 = await ctx.prisma.pointLot.findUniqueOrThrow({ where: { earnLedgerId: earnDebt2.ledgerId } });
    assert.equal(FixedDecimal.parse(lotEd2.remainingAmount.toString()).toString(), "70");

    const revEd2 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c1.id,
        originalLedgerId: earnDebt2.ledgerId,
        source: "pos",
        referenceId: "red2",
        idempotencyKey: "pos:t14-red2:reverse",
        reason: "Refund debt-paying earn",
        actor,
      },
      { now: () => t0 },
    );
    assert.equal(revEd2.amount, "-100");
    assert.equal(revEd2.balanceAfter, "-30");
    assert.equal(revEd2.metadata.debtCreated, "30");
    await assertWalletInvariants(ctx, earn1.walletId, t0);

    const c2 = await identifyCustomer(ctx, fullKey.plainKey, "c-t11");
    const expTime = new Date("2026-12-10T00:00:00.000Z");
    const eT11 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c2.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: expTime,
        source: "pos",
        referenceId: "e11",
        idempotencyKey: "pos:t11-e:earn",
        actor,
      },
      { now: () => t0 },
    );
    const revT11 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c2.id,
        originalLedgerId: eT11.ledgerId,
        source: "pos",
        referenceId: "r11",
        idempotencyKey: "pos:t11-r:reverse",
        reason: "Late refund after expiry",
        actor,
      },
      { now: () => expTime },
    );
    assert.equal(revT11.amount, "0");
    assert.equal(revT11.balanceAfter, "0");
    assert.equal(revT11.metadata.expiredExcluded, "100");
    assert.equal(revT11.metadata.actualAmount, "0");
    await assertWalletInvariants(ctx, eT11.walletId, expTime);

    const c3 = await identifyCustomer(ctx, fullKey.plainKey, "c-t12");
    const eT12 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c3.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: expTime,
        source: "pos",
        referenceId: "e12",
        idempotencyKey: "pos:t12-e:earn",
        actor,
      },
      { now: () => t0 },
    );
    await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c3.id,
        amount: FixedDecimal.parse("40"),
        source: "pos",
        referenceId: "b12",
        idempotencyKey: "pos:t12-b:burn",
        actor,
      },
      { now: () => t0 },
    );
    const revT12 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c3.id,
        originalLedgerId: eT12.ledgerId,
        source: "pos",
        referenceId: "r12",
        idempotencyKey: "pos:t12-r:reverse",
        reason: "Refund after partial burn & expiry",
        actor,
      },
      { now: () => expTime },
    );
    assert.equal(revT12.amount, "-40");
    assert.equal(revT12.balanceAfter, "-40");
    assert.equal(revT12.metadata.expiredExcluded, "60");
    assert.equal(revT12.metadata.actualAmount, "40");
    await assertWalletInvariants(ctx, eT12.walletId, expTime);

    const c4 = await identifyCustomer(ctx, fullKey.plainKey, "c-t13");
    const eOther = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c4.id,
        amount: FixedDecimal.parse("30"),
        expiresAt: null,
        source: "pos",
        referenceId: "e13-1",
        idempotencyKey: "pos:t13-e1:earn",
        actor,
      },
      { now: () => new Date("2026-12-01T00:00:00.000Z") },
    );
    const eTarget = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c4.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: null,
        source: "pos",
        referenceId: "e13-2",
        idempotencyKey: "pos:t13-e2:earn",
        actor,
      },
      { now: () => new Date("2026-12-02T00:00:00.000Z") },
    );
    await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c4.id,
        amount: FixedDecimal.parse("80"),
        source: "pos",
        referenceId: "b13",
        idempotencyKey: "pos:t13-b:burn",
        actor,
      },
      { now: () => new Date("2026-12-03T00:00:00.000Z") },
    );
    const eThird = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c4.id,
        amount: FixedDecimal.parse("20"),
        expiresAt: null,
        source: "pos",
        referenceId: "e13-3",
        idempotencyKey: "pos:t13-e3:earn",
        actor,
      },
      { now: () => new Date("2026-12-04T00:00:00.000Z") },
    );
    const targetLot = await ctx.prisma.pointLot.findUniqueOrThrow({ where: { earnLedgerId: eTarget.ledgerId } });
    const thirdLot = await ctx.prisma.pointLot.findUniqueOrThrow({ where: { earnLedgerId: eThird.ledgerId } });
    const revT13 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c4.id,
        originalLedgerId: eTarget.ledgerId,
        source: "pos",
        referenceId: "r13",
        idempotencyKey: "pos:t13-r:reverse",
        reason: "Clawback with other lots",
        actor,
      },
      { now: () => new Date("2026-12-05T00:00:00.000Z") },
    );
    assert.equal(revT13.balanceAfter, "-30");
    assert.equal(revT13.metadata.debtCreated, "30");
    assert.deepEqual(revT13.metadata.allocations, [
      { lotId: targetLot.id, amount: "50" },
      { lotId: thirdLot.id, amount: "20" },
    ]);
    assert.ok(eOther.ledgerId > 0);
    await assertWalletInvariants(ctx, eTarget.walletId, new Date("2026-12-05T00:00:00.000Z"));
  });

  it("T15-T21, T50: Reverse BURN (active, partial expired, all expired, debt, T19, T50, duplicate, unsupported)", async () => {
    const { merchant, fullKey, ownerToken } = await setupStandardTenant(ctx, "t15");
    const actor = { type: "API_KEY" as const, id: fullKey.id };
    const t0 = new Date("2026-12-01T00:00:00.000Z");

    const c15 = await identifyCustomer(ctx, fullKey.plainKey, "c-t15");
    const expA = new Date("2027-06-01T00:00:00.000Z");
    const expB = new Date("2027-12-01T00:00:00.000Z");
    const e1 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c15.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: expA,
        source: "pos",
        referenceId: "e15-1",
        idempotencyKey: "pos:t15-e1:earn",
        actor,
      },
      { now: () => t0 },
    );
    const e2 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c15.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: expB,
        source: "pos",
        referenceId: "e15-2",
        idempotencyKey: "pos:t15-e2:earn",
        actor,
      },
      { now: () => new Date("2026-12-02T00:00:00.000Z") },
    );
    const b15 = await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c15.id,
        amount: FixedDecimal.parse("150"),
        source: "pos",
        referenceId: "b15",
        idempotencyKey: "pos:t15-b:burn",
        actor,
      },
      { now: () => new Date("2026-12-03T00:00:00.000Z") },
    );
    const rev15 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c15.id,
        originalLedgerId: b15.ledgerId,
        source: "pos",
        referenceId: "r15",
        idempotencyKey: "pos:t15-r:reverse",
        reason: "Cancel redemption",
        actor,
      },
      { now: () => new Date("2026-12-04T00:00:00.000Z") },
    );
    assert.equal(rev15.amount, "150");
    assert.equal(rev15.balanceAfter, "200");
    const lots15 = await ctx.prisma.pointLot.findMany({
      where: { walletId: e1.walletId },
      orderBy: { id: "asc" },
    });
    assert.equal(lots15.length, 2);
    assert.equal(FixedDecimal.parse(lots15[0]!.remainingAmount.toString()).toString(), "100");
    assert.equal(lots15[0]!.expiresAt?.toISOString(), expA.toISOString());
    assert.equal(FixedDecimal.parse(lots15[1]!.remainingAmount.toString()).toString(), "100");
    assert.equal(lots15[1]!.expiresAt?.toISOString(), expB.toISOString());
    assert.ok(e2.ledgerId > 0);

    await assert.rejects(
      () =>
        pointEngineService.reverse(
          {
            merchantId: merchant.id,
            customerId: c15.id,
            originalLedgerId: b15.ledgerId,
            source: "pos",
            referenceId: "r15-dup",
            idempotencyKey: "pos:t15-r2:reverse",
            reason: "Duplicate reversal",
            actor,
          },
          { now: () => new Date("2026-12-04T00:00:00.000Z") },
        ),
      (err: unknown) => err instanceof HttpError && err.statusCode === 409 && err.code === "ALREADY_REVERSED",
    );

    await assert.rejects(
      () =>
        pointEngineService.reverse(
          {
            merchantId: merchant.id,
            customerId: c15.id,
            originalLedgerId: rev15.ledgerId,
            source: "pos",
            referenceId: "r-rev",
            idempotencyKey: "pos:t21-rev:reverse",
            reason: "Reverse a reversal",
            actor,
          },
          { now: () => new Date("2026-12-04T00:00:00.000Z") },
        ),
      (err: unknown) => err instanceof HttpError && err.statusCode === 400 && err.code === "REVERSAL_NOT_SUPPORTED",
    );

    const adjRes = await apiRequest<{ ledgerId: number }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${c15.id}/points/adjust`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "idempotency-key": "admin:t21-adj:adjust",
        },
        body: { amount: "10", reason: "Bonus", expiresAt: null },
      },
    );
    assert.equal(adjRes.status, 201);
    const revAdjHttp = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${c15.id}/points/reverse`,
      {
        method: "POST",
        headers: {
          "x-api-key": fullKey.plainKey,
          "idempotency-key": "pos:t21-adj-rev:reverse",
        },
        body: { originalLedgerId: adjRes.body!.ledgerId, source: "pos", referenceId: "r-adj" },
      },
    );
    assert.equal(revAdjHttp.status, 400);
    assert.equal(revAdjHttp.body!.error, "REVERSAL_NOT_SUPPORTED");

    const partialHttp = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${c15.id}/points/reverse`,
      {
        method: "POST",
        headers: {
          "x-api-key": fullKey.plainKey,
          "idempotency-key": "pos:t21-partial:reverse",
        },
        body: { originalLedgerId: e1.ledgerId, amount: "10", source: "pos", referenceId: "r-part" },
      },
    );
    assert.equal(partialHttp.status, 400);

    const c16 = await identifyCustomer(ctx, fullKey.plainKey, "c-t16");
    const tExp1 = new Date("2026-12-10T00:00:00.000Z");
    const tExp2 = new Date("2027-12-10T00:00:00.000Z");
    await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c16.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: tExp1,
        source: "pos",
        referenceId: "e16-1",
        idempotencyKey: "pos:t16-e1:earn",
        actor,
      },
      { now: () => t0 },
    );
    const e16Live = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c16.id,
        amount: FixedDecimal.parse("50"),
        expiresAt: tExp2,
        source: "pos",
        referenceId: "e16-2",
        idempotencyKey: "pos:t16-e2:earn",
        actor,
      },
      { now: () => new Date("2026-12-02T00:00:00.000Z") },
    );
    const b16 = await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c16.id,
        amount: FixedDecimal.parse("150"),
        source: "pos",
        referenceId: "b16",
        idempotencyKey: "pos:t16-b:burn",
        actor,
      },
      { now: () => new Date("2026-12-03T00:00:00.000Z") },
    );
    const eDebt = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c16.id,
        amount: FixedDecimal.parse("20"),
        expiresAt: null,
        source: "pos",
        referenceId: "e16-d",
        idempotencyKey: "pos:t16-ed:earn",
        actor,
      },
      { now: () => new Date("2026-12-04T00:00:00.000Z") },
    );
    await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c16.id,
        amount: FixedDecimal.parse("20"),
        source: "pos",
        referenceId: "b16-d",
        idempotencyKey: "pos:t16-bd:burn",
        actor,
      },
      { now: () => new Date("2026-12-04T00:00:00.000Z") },
    );
    await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c16.id,
        originalLedgerId: eDebt.ledgerId,
        source: "pos",
        referenceId: "r16-d",
        idempotencyKey: "pos:t16-rd:reverse",
        reason: "Create -20 debt",
        actor,
      },
      { now: () => new Date("2026-12-04T00:00:00.000Z") },
    );

    const rev16 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c16.id,
        originalLedgerId: b16.ledgerId,
        source: "pos",
        referenceId: "r16",
        idempotencyKey: "pos:t16-r:reverse",
        reason: "Reverse burn with expired & debt",
        actor,
      },
      { now: () => tExp1 },
    );
    assert.equal(rev16.amount, "50");
    assert.equal(rev16.balanceAfter, "30");
    assert.equal(rev16.metadata.requestedAmount, "150");
    assert.equal(rev16.metadata.actualAmount, "50");
    assert.equal(rev16.metadata.expiredExcluded, "100");
    assert.equal(rev16.metadata.debtApplied, "20");
    const liveLot16 = await ctx.prisma.pointLot.findUniqueOrThrow({ where: { earnLedgerId: e16Live.ledgerId } });
    assert.equal(FixedDecimal.parse(liveLot16.remainingAmount.toString()).toString(), "30");
    await assertWalletInvariants(ctx, b16.walletId, tExp1);

    const c17 = await identifyCustomer(ctx, fullKey.plainKey, "c-t17");
    await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c17.id,
        amount: FixedDecimal.parse("60"),
        expiresAt: tExp1,
        source: "pos",
        referenceId: "e17",
        idempotencyKey: "pos:t17-e:earn",
        actor,
      },
      { now: () => t0 },
    );
    const b17 = await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c17.id,
        amount: FixedDecimal.parse("60"),
        source: "pos",
        referenceId: "b17",
        idempotencyKey: "pos:t17-b:burn",
        actor,
      },
      { now: () => t0 },
    );
    const rev17 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c17.id,
        originalLedgerId: b17.ledgerId,
        source: "pos",
        referenceId: "r17",
        idempotencyKey: "pos:t17-r:reverse",
        reason: "All expired",
        actor,
      },
      { now: () => tExp1 },
    );
    assert.equal(rev17.amount, "0");
    assert.equal(rev17.balanceAfter, "0");
    assert.equal(rev17.reversalOfId, b17.ledgerId);
    assert.equal(rev17.metadata.expiredExcluded, "60");
    await assertWalletInvariants(ctx, b17.walletId, tExp1);

    const c19 = await identifyCustomer(ctx, fullKey.plainKey, "c-t19");
    const e19 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c19.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: tExp2,
        source: "pos",
        referenceId: "e19",
        idempotencyKey: "pos:t19-e:earn",
        actor,
      },
      { now: () => t0 },
    );
    const b19 = await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c19.id,
        amount: FixedDecimal.parse("80"),
        source: "pos",
        referenceId: "b19",
        idempotencyKey: "pos:t19-b:burn",
        actor,
      },
      { now: () => t0 },
    );
    const revE19 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c19.id,
        originalLedgerId: e19.ledgerId,
        source: "pos",
        referenceId: "re19",
        idempotencyKey: "pos:t19-re:reverse",
        reason: "Reverse earn first",
        actor,
      },
      { now: () => t0 },
    );
    assert.equal(revE19.balanceAfter, "-80");
    const revB19 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c19.id,
        originalLedgerId: b19.ledgerId,
        source: "pos",
        referenceId: "rb19",
        idempotencyKey: "pos:t19-rb:reverse",
        reason: "Reverse burn while lot still live",
        actor,
      },
      { now: () => t0 },
    );
    assert.equal(revB19.amount, "80");
    assert.equal(revB19.balanceAfter, "0");
    assert.equal(revB19.metadata.debtApplied, "80");
    const lot19 = await ctx.prisma.pointLot.findUniqueOrThrow({ where: { earnLedgerId: e19.ledgerId } });
    assert.equal(FixedDecimal.parse(lot19.remainingAmount.toString()).toString(), "0");
    await assertWalletInvariants(ctx, e19.walletId, t0);

    const c50 = await identifyCustomer(ctx, fullKey.plainKey, "c-t50");
    const e50 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: c50.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: tExp1,
        source: "pos",
        referenceId: "e50",
        idempotencyKey: "pos:t50-e:earn",
        actor,
      },
      { now: () => t0 },
    );
    const b50 = await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: c50.id,
        amount: FixedDecimal.parse("80"),
        source: "pos",
        referenceId: "b50",
        idempotencyKey: "pos:t50-b:burn",
        actor,
      },
      { now: () => t0 },
    );
    await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c50.id,
        originalLedgerId: e50.ledgerId,
        source: "pos",
        referenceId: "re50",
        idempotencyKey: "pos:t50-re:reverse",
        reason: "Clawback before expiry",
        actor,
      },
      { now: () => t0 },
    );
    const revB50 = await pointEngineService.reverse(
      {
        merchantId: merchant.id,
        customerId: c50.id,
        originalLedgerId: b50.ledgerId,
        source: "pos",
        referenceId: "rb50",
        idempotencyKey: "pos:t50-rb:reverse",
        reason: "Cancel burn after expiry while in debt",
        actor,
      },
      { now: () => tExp1 },
    );
    assert.equal(revB50.amount, "0");
    assert.equal(revB50.balanceAfter, "-80");
    assert.equal(revB50.metadata.expiredExcluded, "80");
    assert.equal(revB50.metadata.debtApplied, "0");
    await assertWalletInvariants(ctx, e50.walletId, tExp1);
  });
});
