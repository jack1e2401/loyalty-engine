import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../apps/backend/src/lib/http-error.js";
import { readTierHistoryQueryFilter } from "../../../../apps/backend/src/modules/loyalty/tiers/tiers.queries.js";

describe("Tier History query filter validation", () => {
  it("parses valid reason, seasonNumber, customerId, and strict ISO timestamps", () => {
    const filter = readTierHistoryQueryFilter({
      reason: "SEASON_RESET",
      seasonNumber: "2",
      customerId: "42",
      from: "2026-02-28T00:00:00Z",
      to: "2026-03-01T23:59:59+07:00",
    });

    assert.equal(filter.reason, "SEASON_RESET");
    assert.equal(filter.seasonNumber, 2);
    assert.equal(filter.customerId, 42);
    assert.equal(filter.from?.toISOString(), "2026-02-28T00:00:00.000Z");
    assert.equal(filter.to?.toISOString(), "2026-03-01T16:59:59.000Z");
  });

  it("rejects invalid reason, non-positive IDs, calendar rollover dates, and inverted ranges", () => {
    const invalidInputs: Array<Record<string, unknown>> = [
      { reason: "UNKNOWN_REASON" },
      { seasonNumber: "0" },
      { seasonNumber: "-1" },
      { seasonNumber: "abc" },
      { customerId: "0" },
      { from: "2026-02-31T00:00:00Z" },
      { from: "2026-02-28T00:00:00" },
      { to: "not-a-date" },
      { from: "2026-03-10T00:00:00Z", to: "2026-03-09T00:00:00Z" },
    ];

    for (const query of invalidInputs) {
      assert.throws(
        () => readTierHistoryQueryFilter(query),
        (err: unknown) => err instanceof HttpError && err.statusCode === 400 && err.code === "INVALID_INPUT",
      );
    }
  });
});
