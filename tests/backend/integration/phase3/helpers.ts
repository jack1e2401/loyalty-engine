import assert from "node:assert/strict";
import { API_KEY_SCOPE } from "../../../../apps/backend/src/lib/api-key-scopes.js";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import {
  apiRequest,
  TEST_ADMIN_KEY,
  type TestContext,
} from "../helpers/test-server.js";

export async function provisionMerchant(ctx: TestContext, slug: string, email: string) {
  const res = await apiRequest<{
    merchant: { id: number; slug: string };
    user: { id: number; email: string };
  }>(ctx.baseUrl, "/api/admin/merchants", {
    method: "POST",
    headers: { "x-admin-key": TEST_ADMIN_KEY },
    body: {
      email,
      password: "OwnerPassword123!",
      name: `Owner ${slug}`,
      merchantName: `Merchant ${slug}`,
      merchantSlug: slug,
    },
  });
  assert.equal(res.status, 201);
  return res.body!;
}

export async function login(ctx: TestContext, email: string, password = "OwnerPassword123!") {
  const res = await apiRequest<{ accessToken: string }>(ctx.baseUrl, "/api/auth/login", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(res.status, 200);
  return res.body!.accessToken;
}

export async function createApiKey(
  ctx: TestContext,
  ownerToken: string,
  name: string,
  scopes: string[],
) {
  const res = await apiRequest<{ apiKey: { id: number }; plaintextKey: string }>(
    ctx.baseUrl,
    "/api/merchant/api-keys",
    {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { name, scopes },
    },
  );
  assert.equal(res.status, 201);
  return { id: res.body!.apiKey.id, plainKey: res.body!.plaintextKey };
}

export async function identifyCustomer(
  ctx: TestContext,
  apiKey: string,
  externalCustomerId: string,
) {
  const res = await apiRequest<{ customer: { id: number; externalCustomerId: string } }>(
    ctx.baseUrl,
    "/api/engine/v1/customers/identify",
    {
      method: "POST",
      headers: { "x-api-key": apiKey },
      body: { externalCustomerId, displayName: `Customer ${externalCustomerId}` },
    },
  );
  assert.ok(
    res.status === 200 || res.status === 201,
    `identifyCustomer failed: status=${res.status} body=${JSON.stringify(res.body)}`,
  );
  return res.body!.customer;
}

export async function configureProgram(
  ctx: TestContext,
  ownerToken: string,
  expiration: { mode: "NEVER"; expiryDays: null } | { mode: "ROLLING"; expiryDays: number },
) {
  const res = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
    method: "PUT",
    headers: { authorization: `Bearer ${ownerToken}` },
    body: {
      earn: { base: { amountPerPoint: "1000" }, cap: null, rules: [] },
      expiration,
      qualification: { mode: "NONE", sources: [] },
      tiers: [],
      season: { enabled: false, durationMonths: null, resetMapping: null },
    },
  });
  assert.ok(res.status === 200 || res.status === 201);
  if (res.status === 200) {
    const applyRes = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(applyRes.status, 200);
  }
}

export async function setupStandardTenant(ctx: TestContext, slug = "alpha") {
  const { merchant, user: owner } = await provisionMerchant(ctx, slug, `owner@${slug}.test`);
  const ownerToken = await login(ctx, `owner@${slug}.test`);
  const fullKey = await createApiKey(ctx, ownerToken, "Full Points Key", [
    API_KEY_SCOPE.CUSTOMERS_WRITE,
    API_KEY_SCOPE.CUSTOMERS_READ,
    API_KEY_SCOPE.POINTS_READ,
    API_KEY_SCOPE.POINTS_EARN,
    API_KEY_SCOPE.POINTS_BURN,
    API_KEY_SCOPE.POINTS_REVERSE,
  ]);
  const customer = await identifyCustomer(ctx, fullKey.plainKey, `cust-${slug}-1`);
  return { merchant, owner, ownerToken, fullKey, customer };
}

export async function assertWalletInvariants(
  ctx: TestContext,
  walletId: number,
  asOf: Date = new Date(),
) {
  const wallet = await ctx.prisma.pointWallet.findUniqueOrThrow({ where: { id: walletId } });
  const ledgers = await ctx.prisma.pointLedger.findMany({ where: { walletId } });
  const lots = await ctx.prisma.pointLot.findMany({ where: { walletId } });

  let ledgerSum = FixedDecimal.ZERO;
  for (const l of ledgers) {
    ledgerSum = ledgerSum.add(FixedDecimal.parse(l.amount.toString()));
  }
  const rawBalance = FixedDecimal.parse(wallet.balance.toString());
  assert.equal(
    ledgerSum.toString(),
    rawBalance.toString(),
    `Invariant 1 failed: SUM(ledger.amount)=${ledgerSum} !== wallet.balance=${rawBalance}`,
  );

  let liveLotSum = FixedDecimal.ZERO;
  let expiredUnsweptSum = FixedDecimal.ZERO;
  for (const lot of lots) {
    const orig = FixedDecimal.parse(lot.originalAmount.toString());
    const rem = FixedDecimal.parse(lot.remainingAmount.toString());
    assert.ok(!rem.isNegative(), `Invariant 4 failed: negative remaining ${rem} on lot ${lot.id}`);
    assert.ok(rem.lte(orig), `Invariant 4 failed: remaining ${rem} > original ${orig} on lot ${lot.id}`);

    if (lot.expiresAt !== null && lot.expiresAt <= asOf) {
      expiredUnsweptSum = expiredUnsweptSum.add(rem);
    } else {
      liveLotSum = liveLotSum.add(rem);
    }
  }

  const effectiveNet = rawBalance.sub(expiredUnsweptSum);
  const expectedLive = FixedDecimal.max(effectiveNet, FixedDecimal.ZERO);
  assert.equal(
    liveLotSum.toString(),
    expectedLive.toString(),
    `Invariant 2/3 failed: liveLotSum=${liveLotSum} !== max(effectiveNet,0)=${expectedLive}`,
  );
}
