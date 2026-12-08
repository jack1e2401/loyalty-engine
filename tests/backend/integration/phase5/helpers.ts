import assert from "node:assert/strict";
import { apiRequest, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  createApiKey as createApiKeyObj,
  login,
  postEvent,
  provisionMerchant,
  setupEventTenant as setupEventTenantObj,
} from "../phase4/helpers.js";

export {
  assertCustomerWalletInvariants,
  login,
  postEvent,
  provisionMerchant,
};

export async function createApiKey(
  ctx: TestContext,
  ownerToken: string,
  name: string,
  scopes: string[],
): Promise<string> {
  const res = await createApiKeyObj(ctx, ownerToken, name, scopes);
  return res.plainKey;
}

export async function setupEventTenant(ctx: TestContext, slug = "evt-alpha") {
  const { merchant, owner, ownerToken, eventKey, pointKey } = await setupEventTenantObj(ctx, slug);
  return {
    merchant,
    owner,
    ownerToken,
    eventKey: eventKey.plainKey,
    pointKey: pointKey.plainKey,
  };
}

export const STANDARD_TIERS = [
  { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1", color: "#CD7F32", icon: null },
  { code: "SILVER", name: "Silver", threshold: "500", multiplier: "1.2", color: "#C0C0C0", icon: null },
  { code: "GOLD", name: "Gold", threshold: "1000", multiplier: "1.5", color: "#FFD700", icon: null },
  { code: "PLATINUM", name: "Platinum", threshold: "2000", multiplier: "2", color: "#E5E4E2", icon: null },
];

export const STANDARD_RESET_MAPPING = {
  PLATINUM: "GOLD",
  GOLD: "SILVER",
  SILVER: "BRONZE",
  BRONZE: "BRONZE",
};

export async function configureTierProgram(
  ctx: TestContext,
  ownerToken: string,
  options: {
    mode?: "POINTS" | "SPEND" | "NONE";
    sources?: string[];
    amountPerPoint?: string;
    earnCap?: string | null;
    rules?: unknown[];
    expiration?: { mode: "NEVER"; expiryDays: null } | { mode: "ROLLING"; expiryDays: number };
    tiers?: unknown[];
    season?: {
      enabled: boolean;
      durationMonths: number | null;
      resetMapping: Record<string, string> | null;
    };
  } = {},
) {
  const mode = options.mode ?? "POINTS";
  const tiers = options.tiers ?? (mode === "NONE" ? [] : STANDARD_TIERS);
  const sources = options.sources ?? (mode === "POINTS" ? ["BASE"] : []);
  const season = options.season ?? { enabled: false, durationMonths: null, resetMapping: null };

  const putRes = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
    method: "PUT",
    headers: { authorization: `Bearer ${ownerToken}` },
    body: {
      earn: {
        base: { amountPerPoint: options.amountPerPoint ?? "10000" },
        cap: options.earnCap !== undefined ? options.earnCap : null,
        rules: options.rules ?? [],
      },
      expiration: options.expiration ?? { mode: "NEVER", expiryDays: null },
      qualification: { mode, sources },
      tiers,
      season,
    },
  });
  assert.ok(putRes.status === 200 || putRes.status === 201, `Unexpected PUT status ${putRes.status}`);

  if (putRes.status === 200 && !season.enabled) {
    const applyRes = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(applyRes.status, 200);
    return applyRes.body;
  }

  return putRes.body;
}
