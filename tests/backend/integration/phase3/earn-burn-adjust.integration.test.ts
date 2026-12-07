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
  configureProgram,
  identifyCustomer,
  login,
  setupStandardTenant,
} from "./helpers.js";

describe("Phase 3 Point Engine — Earn, Burn & Adjust (T01-T08, T22-T24, T47-T49)", () => {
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

  it("T01-T05, T47, T48: Lazy wallet, exact DECIMAL(38,12), strict validation, NEVER/ROLLING snapshot, absent wallet debit", async () => {
    const { merchant, ownerToken, fullKey, customer } = await setupStandardTenant(ctx, "t01");

    // T01: Valid customer, no wallet -> GET balance returns 0, no wallet created
    const bal0 = await apiRequest<{
      customerId: number;
      walletId: number | null;
      netBalance: string;
      availableBalance: string;
      debtAmount: string;
    }>(ctx.baseUrl, `/api/engine/v1/customers/${customer.id}/points/balance`, {
      headers: { "x-api-key": fullKey.plainKey },
    });
    assert.equal(bal0.status, 200);
    assert.equal(bal0.body!.walletId, null);
    assert.equal(bal0.body!.availableBalance, "0");
    assert.equal(bal0.body!.netBalance, "0");
    assert.equal(bal0.body!.debtAmount, "0");
    assert.equal(await ctx.prisma.pointWallet.count({ where: { customerId: customer.id } }), 0);

    // T48: Wallet absent + failed debit -> 409 INSUFFICIENT_POINTS, no wallet created
    const failBurn = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer.id}/points/burn`,
      {
        method: "POST",
        headers: {
          "x-api-key": fullKey.plainKey,
          "idempotency-key": "pos:burn-absent:burn",
        },
        body: { amount: "10", source: "pos", referenceId: "b-1" },
      },
    );
    assert.equal(failBurn.status, 409);
    assert.equal(failBurn.body!.error, "INSUFFICIENT_POINTS");
    assert.equal(await ctx.prisma.pointWallet.count({ where: { customerId: customer.id } }), 0);

    // T03: Reject zero, negative, scale > 12, overflow, JSON number, scientific notation
    for (const badAmount of ["0", "-5", "12.1234567890123", "100000000000000000000000000", 10, "1e5"]) {
      const r = await apiRequest<{ error: string }>(
        ctx.baseUrl,
        `/api/engine/v1/customers/${customer.id}/points/earn`,
        {
          method: "POST",
          headers: {
            "x-api-key": fullKey.plainKey,
            "idempotency-key": "pos:bad-amt:earn",
          },
          body: { amount: badAmount, expiresAt: null, source: "pos", referenceId: "bad-1" },
        },
      );
      assert.equal(r.status, 400);
      assert.equal(r.body!.error, "INVALID_POINT_AMOUNT");
    }

    // T47: Invalid customer / malformed Business Key -> reject, no writes
    const badKeyRes = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer.id}/points/earn`,
      {
        method: "POST",
        headers: { "x-api-key": fullKey.plainKey, "idempotency-key": "bad-key" },
        body: { amount: "10", expiresAt: null, source: "pos", referenceId: "r1" },
      },
    );
    assert.equal(badKeyRes.status, 400);
    assert.equal(badKeyRes.body!.error, "INVALID_IDEMPOTENCY_KEY");

    const badCustRes = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/999999/points/balance`,
      { headers: { "x-api-key": fullKey.plainKey } },
    );
    assert.equal(badCustRes.status, 404);
    assert.equal(await ctx.prisma.pointWallet.count(), 0);

    // T02 & T04: Earn exact 12.123456789012 with NEVER (expiresAt: null)
    const earnNever = await apiRequest<{
      ledgerId: number;
      walletId: number;
      amount: string;
      balanceAfter: string;
    }>(ctx.baseUrl, `/api/engine/v1/customers/${customer.id}/points/earn`, {
      method: "POST",
      headers: {
        "x-api-key": fullKey.plainKey,
        "idempotency-key": "pos:ord-t02:earn",
      },
      body: {
        amount: "12.123456789012",
        expiresAt: null,
        source: "pos",
        referenceId: "ord-t02",
      },
    });
    assert.equal(earnNever.status, 201);
    assert.equal(earnNever.body!.amount, "12.123456789012");
    assert.equal(earnNever.body!.balanceAfter, "12.123456789012");

    const lot1 = await ctx.prisma.pointLot.findUniqueOrThrow({
      where: { earnLedgerId: earnNever.body!.ledgerId },
    });
    assert.equal(lot1.expiresAt, null);
    assert.equal(FixedDecimal.parse(lot1.originalAmount.toString()).toString(), "12.123456789012");

    // T05: Earn ROLLING with resolved expiry; policy change does not retroactively alter lot
    await configureProgram(ctx, ownerToken, { mode: "ROLLING", expiryDays: 30 });
    const snapshotExpiry = "2028-01-01T00:00:00.000Z";
    const earnRolling = await apiRequest<{ ledgerId: number }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${customer.id}/points/earn`,
      {
        method: "POST",
        headers: {
          "x-api-key": fullKey.plainKey,
          "idempotency-key": "pos:ord-t05:earn",
        },
        body: {
          amount: "50",
          expiresAt: snapshotExpiry,
          source: "pos",
          referenceId: "ord-t05",
        },
      },
    );
    assert.equal(earnRolling.status, 201);

    await configureProgram(ctx, ownerToken, { mode: "ROLLING", expiryDays: 7 });
    const lot2 = await ctx.prisma.pointLot.findUniqueOrThrow({
      where: { earnLedgerId: earnRolling.body!.ledgerId },
    });
    assert.equal(lot2.expiresAt?.toISOString(), snapshotExpiry);
    await assertWalletInvariants(ctx, earnNever.body!.walletId);
    assert.ok(merchant.id > 0);
  });

  it("T06-T08: FIFO consumption (not FEFO, tie-break by id) and insufficient/negative burn rejection", async () => {
    const { merchant, customer } = await setupStandardTenant(ctx, "t06");
    const actor = { type: "API_KEY" as const, id: 1 };

    const t1 = new Date("2026-12-01T00:00:00.000Z");
    const t2 = new Date("2026-12-02T00:00:00.000Z");
    const e1 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: customer.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: new Date("2028-01-01T00:00:00.000Z"),
        source: "pos",
        referenceId: "e1",
        idempotencyKey: "pos:e1:earn",
        actor,
      },
      { now: () => t1 },
    );
    const e2 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: customer.id,
        amount: FixedDecimal.parse("100"),
        expiresAt: new Date("2027-06-01T00:00:00.000Z"),
        source: "pos",
        referenceId: "e2",
        idempotencyKey: "pos:e2:earn",
        actor,
      },
      { now: () => t2 },
    );
    const e3 = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: customer.id,
        amount: FixedDecimal.parse("25"),
        expiresAt: new Date("2027-01-01T00:00:00.000Z"),
        source: "pos",
        referenceId: "e3",
        idempotencyKey: "pos:e3:earn",
        actor,
      },
      { now: () => t2 },
    );

    const lotsBefore = await ctx.prisma.pointLot.findMany({
      where: { walletId: e1.walletId },
      orderBy: [{ earnedAt: "asc" }, { id: "asc" }],
    });
    assert.equal(lotsBefore.length, 3);
    assert.equal(lotsBefore[0]!.earnLedgerId, e1.ledgerId);
    assert.equal(lotsBefore[1]!.earnLedgerId, e2.ledgerId);
    assert.equal(lotsBefore[2]!.earnLedgerId, e3.ledgerId);

    const burnRes = await pointEngineService.burn(
      {
        merchantId: merchant.id,
        customerId: customer.id,
        amount: FixedDecimal.parse("150"),
        source: "pos",
        referenceId: "b1",
        idempotencyKey: "pos:b1:burn",
        actor,
      },
      { now: () => new Date("2026-12-03T00:00:00.000Z") },
    );
    assert.equal(burnRes.balanceAfter, "75");
    assert.deepEqual(burnRes.metadata.allocations, [
      { lotId: lotsBefore[0]!.id, amount: "100" },
      { lotId: lotsBefore[1]!.id, amount: "50" },
    ]);

    await assert.rejects(
      () =>
        pointEngineService.burn(
          {
            merchantId: merchant.id,
            customerId: customer.id,
            amount: FixedDecimal.parse("76"),
            source: "pos",
            referenceId: "b2",
            idempotencyKey: "pos:b2:burn",
            actor,
          },
          { now: () => new Date("2026-12-03T00:00:00.000Z") },
        ),
      (err: unknown) => err instanceof HttpError && err.statusCode === 409 && err.code === "INSUFFICIENT_POINTS",
    );

    await assertWalletInvariants(ctx, e1.walletId, new Date("2026-12-03T00:00:00.000Z"));
  });

  it("T22-T24, T49: Manual Adjustment (Owner-only RBAC, policy fallback expiry, negative FIFO, debt offset)", async () => {
    const { merchant, ownerToken, fullKey, customer } = await setupStandardTenant(ctx, "t22");

    const staffCreate = await apiRequest(ctx.baseUrl, "/api/merchant/users", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { email: "staff@t22.test", password: "StaffPassword123!", name: "Staff T22" },
    });
    assert.equal(staffCreate.status, 201);
    const staffToken = await login(ctx, "staff@t22.test", "StaffPassword123!");

    const staffBal = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer.id}/points/balance`,
      { headers: { authorization: `Bearer ${staffToken}` } },
    );
    assert.equal(staffBal.status, 200);

    const staffAdj = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer.id}/points/adjust`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${staffToken}`,
          "idempotency-key": "admin:staff-adj:adjust",
        },
        body: { amount: "10", reason: "Unauthorized", expiresAt: null },
      },
    );
    assert.equal(staffAdj.status, 403);
    assert.equal(staffAdj.body!.error, "FORBIDDEN");

    const noReason = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer.id}/points/adjust`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "idempotency-key": "admin:no-reason:adjust",
        },
        body: { amount: "10", expiresAt: null },
      },
    );
    assert.equal(noReason.status, 400);
    assert.equal(noReason.body!.error, "REASON_REQUIRED");

    const noPolicyAdj = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer.id}/points/adjust`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "idempotency-key": "admin:no-policy:adjust",
        },
        body: { amount: "50", reason: "Goodwill without policy" },
      },
    );
    assert.equal(noPolicyAdj.status, 409);
    assert.equal(noPolicyAdj.body!.error, "PROGRAM_NOT_CONFIGURED");

    await configureProgram(ctx, ownerToken, { mode: "ROLLING", expiryDays: 30 });
    const policyAdj = await apiRequest<{ ledgerId: number; walletId: number; balanceAfter: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer.id}/points/adjust`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "idempotency-key": "admin:policy-adj:adjust",
        },
        body: { amount: "100", reason: "Policy fallback goodwill" },
      },
    );
    assert.equal(policyAdj.status, 201);
    assert.equal(policyAdj.body!.balanceAfter, "100");
    const adjLot = await ctx.prisma.pointLot.findUniqueOrThrow({
      where: { earnLedgerId: policyAdj.body!.ledgerId },
    });
    assert.ok(adjLot.expiresAt !== null);

    const negOk = await apiRequest<{ balanceAfter: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer.id}/points/adjust`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "idempotency-key": "admin:neg-ok:adjust",
        },
        body: { amount: "-40", reason: "Correction" },
      },
    );
    assert.equal(negOk.status, 201);
    assert.equal(negOk.body!.balanceAfter, "60");

    const negTooMuch = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/merchant/loyalty/customers/${customer.id}/points/adjust`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "idempotency-key": "admin:neg-fail:adjust",
        },
        body: { amount: "-61", reason: "Over-deduction" },
      },
    );
    assert.equal(negTooMuch.status, 409);
    assert.equal(negTooMuch.body!.error, "INSUFFICIENT_POINTS");

    const c49 = await identifyCustomer(ctx, fullKey.plainKey, "c-t49");
    const actor = { type: "API_KEY" as const, id: fullKey.id };
    const e49 = await pointEngineService.earn({
      merchantId: merchant.id,
      customerId: c49.id,
      amount: FixedDecimal.parse("100"),
      expiresAt: null,
      source: "pos",
      referenceId: "e49",
      idempotencyKey: "pos:t49-e:earn",
      actor,
    });
    await pointEngineService.burn({
      merchantId: merchant.id,
      customerId: c49.id,
      amount: FixedDecimal.parse("80"),
      source: "pos",
      referenceId: "b49",
      idempotencyKey: "pos:t49-b:burn",
      actor,
    });
    await pointEngineService.reverse({
      merchantId: merchant.id,
      customerId: c49.id,
      originalLedgerId: e49.ledgerId,
      source: "pos",
      referenceId: "r49",
      idempotencyKey: "pos:t49-r:reverse",
      reason: "Create -80 debt",
      actor,
    });

    const adj49 = await apiRequest<{
      ledgerId: number;
      balanceAfter: string;
      metadata: { debtApplied: string };
    }>(ctx.baseUrl, `/api/merchant/loyalty/customers/${c49.id}/points/adjust`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "idempotency-key": "admin:t49-adj:adjust",
      },
      body: { amount: "110", reason: "Goodwill credit", expiresAt: null },
    });
    assert.equal(adj49.status, 201);
    assert.equal(adj49.body!.balanceAfter, "30");
    assert.equal(adj49.body!.metadata.debtApplied, "80");
    const lot49 = await ctx.prisma.pointLot.findUniqueOrThrow({
      where: { earnLedgerId: adj49.body!.ledgerId },
    });
    assert.equal(FixedDecimal.parse(lot49.remainingAmount.toString()).toString(), "30");
    await assertWalletInvariants(ctx, e49.walletId);
  });
});
