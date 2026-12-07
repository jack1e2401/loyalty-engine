import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createPool } from "mariadb";
import { API_KEY_SCOPE } from "../../../../apps/backend/src/lib/api-key-scopes.js";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import {
  apiRequest,
  startIntegrationTestContext,
  TEST_DATABASE_URL,
  type TestContext,
} from "../helpers/test-server.js";
import {
  assertWalletInvariants,
  createApiKey,
  identifyCustomer,
  setupStandardTenant,
} from "./helpers.js";

describe("Phase 3 Point Engine — Concurrency, Idempotency & Security (T29-T40, T43-T46)", () => {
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

  it("T29-T36, T43, T46: Idempotency replay, case-sensitivity, collisions, cross-merchant, concurrency races", async () => {
    const tenantA = await setupStandardTenant(ctx, "t29a");
    const tenantB = await setupStandardTenant(ctx, "t29b");
    const customerA2 = await identifyCustomer(ctx, tenantA.fullKey.plainKey, "cust-t29a-2");

    const first = await fetch(`${ctx.baseUrl}/api/engine/v1/customers/${tenantA.customer.id}/points/earn`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": tenantA.fullKey.plainKey,
        "idempotency-key": "pos:Order-Case-1:earn",
      },
      body: JSON.stringify({
        amount: "12.50",
        expiresAt: null,
        source: "pos",
        referenceId: "ord-1",
      }),
    });
    assert.equal(first.status, 201);
    const firstBody = (await first.json()) as { ledgerId: number; walletId: number; balanceAfter: string };
    assert.equal(firstBody.balanceAfter, "12.5");

    const later = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${tenantA.customer.id}/points/earn`,
      {
        method: "POST",
        headers: {
          "x-api-key": tenantA.fullKey.plainKey,
          "idempotency-key": "pos:order-case-1:earn",
        },
        body: { amount: "100", expiresAt: null, source: "pos", referenceId: "ord-2" },
      },
    );
    assert.equal(later.status, 201);

    const replay = await fetch(`${ctx.baseUrl}/api/engine/v1/customers/${tenantA.customer.id}/points/earn`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": tenantA.fullKey.plainKey,
        "idempotency-key": "pos:Order-Case-1:earn",
      },
      body: JSON.stringify({
        amount: "12.5",
        expiresAt: null,
        source: "pos",
        referenceId: "ord-1",
      }),
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get("idempotency-replayed"), "true");
    const replayBody = (await replay.json()) as { ledgerId: number; balanceAfter: string; replayed: boolean };
    assert.equal(replayBody.ledgerId, firstBody.ledgerId);
    assert.equal(replayBody.balanceAfter, "12.5");
    assert.equal(replayBody.replayed, true);

    const conflictAmt = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${tenantA.customer.id}/points/earn`,
      {
        method: "POST",
        headers: {
          "x-api-key": tenantA.fullKey.plainKey,
          "idempotency-key": "pos:Order-Case-1:earn",
        },
        body: { amount: "13", expiresAt: null, source: "pos", referenceId: "ord-1" },
      },
    );
    assert.equal(conflictAmt.status, 409);
    assert.equal(conflictAmt.body!.error, "IDEMPOTENCY_CONFLICT");

    const crossMerchant = await apiRequest<{ ledgerId: number }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${tenantB.customer.id}/points/earn`,
      {
        method: "POST",
        headers: {
          "x-api-key": tenantB.fullKey.plainKey,
          "idempotency-key": "pos:Order-Case-1:earn",
        },
        body: { amount: "99", expiresAt: null, source: "pos", referenceId: "ord-b" },
      },
    );
    assert.equal(crossMerchant.status, 201);

    const t31Results = await Promise.all(
      Array.from({ length: 6 }, () =>
        apiRequest<{ ledgerId: number }>(
          ctx.baseUrl,
          `/api/engine/v1/customers/${tenantA.customer.id}/points/earn`,
          {
            method: "POST",
            headers: {
              "x-api-key": tenantA.fullKey.plainKey,
              "idempotency-key": "pos:t31-same:earn",
            },
            body: { amount: "20", expiresAt: null, source: "pos", referenceId: "t31" },
          },
        ),
      ),
    );
    const t31Ids = new Set(t31Results.map((r) => r.body!.ledgerId));
    assert.equal(t31Ids.size, 1);
    assert.equal(t31Results.filter((r) => r.status === 201).length, 1);
    assert.equal(t31Results.filter((r) => r.status === 200).length, 5);

    const t32Results = await Promise.all([
      apiRequest(ctx.baseUrl, `/api/engine/v1/customers/${tenantA.customer.id}/points/earn`, {
        method: "POST",
        headers: {
          "x-api-key": tenantA.fullKey.plainKey,
          "idempotency-key": "pos:t32-cross-wallet:earn",
        },
        body: { amount: "15", expiresAt: null, source: "pos", referenceId: "t32" },
      }),
      apiRequest(ctx.baseUrl, `/api/engine/v1/customers/${customerA2.id}/points/earn`, {
        method: "POST",
        headers: {
          "x-api-key": tenantA.fullKey.plainKey,
          "idempotency-key": "pos:t32-cross-wallet:earn",
        },
        body: { amount: "15", expiresAt: null, source: "pos", referenceId: "t32" },
      }),
    ]);
    assert.deepEqual(
      t32Results.map((r) => r.status).sort((a, b) => a - b),
      [201, 409],
    );

    const c35 = await identifyCustomer(ctx, tenantA.fullKey.plainKey, "cust-t35");
    const t35Results = await Promise.all([
      apiRequest<{ walletId: number }>(ctx.baseUrl, `/api/engine/v1/customers/${c35.id}/points/earn`, {
        method: "POST",
        headers: { "x-api-key": tenantA.fullKey.plainKey, "idempotency-key": "pos:t35-1:earn" },
        body: { amount: "40", expiresAt: null, source: "pos", referenceId: "t35-1" },
      }),
      apiRequest<{ walletId: number }>(ctx.baseUrl, `/api/engine/v1/customers/${c35.id}/points/earn`, {
        method: "POST",
        headers: { "x-api-key": tenantA.fullKey.plainKey, "idempotency-key": "pos:t35-2:earn" },
        body: { amount: "60", expiresAt: null, source: "pos", referenceId: "t35-2" },
      }),
    ]);
    assert.deepEqual(
      t35Results.map((r) => r.status),
      [201, 201],
    );
    assert.equal(t35Results[0]!.body!.walletId, t35Results[1]!.body!.walletId);

    const t34Results = await Promise.all([
      apiRequest(ctx.baseUrl, `/api/engine/v1/customers/${c35.id}/points/burn`, {
        method: "POST",
        headers: { "x-api-key": tenantA.fullKey.plainKey, "idempotency-key": "pos:t34-1:burn" },
        body: { amount: "80", source: "pos", referenceId: "t34-1" },
      }),
      apiRequest(ctx.baseUrl, `/api/engine/v1/customers/${c35.id}/points/burn`, {
        method: "POST",
        headers: { "x-api-key": tenantA.fullKey.plainKey, "idempotency-key": "pos:t34-2:burn" },
        body: { amount: "80", source: "pos", referenceId: "t34-2" },
      }),
    ]);
    assert.deepEqual(
      t34Results.map((r) => r.status).sort((a, b) => a - b),
      [201, 409],
    );
    const bal34 = await pointEngineService.getBalance(tenantA.merchant.id, c35.id);
    assert.equal(bal34.availableBalance, "20");

    const burnWinner = t34Results.find((r) => r.status === 201)!.body as { ledgerId: number };
    const t36Results = await Promise.all([
      apiRequest(ctx.baseUrl, `/api/engine/v1/customers/${c35.id}/points/reverse`, {
        method: "POST",
        headers: { "x-api-key": tenantA.fullKey.plainKey, "idempotency-key": "pos:t36-1:reverse" },
        body: { originalLedgerId: burnWinner.ledgerId, source: "pos", referenceId: "t36-1" },
      }),
      apiRequest(ctx.baseUrl, `/api/engine/v1/customers/${c35.id}/points/reverse`, {
        method: "POST",
        headers: { "x-api-key": tenantA.fullKey.plainKey, "idempotency-key": "pos:t36-2:reverse" },
        body: { originalLedgerId: burnWinner.ledgerId, source: "pos", referenceId: "t36-2" },
      }),
    ]);
    assert.deepEqual(
      t36Results.map((r) => r.status).sort((a, b) => a - b),
      [201, 409],
    );
    await assertWalletInvariants(ctx, t35Results[0]!.body!.walletId);
    await assertWalletInvariants(ctx, firstBody.walletId);
  });

  it("T37-T40, T44: Rollback atomicity, deadlock retry, real FOR UPDATE lock wait, cross-tenant isolation, API key scopes, spoof defense", async () => {
    const tenantA = await setupStandardTenant(ctx, "t37a");
    const tenantB = await setupStandardTenant(ctx, "t37b");
    const actorA = { type: "API_KEY" as const, id: tenantA.fullKey.id };

    await assert.rejects(
      () =>
        pointEngineService.earn(
          {
            merchantId: tenantA.merchant.id,
            customerId: tenantA.customer.id,
            amount: FixedDecimal.parse("100"),
            expiresAt: null,
            source: "pos",
            referenceId: "t37-fail",
            idempotencyKey: "pos:t37-fail:earn",
            actor: actorA,
          },
          {
            afterMutationWrites: () => {
              throw new Error("INJECTED_CRASH_AFTER_WRITES");
            },
          },
        ),
      /INJECTED_CRASH_AFTER_WRITES/,
    );
    assert.equal(await ctx.prisma.pointWallet.count({ where: { customerId: tenantA.customer.id } }), 0);
    assert.equal(
      await ctx.prisma.pointLedger.count({
        where: { merchantId: tenantA.merchant.id, idempotencyKey: "pos:t37-fail:earn" },
      }),
      0,
    );

    let deadlockAttempts = 0;
    const t38Result = await pointEngineService.earn(
      {
        merchantId: tenantA.merchant.id,
        customerId: tenantA.customer.id,
        amount: FixedDecimal.parse("75"),
        expiresAt: null,
        source: "pos",
        referenceId: "t38",
        idempotencyKey: "pos:t38-deadlock:earn",
        actor: actorA,
      },
      {
        afterMutationWrites: () => {
          deadlockAttempts += 1;
          if (deadlockAttempts === 1) {
            throw Object.assign(new Error("Deadlock found when trying to get lock"), {
              code: "P2034",
              errno: 1213,
            });
          }
        },
      },
    );
    assert.equal(deadlockAttempts, 2);
    assert.equal(t38Result.balanceAfter, "75");
    assert.equal(
      await ctx.prisma.pointLedger.count({ where: { walletId: t38Result.walletId } }),
      1,
    );

    const url = new URL(TEST_DATABASE_URL);
    const pool = createPool({
      host: url.hostname,
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)),
      allowPublicKeyRetrieval: true,
    });
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query("SELECT id FROM PointWallet WHERE id = ? FOR UPDATE", [t38Result.walletId]);
      const burnPromise = pointEngineService.burn({
        merchantId: tenantA.merchant.id,
        customerId: tenantA.customer.id,
        amount: FixedDecimal.parse("25"),
        source: "pos",
        referenceId: "t38-lock-wait",
        idempotencyKey: "pos:t38-lock-wait:burn",
        actor: actorA,
      });
      await new Promise((resolve) => setTimeout(resolve, 120));
      await conn.commit();
      const burnAfterUnlock = await burnPromise;
      assert.equal(burnAfterUnlock.balanceAfter, "50");
    } finally {
      conn.release();
      await pool.end();
    }

    const crossRead = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${tenantA.customer.id}/points/balance`,
      { headers: { "x-api-key": tenantB.fullKey.plainKey } },
    );
    assert.equal(crossRead.status, 404);

    const crossEarn = await apiRequest(
      ctx.baseUrl,
      `/api/engine/v1/customers/${tenantA.customer.id}/points/earn`,
      {
        method: "POST",
        headers: {
          "x-api-key": tenantB.fullKey.plainKey,
          "idempotency-key": "pos:cross-earn:earn",
        },
        body: { amount: "50", expiresAt: null, source: "pos", referenceId: "x1" },
      },
    );
    assert.equal(crossEarn.status, 404);

    await pointEngineService.earn({
      merchantId: tenantB.merchant.id,
      customerId: tenantB.customer.id,
      amount: FixedDecimal.parse("10"),
      expiresAt: null,
      source: "pos",
      referenceId: "tb-1",
      idempotencyKey: "pos:tb-1:earn",
      actor: { type: "API_KEY", id: tenantB.fullKey.id },
    });
    const crossRev = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${tenantB.customer.id}/points/reverse`,
      {
        method: "POST",
        headers: {
          "x-api-key": tenantB.fullKey.plainKey,
          "idempotency-key": "pos:cross-rev:reverse",
        },
        body: { originalLedgerId: t38Result.ledgerId, source: "pos", referenceId: "xr1" },
      },
    );
    assert.equal(crossRev.status, 404);
    assert.equal(crossRev.body!.error, "LEDGER_NOT_FOUND");

    const limitedKey = await createApiKey(ctx, tenantA.ownerToken, "Limited Key", [
      API_KEY_SCOPE.CUSTOMERS_WRITE,
      API_KEY_SCOPE.PROGRAMS_READ,
    ]);
    for (const [method, path, body] of [
      ["GET", `/api/engine/v1/customers/${tenantA.customer.id}/points/balance`, undefined],
      [
        "POST",
        `/api/engine/v1/customers/${tenantA.customer.id}/points/earn`,
        { amount: "10", expiresAt: null, source: "pos", referenceId: "x" },
      ],
      [
        "POST",
        `/api/engine/v1/customers/${tenantA.customer.id}/points/burn`,
        { amount: "10", source: "pos", referenceId: "x" },
      ],
      [
        "POST",
        `/api/engine/v1/customers/${tenantA.customer.id}/points/reverse`,
        { originalLedgerId: t38Result.ledgerId, source: "pos", referenceId: "x" },
      ],
    ] as const) {
      const res = await apiRequest<{ error: string }>(ctx.baseUrl, path, {
        method,
        headers: {
          "x-api-key": limitedKey.plainKey,
          "idempotency-key": "pos:t40-test:earn",
        },
        ...(body !== undefined ? { body } : {}),
      });
      assert.equal(res.status, 403);
      assert.equal(res.body!.error, "INSUFFICIENT_SCOPE");
    }

    const spoofBurn = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${tenantA.customer.id}/points/burn`,
      {
        method: "POST",
        headers: { "x-api-key": tenantA.fullKey.plainKey, "idempotency-key": "pos:t44-spoof:burn" },
        body: {
          amount: "5",
          source: "pos",
          referenceId: "spoof",
          allocations: [{ lotId: 1, amount: "5" }],
        },
      },
    );
    assert.equal(spoofBurn.status, 400);

    const spoofMerchant = await apiRequest<{ error: string }>(
      ctx.baseUrl,
      `/api/engine/v1/customers/${tenantA.customer.id}/points/earn`,
      {
        method: "POST",
        headers: { "x-api-key": tenantA.fullKey.plainKey, "idempotency-key": "pos:t44-m:earn" },
        body: {
          amount: "5",
          expiresAt: null,
          source: "pos",
          referenceId: "spoof-m",
          merchantId: tenantB.merchant.id,
        },
      },
    );
    assert.equal(spoofMerchant.status, 400);
    await assertWalletInvariants(ctx, t38Result.walletId);
  });
});
