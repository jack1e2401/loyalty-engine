import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import { HttpError } from "../../../../apps/backend/src/lib/http-error.js";
import {
  apiRequest,
  startIntegrationTestContext,
  type TestContext,
} from "../helpers/test-server.js";
import { assertWalletInvariants, setupStandardTenant } from "./helpers.js";

describe("Phase 3 Point Engine — Hybrid Expiration & Queries (T25-T28, T41-T42)", () => {
  let ctx: TestContext;
  let pointEngineService: (typeof import("../../../../apps/backend/src/modules/loyalty/points/points.service.js"))["pointEngineService"];
  let PointExpiryScheduler: (typeof import("../../../../apps/backend/src/modules/loyalty/points/points.scheduler.js"))["PointExpiryScheduler"];

  before(async () => {
    ctx = await startIntegrationTestContext();
    const [svcMod, schedMod] = await Promise.all([
      import("../../../../apps/backend/src/modules/loyalty/points/points.service.js"),
      import("../../../../apps/backend/src/modules/loyalty/points/points.scheduler.js"),
    ]);
    pointEngineService = svcMod.pointEngineService;
    PointExpiryScheduler = schedMod.PointExpiryScheduler;
  });

  beforeEach(async () => {
    await ctx.resetDatabase();
  });

  after(async () => {
    await ctx.close();
  });

  it("T25-T28, T41, T42: Hybrid expiration boundary, GET before scheduler, concurrent scheduler vs burn, pagination & reconciliation", async () => {
    const { merchant, fullKey, customer } = await setupStandardTenant(ctx, "t25");
    const actor = { type: "API_KEY" as const, id: fullKey.id };
    const t0 = new Date("2026-12-01T00:00:00.000Z");
    const tBoundary = new Date("2026-12-10T12:00:00.000Z");
    const tFuture = new Date("2027-12-10T12:00:00.000Z");

    const eDue = await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: customer.id,
        amount: FixedDecimal.parse("200"),
        expiresAt: tBoundary,
        source: "pos",
        referenceId: "e-due",
        idempotencyKey: "pos:t25-due:earn",
        actor,
      },
      { now: () => t0 },
    );
    await pointEngineService.earn(
      {
        merchantId: merchant.id,
        customerId: customer.id,
        amount: FixedDecimal.parse("300"),
        expiresAt: tFuture,
        source: "pos",
        referenceId: "e-live",
        idempotencyKey: "pos:t25-live:earn",
        actor,
      },
      { now: () => t0 },
    );

    const bal = await pointEngineService.getBalance(merchant.id, customer.id, { now: () => tBoundary });
    assert.equal(bal.rawBalance, "500");
    assert.equal(bal.expiredUnsweptAmount, "200");
    assert.equal(bal.netBalance, "300");
    assert.equal(bal.availableBalance, "300");
    assert.equal(bal.debtAmount, "0");

    await assert.rejects(
      () =>
        pointEngineService.burn(
          {
            merchantId: merchant.id,
            customerId: customer.id,
            amount: FixedDecimal.parse("350"),
            source: "pos",
            referenceId: "b-over",
            idempotencyKey: "pos:t26-over:burn",
            actor,
          },
          { now: () => tBoundary },
        ),
      (err: unknown) => err instanceof HttpError && err.statusCode === 409 && err.code === "INSUFFICIENT_POINTS",
    );

    const sched1 = new PointExpiryScheduler({
      enabled: false,
      intervalMs: 60_000,
      batchSize: 100,
      hooks: { now: () => tBoundary },
    });
    const sched2 = new PointExpiryScheduler({
      enabled: false,
      intervalMs: 60_000,
      batchSize: 100,
      hooks: { now: () => tBoundary },
    });

    const [s1, s2, burnResult] = await Promise.all([
      sched1.runOnce(),
      sched2.runOnce(),
      pointEngineService.burn(
        {
          merchantId: merchant.id,
          customerId: customer.id,
          amount: FixedDecimal.parse("250"),
          source: "pos",
          referenceId: "b-race",
          idempotencyKey: "pos:t27-burn:burn",
          actor,
        },
        { now: () => tBoundary },
      ),
    ]);
    assert.ok(s1.walletsProcessed >= 0 && s2.walletsProcessed >= 0);
    assert.equal(burnResult.balanceAfter, "50");

    const expireLedgers = await ctx.prisma.pointLedger.findMany({
      where: { walletId: eDue.walletId, type: "EXPIRE" },
    });
    assert.equal(expireLedgers.length, 1);
    assert.equal(FixedDecimal.parse(expireLedgers[0]!.amount.toString()).toString(), "-200");

    // T41: Ledger pagination & Lots filter
    const ledgerPage1 = await apiRequest<{
      entries: Array<{ id: number; type: string; amount: string }>;
      pagination: { total: number; totalPages: number; page: number; limit: number };
    }>(ctx.baseUrl, `/api/engine/v1/customers/${customer.id}/points/ledger?page=1&limit=2`, {
      headers: { "x-api-key": fullKey.plainKey },
    });
    assert.equal(ledgerPage1.status, 200);
    assert.equal(ledgerPage1.body!.entries.length, 2);
    assert.equal(ledgerPage1.body!.pagination.total, 4);
    assert.equal(ledgerPage1.body!.pagination.totalPages, 2);

    const lotsActive = await apiRequest<{
      lots: Array<{ status: string; spendableAmount: string }>;
    }>(ctx.baseUrl, `/api/engine/v1/customers/${customer.id}/points/lots?status=ACTIVE`, {
      headers: { "x-api-key": fullKey.plainKey },
    });
    assert.equal(lotsActive.status, 200);
    assert.equal(lotsActive.body!.lots.length, 1);
    assert.equal(lotsActive.body!.lots[0]!.status, "ACTIVE");
    assert.equal(lotsActive.body!.lots[0]!.spendableAmount, "50");

    await assertWalletInvariants(ctx, eDue.walletId, tBoundary);
  });
});
