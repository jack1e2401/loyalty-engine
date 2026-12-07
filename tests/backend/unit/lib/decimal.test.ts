import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";

describe("FixedDecimal", () => {
  it("parses and formats integers and decimals without trailing zeros", () => {
    assert.equal(FixedDecimal.parse("10000").toString(), "10000");
    assert.equal(FixedDecimal.parse("1.5000").toString(), "1.5");
    assert.equal(FixedDecimal.parse("0.000").toString(), "0");
    assert.equal(FixedDecimal.parse("-25.2500").toString(), "-25.25");
  });

  it("performs ROUND_HALF_UP division and multiplication at scale 12", () => {
    const a = FixedDecimal.parse("100");
    const b = FixedDecimal.parse("3");
    const third = a.div(b);
    assert.equal(third.toString(), "33.333333333333");

    const two = FixedDecimal.parse("2");
    const rounded = two.div(b);
    assert.equal(rounded.toString(), "0.666666666667");

    assert.equal(FixedDecimal.parse("100.5").mul(FixedDecimal.parse("1.5")).toString(), "150.75");
  });
});
