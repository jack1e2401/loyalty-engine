import assert from "node:assert/strict";
import { API_KEY_SCOPE } from "../../../../apps/backend/src/lib/api-key-scopes.js";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import { apiRequest, type TestContext } from "../helpers/test-server.js";
import {
  assertWalletInvariants,
  createApiKey,
  login,
  provisionMerchant,
} from "../phase3/helpers.js";

export { createApiKey, login, provisionMerchant };

export async function assertCustomerWalletInvariants(
  ctx: TestContext,
  merchantId: number,
  customerId: number,
  expectedRawBalance: string,
) {
  const wallet = await ctx.prisma.pointWallet.findUniqueOrThrow({
    where: { merchantId_customerId: { merchantId, customerId } },
  });
  assert.equal(
    FixedDecimal.parse(wallet.balance.toString()).toString(),
    FixedDecimal.parse(expectedRawBalance).toString(),
  );
  await assertWalletInvariants(ctx, wallet.id);
}

export async function configureLoyaltyProgram(
  ctx: TestContext,
  ownerToken: string,
  options: {
    amountPerPoint?: string;
    earnCap?: string | null;
    expiration?: { mode: "NEVER"; expiryDays: null } | { mode: "ROLLING"; expiryDays: number };
  } = {},
) {
  const res = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
    method: "PUT",
    headers: { authorization: `Bearer ${ownerToken}` },
    body: {
      earn: {
        base: { amountPerPoint: options.amountPerPoint ?? "10000" },
        cap: options.earnCap !== undefined ? options.earnCap : null,
        rules: [],
      },
      expiration: options.expiration ?? { mode: "NEVER", expiryDays: null },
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

export async function setupEventTenant(ctx: TestContext, slug = "evt-alpha") {
  const { merchant, user: owner } = await provisionMerchant(ctx, slug, `owner@${slug}.test`);
  const ownerToken = await login(ctx, `owner@${slug}.test`);
  const eventKey = await createApiKey(ctx, ownerToken, "Event Engine Key", [
    API_KEY_SCOPE.EVENTS_WRITE,
    API_KEY_SCOPE.POINTS_READ,
    API_KEY_SCOPE.CUSTOMERS_READ,
  ]);
  const pointKey = await createApiKey(ctx, ownerToken, "Point Burn Key", [
    API_KEY_SCOPE.POINTS_READ,
    API_KEY_SCOPE.POINTS_BURN,
    API_KEY_SCOPE.CUSTOMERS_WRITE,
  ]);
  return { merchant, owner, ownerToken, eventKey, pointKey };
}

export async function postEvent<T = Record<string, unknown>>(
  ctx: TestContext,
  apiKey: string,
  body: unknown,
) {
  return apiRequest<T>(ctx.baseUrl, "/api/engine/v1/events", {
    method: "POST",
    headers: { "x-api-key": apiKey },
    body,
  });
}
