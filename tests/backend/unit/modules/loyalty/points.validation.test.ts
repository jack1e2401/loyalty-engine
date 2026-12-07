import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { API_KEY_SCOPE, API_KEY_SCOPES } from "../../../../../apps/backend/src/lib/api-key-scopes.js";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import { PERMISSION, hasPermission } from "../../../../../apps/backend/src/lib/permissions.js";
import {
  parseStrictNonZeroPointDecimal,
  parseStrictPointDecimal,
  parseStrictPositivePointDecimal,
} from "../../../../../apps/backend/src/modules/loyalty/points/points.decimal.js";
import {
  computePointRequestHash,
  readAdjustPayload,
  readBurnPayload,
  readBusinessKey,
  readEarnPayload,
  readLedgerQueryFilter,
  readLotQueryFilter,
  readReversePayload,
} from "../../../../../apps/backend/src/modules/loyalty/points/points.validation.js";

function assertHttpError(fn: () => unknown, statusCode: number, code?: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof HttpError, `Expected HttpError, got ${String(err)}`);
    assert.equal(err.statusCode, statusCode);
    if (code) assert.equal(err.code, code);
    return true;
  });
}

describe("Point Engine strict decimal & validation", () => {
  it("accepts exact DECIMAL(38,12) strings and rejects numbers, NaN, Infinity, exponent, and scale/range overflow", () => {
    assert.equal(parseStrictPositivePointDecimal("12.123456789012").toString(), "12.123456789012");
    assert.equal(
      parseStrictPositivePointDecimal("99999999999999999999999999.999999999999").toString(),
      "99999999999999999999999999.999999999999",
    );
    assert.equal(parseStrictPositivePointDecimal("12.50").toString(), "12.5");
    assert.equal(parseStrictNonZeroPointDecimal("-0.000000000001").toString(), "-0.000000000001");

    // Reject JSON number
    assertHttpError(() => parseStrictPointDecimal(100), 400, "INVALID_POINT_AMOUNT");
    assertHttpError(() => parseStrictPointDecimal(12.5), 400, "INVALID_POINT_AMOUNT");
    // Reject NaN / Infinity / scientific notation
    assertHttpError(() => parseStrictPointDecimal("NaN"), 400, "INVALID_POINT_AMOUNT");
    assertHttpError(() => parseStrictPointDecimal("Infinity"), 400, "INVALID_POINT_AMOUNT");
    assertHttpError(() => parseStrictPointDecimal("1e5"), 400, "INVALID_POINT_AMOUNT");
    assertHttpError(() => parseStrictPointDecimal("1E-2"), 400, "INVALID_POINT_AMOUNT");
    // Reject > 12 fractional digits (no silent rounding)
    assertHttpError(() => parseStrictPointDecimal("12.1234567890123"), 400, "INVALID_POINT_AMOUNT");
    assertHttpError(() => parseStrictPointDecimal("12.0000000000000"), 400, "INVALID_POINT_AMOUNT");
    // Reject > 26 integer digits
    assertHttpError(() => parseStrictPointDecimal("100000000000000000000000000"), 400, "INVALID_POINT_AMOUNT");
    // Reject zero / negative for positive helper
    assertHttpError(() => parseStrictPositivePointDecimal("0"), 400, "INVALID_POINT_AMOUNT");
    assertHttpError(() => parseStrictPositivePointDecimal("-1"), 400, "INVALID_POINT_AMOUNT");
    // Reject zero for non-zero helper
    assertHttpError(() => parseStrictNonZeroPointDecimal("0.00"), 400, "INVALID_POINT_AMOUNT");
  });

  it("validates Business Key format (source:businessId:operation)", () => {
    assert.equal(readBusinessKey("pos-store-01:order-123:earn"), "pos-store-01:order-123:earn");
    assert.equal(readBusinessKey("system:lot-42:expire"), "system:lot-42:expire");
    assert.equal(readBusinessKey("pos:Order-ABC:burn"), "pos:Order-ABC:burn");

    assertHttpError(() => readBusinessKey(undefined), 400, "INVALID_IDEMPOTENCY_KEY");
    assertHttpError(() => readBusinessKey(""), 400, "INVALID_IDEMPOTENCY_KEY");
    assertHttpError(() => readBusinessKey("single-segment"), 400, "INVALID_IDEMPOTENCY_KEY");
    assertHttpError(() => readBusinessKey("only:two"), 400, "INVALID_IDEMPOTENCY_KEY");
    assertHttpError(() => readBusinessKey("pos::earn"), 400, "INVALID_IDEMPOTENCY_KEY");
    assertHttpError(() => readBusinessKey("pos:order 1:earn"), 400, "INVALID_IDEMPOTENCY_KEY");
    assertHttpError(() => readBusinessKey("pos:order\n1:earn"), 400, "INVALID_IDEMPOTENCY_KEY");
    assertHttpError(() => readBusinessKey(`a:${"x".repeat(255)}:earn`), 400, "INVALID_IDEMPOTENCY_KEY");
  });

  it("rejects client-provided allocations, merchantId spoof, and partial reversal amount", () => {
    assertHttpError(
      () =>
        readEarnPayload({
          amount: "10",
          expiresAt: null,
          source: "pos",
          referenceId: "ord-1",
          merchantId: 999,
        }),
      400,
      "INVALID_INPUT",
    );

    assertHttpError(
      () =>
        readBurnPayload({
          amount: "10",
          source: "pos",
          referenceId: "ord-1",
          allocations: [{ lotId: 1, amount: "10" }],
        }),
      400,
      "INVALID_INPUT",
    );

    assertHttpError(
      () =>
        readReversePayload({
          originalLedgerId: 10,
          source: "pos",
          referenceId: "ref-1",
          amount: "5",
        }),
      400,
      "INVALID_INPUT",
    );

    // Earn requires explicit expiresAt (null or ISO UTC)
    assertHttpError(
      () => readEarnPayload({ amount: "10", source: "pos", referenceId: "ord-1" }),
      400,
      "INVALID_EXPIRY",
    );
  });

  it("validates Adjust payloads and query filters", () => {
    // Missing reason rejected
    assertHttpError(() => readAdjustPayload({ amount: "10" }), 400, "REASON_REQUIRED");
    assertHttpError(() => readAdjustPayload({ amount: "10", reason: "   " }), 400, "REASON_REQUIRED");

    // Negative adjustment cannot specify expiresAt
    assertHttpError(
      () => readAdjustPayload({ amount: "-10", reason: "Correction", expiresAt: null }),
      400,
      "INVALID_INPUT",
    );

    // Positive adjustment allows omitted expiresAt (policy fallback) or explicit null/ISO
    const omitExpiry = readAdjustPayload({ amount: "10", reason: "Goodwill" });
    assert.equal(omitExpiry.expiresAt, undefined);
    const nullExpiry = readAdjustPayload({ amount: "10", reason: "Goodwill", expiresAt: null });
    assert.equal(nullExpiry.expiresAt, null);

    // Query filters
    assert.deepEqual(readLedgerQueryFilter({ type: "EARN" }), { type: "EARN" });
    assertHttpError(() => readLedgerQueryFilter({ type: "INVALID" }), 400, "INVALID_INPUT");
    assert.deepEqual(readLotQueryFilter({ status: "ACTIVE" }), { status: "ACTIVE" });
    assertHttpError(() => readLotQueryFilter({ status: "UNKNOWN" }), 400, "INVALID_INPUT");
  });

  it("normalizes decimals in canonical request hash (12.50 === 12.5) and distinguishes semantic changes", () => {
    const h1 = computePointRequestHash({
      operation: "EARN",
      customerId: 42,
      amount: parseStrictPositivePointDecimal("12.50").toString(),
      expiresAt: null,
      source: "pos",
      referenceId: "ord-1",
    });
    const h2 = computePointRequestHash({
      operation: "EARN",
      customerId: 42,
      amount: parseStrictPositivePointDecimal("12.5").toString(),
      expiresAt: null,
      source: "pos",
      referenceId: "ord-1",
    });
    const h3 = computePointRequestHash({
      operation: "EARN",
      customerId: 42,
      amount: parseStrictPositivePointDecimal("12.51").toString(),
      expiresAt: null,
      source: "pos",
      referenceId: "ord-1",
    });
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
  });

  it("enforces Phase 3 API key scopes and Owner-only adjust permission", () => {
    assert.ok(API_KEY_SCOPES.includes(API_KEY_SCOPE.POINTS_READ));
    assert.ok(API_KEY_SCOPES.includes(API_KEY_SCOPE.POINTS_EARN));
    assert.ok(API_KEY_SCOPES.includes(API_KEY_SCOPE.POINTS_BURN));
    assert.ok(API_KEY_SCOPES.includes(API_KEY_SCOPE.POINTS_REVERSE));

    const owner = { merchantId: 1, merchantIsActive: true, isOwner: true };
    const staff = { merchantId: 1, merchantIsActive: true, isOwner: false };

    assert.equal(hasPermission(owner, PERMISSION.LOYALTY_POINTS_READ), true);
    assert.equal(hasPermission(owner, PERMISSION.LOYALTY_POINTS_ADJUST), true);
    assert.equal(hasPermission(staff, PERMISSION.LOYALTY_POINTS_READ), true);
    assert.equal(hasPermission(staff, PERMISSION.LOYALTY_POINTS_ADJUST), false);
  });
});
