import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import { HttpError } from "../../../../apps/backend/src/lib/http-error.js";
import {
  addUtcCalendarMonthsClamped,
  buildQualificationProgress,
  computeOrderPaidQualificationDelta,
  resolveTierForQualification,
} from "../../../../apps/backend/src/modules/loyalty/tiers/tiers.math.js";
import type { PreviewBreakdown } from "../../../../apps/backend/src/modules/loyalty/program/program.types.js";

const SAMPLE_TIERS = [
  { code: "BRONZE", threshold: "0" },
  { code: "SILVER", threshold: "500" },
  { code: "GOLD", threshold: "1000" },
  { code: "PLATINUM", threshold: "2000" },
];

const SAMPLE_BREAKDOWN: PreviewBreakdown = {
  policySource: "ACTIVE",
  policyVersion: 1,
  tierCode: "SILVER",
  tierMultiplier: "1.2",
  basePoints: "100",
  tierBonusPoints: "20",
  conditionalBonusPoints: "50",
  winningRuleCode: "BONUS_50",
  appliedCap: null,
  totalPoints: "170",
  matchedRuleCodes: ["BONUS_50"],
};

describe("Tier Engine pure math", () => {
  it("adds UTC calendar months with end-of-month clamping and leap years", () => {
    assert.equal(
      addUtcCalendarMonthsClamped(new Date("2026-01-31T10:15:30.000Z"), 1).toISOString(),
      "2026-02-28T10:15:30.000Z",
    );
    assert.equal(
      addUtcCalendarMonthsClamped(new Date("2024-01-31T00:00:00.000Z"), 1).toISOString(),
      "2024-02-29T00:00:00.000Z",
    );
    assert.equal(
      addUtcCalendarMonthsClamped(new Date("2026-03-31T23:59:59.000Z"), 1).toISOString(),
      "2026-04-30T23:59:59.000Z",
    );
    assert.equal(
      addUtcCalendarMonthsClamped(new Date("2026-11-15T08:00:00.000Z"), 3).toISOString(),
      "2027-02-15T08:00:00.000Z",
    );
  });

  it("computes POINTS qualification delta strictly from selected post-cap breakdown components", () => {
    const baseOnly = computeOrderPaidQualificationDelta({
      mode: "POINTS",
      sources: ["BASE"],
      breakdown: SAMPLE_BREAKDOWN,
      paidAmount: FixedDecimal.parse("1000000"),
      currency: "VND",
    });
    assert.equal(baseOnly.toString(), "100");

    const baseAndTier = computeOrderPaidQualificationDelta({
      mode: "POINTS",
      sources: ["BASE", "TIER_BONUS", "MISSION"],
      breakdown: SAMPLE_BREAKDOWN,
      paidAmount: FixedDecimal.parse("1000000"),
      currency: "VND",
    });
    assert.equal(baseAndTier.toString(), "120");

    const allOrderSources = computeOrderPaidQualificationDelta({
      mode: "POINTS",
      sources: ["BASE", "TIER_BONUS", "CONDITIONAL_BONUS"],
      breakdown: SAMPLE_BREAKDOWN,
      paidAmount: FixedDecimal.parse("1000000"),
      currency: "VND",
    });
    assert.equal(allOrderSources.toString(), "170");
  });

  it("computes SPEND and NONE qualification deltas and rejects non-VND SPEND", () => {
    const spendDelta = computeOrderPaidQualificationDelta({
      mode: "SPEND",
      sources: [],
      breakdown: SAMPLE_BREAKDOWN,
      paidAmount: FixedDecimal.parse("1250000.5"),
      currency: "VND",
    });
    assert.equal(spendDelta.toString(), "1250000.5");

    const noneDelta = computeOrderPaidQualificationDelta({
      mode: "NONE",
      sources: [],
      breakdown: SAMPLE_BREAKDOWN,
      paidAmount: FixedDecimal.parse("1000000"),
      currency: "USD",
    });
    assert.equal(noneDelta.toString(), "0");

    assert.throws(
      () =>
        computeOrderPaidQualificationDelta({
          mode: "SPEND",
          sources: [],
          breakdown: SAMPLE_BREAKDOWN,
          paidAmount: FixedDecimal.parse("100"),
          currency: "USD",
        }),
      (err: unknown) => err instanceof HttpError && err.statusCode === 400 && err.code === "UNSUPPORTED_QUALIFICATION_CURRENCY",
    );
  });

  it("resolves highest qualifying tier including exact thresholds and multi-tier leaps", () => {
    assert.equal(resolveTierForQualification(SAMPLE_TIERS, FixedDecimal.parse("0"))?.code, "BRONZE");
    assert.equal(resolveTierForQualification(SAMPLE_TIERS, FixedDecimal.parse("499.999999999999"))?.code, "BRONZE");
    assert.equal(resolveTierForQualification(SAMPLE_TIERS, FixedDecimal.parse("500"))?.code, "SILVER");
    assert.equal(resolveTierForQualification(SAMPLE_TIERS, FixedDecimal.parse("1999.5"))?.code, "GOLD");
    assert.equal(resolveTierForQualification(SAMPLE_TIERS, FixedDecimal.parse("2000"))?.code, "PLATINUM");
    assert.equal(resolveTierForQualification([], FixedDecimal.parse("1000")), null);
  });

  it("builds qualification progress for NONE, intermediate, and highest tiers", () => {
    const noneProgress = buildQualificationProgress({
      mode: "NONE",
      qualificationValue: FixedDecimal.parse("999"),
      tiers: [],
      seasonNumber: 1,
      nextResetAt: new Date("2027-01-01T00:00:00.000Z"),
    });
    assert.deepEqual(noneProgress, {
      mode: "NONE",
      value: "0",
      unit: null,
      seasonNumber: null,
      nextResetAt: null,
      nextTier: null,
      remaining: null,
    });

    const silverProgress = buildQualificationProgress({
      mode: "POINTS",
      qualificationValue: FixedDecimal.parse("900"),
      tiers: SAMPLE_TIERS,
      seasonNumber: 1,
      nextResetAt: new Date("2027-01-01T00:00:00.000Z"),
    });
    assert.deepEqual(silverProgress, {
      mode: "POINTS",
      value: "900",
      unit: "POINTS",
      seasonNumber: 1,
      nextResetAt: "2027-01-01T00:00:00.000Z",
      nextTier: { code: "GOLD", threshold: "1000" },
      remaining: "100",
    });

    const platProgress = buildQualificationProgress({
      mode: "SPEND",
      qualificationValue: FixedDecimal.parse("2500"),
      tiers: SAMPLE_TIERS,
      seasonNumber: null,
      nextResetAt: null,
    });
    assert.deepEqual(platProgress, {
      mode: "SPEND",
      value: "2500",
      unit: "VND",
      seasonNumber: null,
      nextResetAt: null,
      nextTier: null,
      remaining: null,
    });
  });
});
