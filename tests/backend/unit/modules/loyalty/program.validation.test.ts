import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import {
  areProgramConfigsEqual,
  parseProgramConfig,
} from "../../../../../apps/backend/src/modules/loyalty/program/program.validation.js";

function validPointsConfig() {
  return {
    earn: {
      base: { amountPerPoint: "10000" },
      cap: null,
      rules: [
        {
          code: "WEEKEND_BONUS",
          name: "Weekend 2x",
          conditions: [{ field: "DAY_OF_WEEK", operator: "IN", value: ["SATURDAY", "SUNDAY"] }],
          effect: { type: "MULTIPLY_POINTS", value: "2" },
        },
      ],
    },
    expiration: { mode: "ROLLING", expiryDays: 365 },
    qualification: { mode: "POINTS", sources: ["BASE", "TIER_BONUS", "CONDITIONAL_BONUS"] },
    tiers: [
      { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1" },
      { code: "SILVER", name: "Silver", threshold: "1000", multiplier: "1.2" },
      { code: "GOLD", name: "Gold", threshold: "5000", multiplier: "1.5" },
    ],
    season: { enabled: false, durationMonths: null, resetMapping: null },
  };
}

describe("Loyalty Program config validation", () => {
  it("normalizes valid POINTS config and detects canonical equality", () => {
    const a = parseProgramConfig(validPointsConfig());
    const b = parseProgramConfig({
      ...validPointsConfig(),
      tiers: [
        { code: "gold", name: "Gold", threshold: "5000.00", multiplier: "1.50" },
        { code: "bronze", name: "Bronze", threshold: "0", multiplier: "1.0" },
        { code: "silver", name: "Silver", threshold: "1000", multiplier: "1.2" },
      ],
      qualification: { mode: "POINTS", sources: ["CONDITIONAL_BONUS", "BASE", "TIER_BONUS"] },
    });
    assert.equal(areProgramConfigsEqual(a, b), true);
    assert.equal(a.tiers[0]?.code, "BRONZE");
  });

  it("rejects multiplier < 1, > 1000, or exceeding 4 decimal places", () => {
    for (const bad of ["0", "-1", "0.5", "1000.1", "1.12345"]) {
      const cfg = validPointsConfig();
      cfg.tiers[1]!.multiplier = bad;
      assert.throws(
        () => parseProgramConfig(cfg),
        (err: unknown) => err instanceof HttpError && err.code === "INVALID_LOYALTY_CONFIG",
      );
    }

    const okCfg = validPointsConfig();
    okCfg.tiers[1]!.multiplier = "1.1234";
    okCfg.tiers[2]!.multiplier = "1.5000";
    const parsed = parseProgramConfig(okCfg);
    assert.equal(parsed.tiers[1]?.multiplier, "1.1234");
    assert.equal(parsed.tiers[2]?.multiplier, "1.5");
  });

  it("rejects missing default tier (threshold 0) or duplicate threshold", () => {
    const missingDefault = validPointsConfig();
    missingDefault.tiers[0]!.threshold = "100";
    assert.throws(
      () => parseProgramConfig(missingDefault),
      (err: unknown) => err instanceof HttpError && err.code === "INVALID_LOYALTY_CONFIG",
    );

    const dupThreshold = validPointsConfig();
    dupThreshold.tiers[2]!.threshold = "1000";
    assert.throws(
      () => parseProgramConfig(dupThreshold),
      (err: unknown) => err instanceof HttpError && err.code === "INVALID_LOYALTY_CONFIG",
    );
  });

  it("rejects ROLLING without valid expiryDays and NEVER with expiryDays", () => {
    const rollingNoDays = validPointsConfig();
    rollingNoDays.expiration = { mode: "ROLLING", expiryDays: null as unknown as number };
    assert.throws(() => parseProgramConfig(rollingNoDays));

    const neverWithDays = validPointsConfig();
    neverWithDays.expiration = { mode: "NEVER", expiryDays: 30 };
    assert.throws(() => parseProgramConfig(neverWithDays));
  });

  it("rejects season resetMapping that upgrades a tier", () => {
    const cfg = validPointsConfig();
    cfg.season = {
      enabled: true,
      durationMonths: 3,
      resetMapping: {
        BRONZE: "SILVER",
        SILVER: "BRONZE",
        GOLD: "SILVER",
      } as unknown as null,
    };
    assert.throws(
      () => parseProgramConfig(cfg),
      (err: unknown) => err instanceof HttpError && err.code === "INVALID_LOYALTY_CONFIG",
    );
  });

  it("accepts valid seasonal mapping (keep or downgrade only) and NONE mode", () => {
    const seasonal = validPointsConfig();
    seasonal.season = {
      enabled: true,
      durationMonths: 3,
      resetMapping: {
        BRONZE: "BRONZE",
        SILVER: "BRONZE",
        GOLD: "SILVER",
      } as unknown as null,
    };
    const parsedSeasonal = parseProgramConfig(seasonal);
    assert.equal(parsedSeasonal.season.enabled, true);

    const noneCfg = {
      earn: { base: { amountPerPoint: "10000" }, cap: null, rules: [] },
      expiration: { mode: "NEVER", expiryDays: null },
      qualification: { mode: "NONE", sources: [] },
      tiers: [],
      season: { enabled: false, durationMonths: null, resetMapping: null },
    };
    const parsedNone = parseProgramConfig(noneCfg);
    assert.equal(parsedNone.qualification.mode, "NONE");
    assert.deepEqual(parsedNone.tiers, []);
  });
});
