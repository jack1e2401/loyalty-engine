import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import type { Prisma } from "../../../generated/prisma/client.js";

export const POINT_DECIMAL_MAX_INTEGER_DIGITS = 26;
export const POINT_DECIMAL_MAX_SCALE = 12;

const MAX_DECIMAL_38_12 = FixedDecimal.parse("99999999999999999999999999.999999999999");
const MIN_DECIMAL_38_12 = FixedDecimal.parse("-99999999999999999999999999.999999999999");

const STRICT_DECIMAL_REGEX = /^[+-]?\d+(?:\.\d+)?$/;

/**
 * Strictly parses a decimal string for Point Engine inputs:
 * - Rejects JSON numbers, booleans, null, objects, NaN, Infinity, scientific notation.
 * - Rejects > 26 significant integer digits or > 12 fractional digits (no silent rounding).
 */
export function parseStrictPointDecimal(raw: unknown, errorCode = "INVALID_POINT_AMOUNT"): FixedDecimal {
  if (typeof raw !== "string") {
    throw new HttpError(400, errorCode);
  }
  const input = raw.trim();
  if (input.length === 0 || !STRICT_DECIMAL_REGEX.test(input)) {
    throw new HttpError(400, errorCode);
  }

  const unsigned = input.startsWith("-") || input.startsWith("+") ? input.slice(1) : input;
  const [rawIntPart = "0", fracPart = ""] = unsigned.split(".");

  if (fracPart.length > POINT_DECIMAL_MAX_SCALE) {
    throw new HttpError(400, errorCode);
  }

  const normalizedInt = rawIntPart.replace(/^0+/, "");
  if (normalizedInt.length > POINT_DECIMAL_MAX_INTEGER_DIGITS) {
    throw new HttpError(400, errorCode);
  }

  const value = FixedDecimal.parse(input);
  assertWithinDecimal38_12(value, errorCode);
  return value;
}

export function parseStrictPositivePointDecimal(raw: unknown, errorCode = "INVALID_POINT_AMOUNT"): FixedDecimal {
  const value = parseStrictPointDecimal(raw, errorCode);
  if (!value.isPositive()) {
    throw new HttpError(400, errorCode);
  }
  return value;
}

export function parseStrictNonZeroPointDecimal(raw: unknown, errorCode = "INVALID_POINT_AMOUNT"): FixedDecimal {
  const value = parseStrictPointDecimal(raw, errorCode);
  if (value.isZero()) {
    throw new HttpError(400, errorCode);
  }
  return value;
}

export function assertWithinDecimal38_12(value: FixedDecimal, errorCode = "POINT_AMOUNT_OVERFLOW"): void {
  if (value.gt(MAX_DECIMAL_38_12) || value.lt(MIN_DECIMAL_38_12)) {
    throw new HttpError(400, errorCode);
  }
}

export function dbDecimalToFixed(value: Prisma.Decimal | string): FixedDecimal {
  const str = typeof value === "string" ? value : value.toString();
  return FixedDecimal.parse(str);
}

export function formatPointDecimal(value: FixedDecimal | Prisma.Decimal | string): string {
  if (value instanceof FixedDecimal) {
    return value.toString();
  }
  return dbDecimalToFixed(value).toString();
}
