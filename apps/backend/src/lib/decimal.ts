const SCALE = 12;
const SCALE_FACTOR = 10n ** BigInt(SCALE);

/**
 * Exact fixed-point decimal with 12 fractional digits and ROUND_HALF_UP semantics,
 * matching DECIMAL(38, 12) persistence without floating-point precision loss.
 */
export class FixedDecimal {
  private constructor(private readonly scaled: bigint) {}

  static readonly ZERO = new FixedDecimal(0n);
  static readonly ONE = new FixedDecimal(SCALE_FACTOR);

  static parse(raw: string | number): FixedDecimal {
    const input = typeof raw === "number" ? raw.toString() : raw.trim();
    if (!/^[+-]?\d+(\.\d+)?$/.test(input)) {
      throw new Error(`Invalid decimal value: ${raw}`);
    }

    const negative = input.startsWith("-");
    const unsigned = input.startsWith("-") || input.startsWith("+") ? input.slice(1) : input;
    const [intPart = "0", fracPart = ""] = unsigned.split(".");

    const paddedFrac = fracPart.slice(0, SCALE).padEnd(SCALE, "0");
    let scaled = BigInt(intPart) * SCALE_FACTOR + BigInt(paddedFrac);

    if (fracPart.length > SCALE) {
      const nextDigit = Number(fracPart[SCALE]);
      if (nextDigit >= 5) {
        scaled += 1n;
      }
    }

    return new FixedDecimal(negative && scaled !== 0n ? -scaled : scaled);
  }

  static tryParse(raw: unknown): FixedDecimal | null {
    if (typeof raw !== "string" && typeof raw !== "number") return null;
    try {
      return FixedDecimal.parse(raw);
    } catch {
      return null;
    }
  }

  add(other: FixedDecimal): FixedDecimal {
    return new FixedDecimal(this.scaled + other.scaled);
  }

  sub(other: FixedDecimal): FixedDecimal {
    return new FixedDecimal(this.scaled - other.scaled);
  }

  mul(other: FixedDecimal): FixedDecimal {
    return new FixedDecimal(divideRoundHalfUp(this.scaled * other.scaled, SCALE_FACTOR));
  }

  div(other: FixedDecimal): FixedDecimal {
    if (other.scaled === 0n) {
      throw new Error("Division by zero");
    }
    return new FixedDecimal(divideRoundHalfUp(this.scaled * SCALE_FACTOR, other.scaled));
  }

  cmp(other: FixedDecimal): -1 | 0 | 1 {
    if (this.scaled < other.scaled) return -1;
    if (this.scaled > other.scaled) return 1;
    return 0;
  }

  eq(other: FixedDecimal): boolean {
    return this.scaled === other.scaled;
  }

  gt(other: FixedDecimal): boolean {
    return this.scaled > other.scaled;
  }

  gte(other: FixedDecimal): boolean {
    return this.scaled >= other.scaled;
  }

  lt(other: FixedDecimal): boolean {
    return this.scaled < other.scaled;
  }

  lte(other: FixedDecimal): boolean {
    return this.scaled <= other.scaled;
  }

  isZero(): boolean {
    return this.scaled === 0n;
  }

  isNegative(): boolean {
    return this.scaled < 0n;
  }

  isPositive(): boolean {
    return this.scaled > 0n;
  }

  static min(a: FixedDecimal, b: FixedDecimal): FixedDecimal {
    return a.lte(b) ? a : b;
  }

  static max(a: FixedDecimal, b: FixedDecimal): FixedDecimal {
    return a.gte(b) ? a : b;
  }

  toString(): string {
    if (this.scaled === 0n) return "0";
    const negative = this.scaled < 0n;
    const abs = negative ? -this.scaled : this.scaled;
    const intPart = abs / SCALE_FACTOR;
    const fracPart = abs % SCALE_FACTOR;
    const sign = negative ? "-" : "";
    if (fracPart === 0n) {
      return `${sign}${intPart.toString()}`;
    }
    const fracStr = fracPart.toString().padStart(SCALE, "0").replace(/0+$/, "");
    return `${sign}${intPart.toString()}.${fracStr}`;
  }
}

function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const negative = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;
  if (rounded === 0n) return 0n;
  return negative ? -rounded : rounded;
}
