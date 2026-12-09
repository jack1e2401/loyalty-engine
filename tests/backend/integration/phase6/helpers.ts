import assert from "node:assert/strict";
import { apiRequest, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  createApiKey as createApiKeyObj,
  login,
  provisionMerchant,
} from "../phase4/helpers.js";

export { assertCustomerWalletInvariants, login, provisionMerchant };

export async function createApiKey(
  ctx: TestContext,
  ownerToken: string,
  name: string,
  scopes: string[],
): Promise<string> {
  const res = await createApiKeyObj(ctx, ownerToken, name, scopes);
  return res.plainKey;
}

export async function setupRewardsTenant(ctx: TestContext, slug = "rewards-alpha") {
  const email = `${slug}-owner@test.com`;
  const provisioned = await provisionMerchant(ctx, slug, email);
  const ownerToken = await login(ctx, email);

  const engineKey = await createApiKey(ctx, ownerToken, "rewards-engine-key", [
    "customers:read",
    "customers:write",
    "points:read",
    "points:earn",
    "points:burn",
    "points:reverse",
    "rewards:read",
    "vouchers:read",
    "vouchers:write",
    "vouchers:consume",
  ]);

  return {
    merchant: provisioned.merchant,
    owner: provisioned.user,
    ownerToken,
    engineKey,
  };
}

export async function createCustomer(
  ctx: TestContext,
  apiKey: string,
  externalCustomerId: string,
): Promise<{ id: number; externalCustomerId: string }> {
  const res = await apiRequest<{
    id?: number;
    externalCustomerId?: string;
    customer?: { id: number; externalCustomerId: string };
  }>(
    ctx.baseUrl,
    "/api/engine/v1/customers/identify",
    {
      method: "POST",
      headers: { "x-api-key": apiKey },
      body: { externalCustomerId, displayName: `Customer ${externalCustomerId}` },
    },
  );
  assert.ok(res.status === 200 || res.status === 201, `Unexpected identify status ${res.status}`);
  const customer = res.body?.customer ?? (res.body as { id: number; externalCustomerId: string });
  return { id: customer.id, externalCustomerId: customer.externalCustomerId };
}

export async function earnPointsForCustomer(
  ctx: TestContext,
  apiKey: string,
  customerId: number,
  amount: string,
  idempotencyKey: string,
  expiresAt: string | null = null,
) {
  const res = await apiRequest<{ ledgerId: number; balanceAfter: string }>(
    ctx.baseUrl,
    `/api/engine/v1/customers/${customerId}/points/earn`,
    {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "idempotency-key": idempotencyKey,
      },
      body: {
        amount,
        expiresAt,
        source: "SEED_TEST",
        referenceId: idempotencyKey,
      },
    },
  );
  assert.equal(res.status, 201);
  return res.body!;
}

export async function createRewardApi(
  ctx: TestContext,
  token: string,
  body: Record<string, unknown>,
) {
  return apiRequest<Record<string, unknown>>(ctx.baseUrl, "/api/merchant/loyalty/rewards", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body,
  });
}

export async function exchangeRewardApi(
  ctx: TestContext,
  apiKey: string,
  rewardId: number,
  idempotencyKey: string,
  body: Record<string, unknown>,
) {
  return apiRequest<{ replayed: boolean; redemption: Record<string, unknown> }>(
    ctx.baseUrl,
    `/api/engine/v1/rewards/${rewardId}/redeem`,
    {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "idempotency-key": idempotencyKey,
      },
      body,
    },
  );
}
