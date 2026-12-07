import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateEarnPreview } from "../../../../../apps/backend/src/modules/loyalty/program/program.evaluator.js";
import { parseProgramConfig } from "../../../../../apps/backend/src/modules/loyalty/program/program.validation.js";

describe("Pure Earn Evaluator", () => {
  const baseConfig = parseProgramConfig({
    earn: {
      base: { amountPerPoint: "10000" },
      cap: null,
      rules: [
        {
          code: "ADD_40",
          conditions: [{ field: "CHANNEL", operator: "EQ", value: "POS" }],
          effect: { type: "ADD_POINTS", value: "40" },
        },
        {
          code: "MULT_2",
          conditions: [{ field: "DAY_OF_WEEK", operator: "IN", value: ["SATURDAY", "SUNDAY"] }],
          effect: { type: "MULTIPLY_POINTS", value: "2" },
        },
      ],
    },
    expiration: { mode: "NEVER", expiryDays: null },
    qualification: { mode: "POINTS", sources: ["BASE", "TIER_BONUS", "CONDITIONAL_BONUS"] },
    tiers: [
      { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1" },
      { code: "GOLD", name: "Gold", threshold: "5000", multiplier: "1.5" },
    ],
    season: { enabled: false, durationMonths: null, resetMapping: null },
  });

  it("picks Best Reward Wins without stacking rules", () => {
    // 2027-01-10 is Sunday
    const result = evaluateEarnPreview(
      baseConfig,
      {
        policySource: "ACTIVE",
        transaction: { amount: "1000000", channel: "POS", externalBranchId: "B01" },
        tierCode: "GOLD",
        evaluationAt: new Date("2027-01-10T10:00:00Z"),
      },
      1,
    );

    // Base = 100, Tier = +50 -> Baseline 150. ADD_40 = 190, MULT_2 = 300. Winner = 300.
    assert.equal(result.basePoints, "100");
    assert.equal(result.tierBonusPoints, "50");
    assert.equal(result.conditionalBonusPoints, "150");
    assert.equal(result.winningRuleCode, "MULT_2");
    assert.equal(result.totalPoints, "300");
    assert.deepEqual(result.matchedRuleCodes, ["ADD_40", "MULT_2"]);
  });

  it("applies cap by trimming conditionalBonus -> tierBonus -> basePoints", () => {
    const cappedConfig = parseProgramConfig({
      ...baseConfig,
      earn: { ...baseConfig.earn, cap: "120" },
    });

    const result = evaluateEarnPreview(
      cappedConfig,
      {
        policySource: "ACTIVE",
        transaction: { amount: "1000000", channel: "POS", externalBranchId: null },
        tierCode: "GOLD",
        evaluationAt: new Date("2027-01-10T10:00:00Z"),
      },
      1,
    );

    assert.equal(result.appliedCap, "120");
    assert.equal(result.totalPoints, "120");
    assert.equal(result.conditionalBonusPoints, "0");
    assert.equal(result.tierBonusPoints, "20");
    assert.equal(result.basePoints, "100");
  });

  it("prevents rules from reducing baseline and breaks ties by declaration order", () => {
    const tieConfig = parseProgramConfig({
      ...baseConfig,
      earn: {
        base: { amountPerPoint: "10000" },
        cap: null,
        rules: [
          {
            code: "SHRINK",
            conditions: [{ field: "AMOUNT", operator: "GTE", value: "100" }],
            effect: { type: "MULTIPLY_POINTS", value: "0.5" },
          },
          {
            code: "FIRST_TIE",
            conditions: [{ field: "AMOUNT", operator: "GTE", value: "100" }],
            effect: { type: "ADD_POINTS", value: "50" },
          },
          {
            code: "SECOND_TIE",
            conditions: [{ field: "AMOUNT", operator: "GTE", value: "100" }],
            effect: { type: "ADD_POINTS", value: "50" },
          },
        ],
      },
    });

    const result = evaluateEarnPreview(
      tieConfig,
      {
        policySource: "ACTIVE",
        transaction: { amount: "1000000", channel: null, externalBranchId: null },
        tierCode: "BRONZE",
        evaluationAt: new Date("2027-01-11T10:00:00Z"),
      },
      1,
    );

    assert.equal(result.winningRuleCode, "FIRST_TIE");
    assert.equal(result.totalPoints, "150");
  });

  it("preserves decimal precision in intermediate calculations", () => {
    const result = evaluateEarnPreview(
      baseConfig,
      {
        policySource: "ACTIVE",
        transaction: { amount: "15500", channel: null, externalBranchId: null },
        tierCode: "GOLD",
        evaluationAt: new Date("2027-01-11T10:00:00Z"),
      },
      1,
    );

    // 15500 / 10000 = 1.55; * 1.5 = 2.325; tierBonus = 0.775
    assert.equal(result.basePoints, "1.55");
    assert.equal(result.tierBonusPoints, "0.775");
    assert.equal(result.totalPoints, "2.325");
  });
});
