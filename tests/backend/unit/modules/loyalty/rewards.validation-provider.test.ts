import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { API_KEY_SCOPE, isValidApiKeyScope } from "../../../../../apps/backend/src/lib/api-key-scopes.js";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import { getUserPermissions, PERMISSION } from "../../../../../apps/backend/src/lib/permissions.js";
import { MockExternalVoucherProvider } from "../../../../../apps/backend/src/modules/loyalty/rewards/rewards.provider.js";
import {
  canonicalHash,
  readCancelVoucherPayload,
  readCreateRewardPayload,
  readExchangePayload,
  readIdempotencyKey,
  readRedeemVoucherPayload,
  readUpdateRewardPayload,
  readValidateVoucherPayload,
} from "../../../../../apps/backend/src/modules/loyalty/rewards/rewards.validation.js";

describe("Phase 6 Rewards validation, permissions, and MockExternalVoucherProvider", () => {
  it("validates FIXED_AMOUNT and PERCENTAGE rewards including minOrderAmount and maxDiscountAmount", () => {
    const fixed = readCreateRewardPayload(1, {
      name: "50k Off",
      pointCost: "500",
      type: "FIXED_AMOUNT",
      value: 50000,
      minOrderAmount: 200000,
      maxDiscountAmount: null,
      validityDays: 30,
      stockTotal: 100,
    });
    assert.equal(fixed.type, "FIXED_AMOUNT");
    assert.equal(fixed.currency, "VND");
    assert.equal(fixed.value.toString(), "50000");
    assert.equal(fixed.minOrderAmount?.toString(), "200000");
    assert.equal(fixed.maxDiscountAmount, null);
    assert.equal(fixed.providerKey, "NATIVE");

    const pct = readCreateRewardPayload(1, {
      name: "15.5% Off",
      pointCost: "300",
      type: "PERCENTAGE",
      value: "15.5",
      minOrderAmount: 0,
      maxDiscountAmount: 100000,
      validityDays: 14,
      providerKey: "MOCK_EXTERNAL",
      externalOfferId: "offer-123",
    });
    assert.equal(pct.type, "PERCENTAGE");
    assert.equal(pct.currency, null);
    assert.equal(pct.value.toString(), "15.5");
    assert.equal(pct.minOrderAmount?.toString(), "0");
    assert.equal(pct.maxDiscountAmount?.toString(), "100000");
    assert.equal(pct.providerKey, "MOCK_EXTERNAL");
    assert.equal(pct.externalOfferId, "offer-123");
  });

  it("rejects invalid reward values, maxDiscountAmount on FIXED_AMOUNT, and invalid provider configs (R01)", () => {
    assert.throws(
      () =>
        readCreateRewardPayload(1, {
          name: "Bad Fixed Max",
          pointCost: "100",
          type: "FIXED_AMOUNT",
          value: 10000,
          maxDiscountAmount: 5000,
          validityDays: 7,
        }),
      (err: unknown) => err instanceof HttpError && err.code === "INVALID_MAX_DISCOUNT_AMOUNT",
    );

    assert.throws(
      () =>
        readCreateRewardPayload(1, {
          name: "Decimal VND",
          pointCost: "100",
          type: "FIXED_AMOUNT",
          value: "10000.5",
          validityDays: 7,
        }),
      (err: unknown) => err instanceof HttpError && err.code === "INVALID_REWARD_VALUE",
    );

    assert.throws(
      () =>
        readCreateRewardPayload(1, {
          name: "Over 100%",
          pointCost: "100",
          type: "PERCENTAGE",
          value: "100.01",
          validityDays: 7,
        }),
      (err: unknown) => err instanceof HttpError && err.code === "INVALID_REWARD_VALUE",
    );

    assert.throws(
      () =>
        readCreateRewardPayload(1, {
          name: "3 decimals %",
          pointCost: "100",
          type: "PERCENTAGE",
          value: "12.345",
          validityDays: 7,
        }),
      (err: unknown) => err instanceof HttpError && err.code === "INVALID_REWARD_VALUE",
    );

    assert.throws(
      () =>
        readCreateRewardPayload(1, {
          name: "Missing externalOfferId",
          pointCost: "100",
          type: "FIXED_AMOUNT",
          value: 10000,
          validityDays: 7,
          providerKey: "MOCK_EXTERNAL",
        }),
      (err: unknown) => err instanceof HttpError && err.code === "EXTERNAL_OFFER_ID_REQUIRED",
    );

    assert.throws(
      () => readUpdateRewardPayload({}),
      (err: unknown) => err instanceof HttpError && err.code === "INVALID_INPUT",
    );
  });

  it("validates exchange, voucher validate/redeem/cancel payloads and idempotency keys", () => {
    assert.deepEqual(readExchangePayload({ customerId: 5 }), { customerId: 5 });
    assert.deepEqual(readExchangePayload({ externalCustomerId: "cust-1" }), {
      externalCustomerId: "cust-1",
    });
    assert.throws(() => readExchangePayload({ customerId: 5, externalCustomerId: "c1" }));
    assert.throws(() => readExchangePayload({}));

    assert.deepEqual(readValidateVoucherPayload({ code: "VCH-123" }), { code: "VCH-123" });
    assert.deepEqual(readRedeemVoucherPayload({ code: "VCH-123", orderId: "ORD-1" }), {
      code: "VCH-123",
      orderId: "ORD-1",
    });
    assert.deepEqual(readCancelVoucherPayload({ reason: "Customer requested" }), {
      reason: "Customer requested",
    });
    assert.throws(() => readCancelVoucherPayload({ reason: "   " }));
    assert.throws(() => readIdempotencyKey(undefined));
    assert.equal(readIdempotencyKey("  req-123  "), "req-123");
  });

  it("computes deterministic canonicalHash regardless of key order", () => {
    const h1 = canonicalHash({ b: 2, a: 1, nested: { y: "y", x: "x" } });
    const h2 = canonicalHash({ nested: { x: "x", y: "y" }, a: 1, b: 2 });
    const h3 = canonicalHash({ nested: { x: "x", y: "z" }, a: 1, b: 2 });
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
  });

  it("enforces Phase 6 permissions (Owner vs Staff) and API key scopes", () => {
    assert.equal(isValidApiKeyScope(API_KEY_SCOPE.REWARDS_READ), true);
    assert.equal(isValidApiKeyScope(API_KEY_SCOPE.VOUCHERS_WRITE), true);
    assert.equal(isValidApiKeyScope(API_KEY_SCOPE.VOUCHERS_CONSUME), true);

    const staffPerms = getUserPermissions({ merchantId: 1, merchantIsActive: true, isOwner: false });
    assert.equal(staffPerms.has(PERMISSION.LOYALTY_REWARDS_READ), true);
    assert.equal(staffPerms.has(PERMISSION.LOYALTY_VOUCHERS_READ), true);
    assert.equal(staffPerms.has(PERMISSION.LOYALTY_REWARDS_WRITE), false);
    assert.equal(staffPerms.has(PERMISSION.LOYALTY_VOUCHERS_CANCEL), false);

    const ownerPerms = getUserPermissions({ merchantId: 1, merchantIsActive: true, isOwner: true });
    assert.equal(ownerPerms.has(PERMISSION.LOYALTY_REWARDS_WRITE), true);
    assert.equal(ownerPerms.has(PERMISSION.LOYALTY_VOUCHERS_CANCEL), true);
  });

  it("drives MockExternalVoucherProvider deterministically across all test modes", async () => {
    const provider = new MockExternalVoucherProvider();
    const now = new Date("2026-12-09T00:00:00.000Z");

    // TIMEOUT_AFTER_SUCCESS -> issue returns AMBIGUOUS, getIssueStatus returns ISSUED
    provider.setModes({ issueMode: "TIMEOUT_AFTER_SUCCESS" });
    const r1 = await provider.issue({
      operationId: "op-after",
      merchantId: 1,
      customerId: 1,
      externalOfferId: "off-1",
      validityDays: 7,
      now,
    });
    assert.equal(r1.outcome, "AMBIGUOUS");
    const s1 = await provider.getIssueStatus("op-after");
    assert.equal(s1.status, "ISSUED");

    // TIMEOUT_BEFORE_COMMIT -> first issue AMBIGUOUS, getIssueStatus NOT_FOUND, retry ISSUED
    provider.reset();
    provider.setModes({ issueMode: "TIMEOUT_BEFORE_COMMIT" });
    const r2 = await provider.issue({
      operationId: "op-before",
      merchantId: 1,
      customerId: 1,
      externalOfferId: "off-1",
      validityDays: 7,
      now,
    });
    assert.equal(r2.outcome, "AMBIGUOUS");
    const s2 = await provider.getIssueStatus("op-before");
    assert.equal(s2.status, "NOT_FOUND");
    const r2Retry = await provider.issue({
      operationId: "op-before",
      merchantId: 1,
      customerId: 1,
      externalOfferId: "off-1",
      validityDays: 7,
      now,
    });
    assert.equal(r2Retry.outcome, "ISSUED");
  });
});
