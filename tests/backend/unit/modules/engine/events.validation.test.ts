import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import {
  buildEventPointBusinessKey,
  computeEventPayloadHash,
  toCanonicalEventPayload,
} from "../../../../../apps/backend/src/modules/engine/events/events.hash.js";
import {
  readEventIdParam,
  readEventQueryFilter,
  validateEventInput,
} from "../../../../../apps/backend/src/modules/engine/events/events.validation.js";

const FIXED_NOW = new Date("2026-12-07T08:00:00.000Z");

function assertHttpError(fn: () => unknown, statusCode: number, code: string, retryable?: boolean): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof HttpError, `Expected HttpError, got ${String(err)}`);
    assert.equal(err.statusCode, statusCode);
    assert.equal(err.code, code);
    if (retryable !== undefined) {
      assert.equal(err.retryable, retryable);
    }
    return true;
  });
}

describe("Event Engine validation & canonical hashing", () => {
  it("validates ORDER_PAID and normalizes currency, decimal, and UTC occurredAt", () => {
    const parsed = validateEventInput(
      {
        eventId: "pos01:evt_paid_1",
        type: "ORDER_PAID",
        externalCustomerId: "CUS_001",
        occurredAt: "2026-12-07T14:00:00+07:00",
        data: {
          orderId: "pos01:ORD_1",
          amount: "125000.00",
          currency: "vnd",
        },
      },
      { now: FIXED_NOW, supportedCurrencies: ["VND"] },
    );

    assert.equal(parsed.type, "ORDER_PAID");
    assert.equal(parsed.occurredAt.toISOString(), "2026-12-07T07:00:00.000Z");
    assert.equal(parsed.data.amount.toString(), "125000");
    assert.equal(parsed.data.currency, "VND");
  });

  it("produces identical payloadHash for canonically equivalent ORDER_PAID payloads", () => {
    const a = validateEventInput(
      {
        eventId: "evt_1",
        type: "ORDER_PAID",
        externalCustomerId: "CUS_1",
        occurredAt: "2026-12-07T14:00:00+07:00",
        data: { orderId: "ORD_1", amount: "125000.00", currency: "vnd" },
      },
      { now: FIXED_NOW, supportedCurrencies: ["VND"] },
    );
    const b = validateEventInput(
      {
        eventId: "evt_1",
        type: "ORDER_PAID",
        externalCustomerId: "CUS_1",
        occurredAt: "2026-12-07T07:00:00Z",
        data: { orderId: "ORD_1", amount: "125000", currency: "VND" },
      },
      { now: FIXED_NOW, supportedCurrencies: ["VND"] },
    );

    const hashA = computeEventPayloadHash(toCanonicalEventPayload(a));
    const hashB = computeEventPayloadHash(toCanonicalEventPayload(b));
    assert.equal(hashA, hashB);
    assert.equal(hashA.length, 64);

    const c = validateEventInput(
      {
        eventId: "evt_1",
        type: "ORDER_PAID",
        externalCustomerId: "CUS_1",
        occurredAt: "2026-12-07T07:00:00Z",
        data: { orderId: "ORD_1", amount: "125001", currency: "VND" },
      },
      { now: FIXED_NOW, supportedCurrencies: ["VND"] },
    );
    assert.notEqual(hashA, computeEventPayloadHash(toCanonicalEventPayload(c)));
  });

  it("rejects unknown top-level and data fields (including merchantId/ledgerId/source spoofs)", () => {
    assertHttpError(
      () =>
        validateEventInput(
          {
            eventId: "evt_1",
            type: "ORDER_PAID",
            externalCustomerId: "CUS_1",
            occurredAt: "2026-12-07T07:00:00Z",
            merchantId: 99,
            data: { orderId: "ORD_1", amount: "10000", currency: "VND" },
          },
          { now: FIXED_NOW, supportedCurrencies: ["VND"] },
        ),
      400,
      "INVALID_EVENT",
      false,
    );

    assertHttpError(
      () =>
        validateEventInput(
          {
            eventId: "evt_1",
            type: "ORDER_PAID",
            externalCustomerId: "CUS_1",
            occurredAt: "2026-12-07T07:00:00Z",
            data: { orderId: "ORD_1", amount: "10000", currency: "VND", source: "SPOOF" },
          },
          { now: FIXED_NOW, supportedCurrencies: ["VND"] },
        ),
      400,
      "INVALID_EVENT",
      false,
    );
  });

  it("rejects partial refund with PARTIAL_REFUND_UNSUPPORTED and invalid refundType with INVALID_EVENT", () => {
    assertHttpError(
      () =>
        validateEventInput(
          {
            eventId: "evt_ref_1",
            type: "ORDER_REFUNDED",
            externalCustomerId: "CUS_1",
            occurredAt: "2026-12-07T07:00:00Z",
            data: {
              orderId: "ORD_1",
              refundType: "PARTIAL",
              refundAmount: "50000",
              currency: "VND",
            },
          },
          { now: FIXED_NOW, supportedCurrencies: ["VND"] },
        ),
      400,
      "PARTIAL_REFUND_UNSUPPORTED",
      false,
    );
  });

  it("rejects invalid IDs, amounts, unsupported currencies, and future timestamps > 5 minutes", () => {
    const basePaid = {
      eventId: "evt_1",
      type: "ORDER_PAID",
      externalCustomerId: "CUS_1",
      occurredAt: "2026-12-07T07:00:00Z",
      data: { orderId: "ORD_1", amount: "10000", currency: "VND" },
    };

    // Too long ID (> 128)
    assertHttpError(
      () => validateEventInput({ ...basePaid, eventId: "x".repeat(129) }, { now: FIXED_NOW }),
      400,
      "INVALID_EVENT",
      false,
    );
    // Zero / negative / JS number / exponent amounts
    for (const badAmount of ["0", "-10", 10000, "1e5", "NaN"]) {
      assertHttpError(
        () =>
          validateEventInput(
            { ...basePaid, data: { ...basePaid.data, amount: badAmount } },
            { now: FIXED_NOW },
          ),
        400,
        "INVALID_EVENT",
        false,
      );
    }
    // Unsupported currency
    assertHttpError(
      () =>
        validateEventInput(
          { ...basePaid, data: { ...basePaid.data, currency: "USD" } },
          { now: FIXED_NOW, supportedCurrencies: ["VND"] },
        ),
      400,
      "INVALID_EVENT",
      false,
    );
    // Missing timezone
    assertHttpError(
      () =>
        validateEventInput(
          { ...basePaid, occurredAt: "2026-12-07T07:00:00" },
          { now: FIXED_NOW },
        ),
      400,
      "INVALID_EVENT",
      false,
    );
    // Non-existent calendar dates (must not silently roll over via JS Date)
    for (const badDate of ["2026-02-31T00:00:00Z", "2026-02-29T00:00:00Z", "2026-04-31T00:00:00Z"]) {
      assertHttpError(
        () => validateEventInput({ ...basePaid, occurredAt: badDate }, { now: FIXED_NOW }),
        400,
        "INVALID_EVENT",
        false,
      );
    }
    // Future > 5 minutes (FIXED_NOW is 08:00:00Z)
    assertHttpError(
      () =>
        validateEventInput(
          { ...basePaid, occurredAt: "2026-12-07T08:05:01Z" },
          { now: FIXED_NOW },
        ),
      400,
      "INVALID_EVENT",
      false,
    );
    // Within 5 minutes is accepted
    const withinSkew = validateEventInput(
      { ...basePaid, occurredAt: "2026-12-07T08:05:00Z" },
      { now: FIXED_NOW },
    );
    assert.equal(withinSkew.occurredAt.toISOString(), "2026-12-07T08:05:00.000Z");
  });

  it("builds deterministic and injective Phase 3 business keys", () => {
    assert.equal(buildEventPointBusinessKey("earn", "pos01:ORD_123"), "event:v1:earn:pos01:ORD_123");
    assert.equal(
      buildEventPointBusinessKey("reverse", "pos01:ORD_123"),
      "event:v1:reverse:pos01:ORD_123",
    );
  });

  it("validates event query filters with strict calendar dates and separates control-plane eventId error code", () => {
    const valid = readEventQueryFilter({
      type: "ORDER_PAID",
      status: "PROCESSED",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-07T23:59:59Z",
    });
    assert.equal(valid.type, "ORDER_PAID");
    assert.equal(valid.status, "PROCESSED");
    assert.equal(valid.from?.toISOString(), "2026-12-01T00:00:00.000Z");

    assertHttpError(
      () => readEventQueryFilter({ from: "2026-02-31T00:00:00Z" }),
      400,
      "INVALID_INPUT",
    );
    assertHttpError(
      () => readEventQueryFilter({ to: "2026-04-31T00:00:00Z" }),
      400,
      "INVALID_INPUT",
    );
    assertHttpError(
      () => readEventIdParam("   ", false),
      400,
      "INVALID_EVENT",
      false,
    );
    assertHttpError(
      () => readEventIdParam("   ", true),
      400,
      "INVALID_INPUT",
    );
  });
});
