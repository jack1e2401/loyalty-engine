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

export async function configureAndApplyProgram(
  ctx: TestContext,
  ownerToken: string,
  options: {
    amountPerPoint?: string;
    expirationMode?: "NEVER" | "ROLLING";
    expiryDays?: number | null;
    qualificationMode?: "POINTS" | "SPEND" | "NONE";
    qualificationSources?: string[];
  } = {},
) {
  const mode = options.qualificationMode ?? "POINTS";
  const tiers =
    mode === "NONE"
      ? []
      : [
          { code: "MEMBER", name: "Member", threshold: "0", multiplier: "1", sortOrder: 0 },
          { code: "GOLD", name: "Gold", threshold: "500", multiplier: "1.5", sortOrder: 1 },
        ];

  const configBody = {
    earn: {
      base: { amountPerPoint: options.amountPerPoint ?? "10000" },
      cap: null,
      rules: [],
    },
    expiration: {
      mode: options.expirationMode ?? "NEVER",
      expiryDays: options.expiryDays ?? null,
    },
    qualification: {
      mode,
      sources: mode === "POINTS" ? (options.qualificationSources ?? ["BASE", "TIER_BONUS"]) : [],
    },
    tiers,
    season: {
      enabled: false,
      durationMonths: null,
      resetMapping: null,
    },
  };

  const putRes = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
    method: "PUT",
    headers: { authorization: `Bearer ${ownerToken}` },
    body: configBody,
  });
  assert.ok(putRes.status === 200 || putRes.status === 201, `Failed to put config: ${JSON.stringify(putRes.body)}`);

  if (putRes.status === 200) {
    const applyRes = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: { mode: "APPLY_NOW" },
    });
    assert.equal(applyRes.status, 200, `Failed to apply config: ${JSON.stringify(applyRes.body)}`);
  }
}

export async function setupMissionsTenant(
  ctx: TestContext,
  slug = "missions-alpha",
  programOptions?: Parameters<typeof configureAndApplyProgram>[2],
) {
  const email = `${slug}-owner@test.com`;
  const provisioned = await provisionMerchant(ctx, slug, email);
  const ownerToken = await login(ctx, email);

  await configureAndApplyProgram(ctx, ownerToken, programOptions);

  const engineKey = await createApiKey(ctx, ownerToken, "missions-engine-key", [
    "customers:read",
    "customers:write",
    "programs:read",
    "points:read",
    "points:reverse",
    "events:read",
    "events:write",
    "missions:read",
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
  }>(ctx.baseUrl, "/api/engine/v1/customers/identify", {
    method: "POST",
    headers: { "x-api-key": apiKey },
    body: { externalCustomerId, displayName: `Customer ${externalCustomerId}` },
  });
  assert.ok(res.status === 200 || res.status === 201, `Unexpected identify status ${res.status}`);
  const customer = res.body?.customer ?? (res.body as { id: number; externalCustomerId: string });
  return { id: customer.id, externalCustomerId: customer.externalCustomerId };
}

export async function createAndActivateMission(
  ctx: TestContext,
  ownerToken: string,
  payload: Record<string, unknown>,
): Promise<{ id: number; status: string; budgetTotal: string; budgetUsed: string }> {
  const createRes = await apiRequest<{ id: number; status: string }>(
    ctx.baseUrl,
    "/api/merchant/loyalty/missions",
    {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: payload,
    },
  );
  assert.equal(createRes.status, 201, `Create mission failed: ${JSON.stringify(createRes.body)}`);

  const activateRes = await apiRequest<{
    id: number;
    status: string;
    budgetTotal: string;
    budgetUsed: string;
  }>(ctx.baseUrl, `/api/merchant/loyalty/missions/${createRes.body!.id}/activate`, {
    method: "POST",
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(activateRes.status, 200, `Activate mission failed: ${JSON.stringify(activateRes.body)}`);
  return activateRes.body!;
}

export async function postEvent<T = Record<string, unknown>>(
  ctx: TestContext,
  apiKey: string,
  body: Record<string, unknown>,
) {
  return apiRequest<T>(ctx.baseUrl, "/api/engine/v1/events", {
    method: "POST",
    headers: { "x-api-key": apiKey },
    body,
  });
}
