import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import type {
  PreviewBreakdown,
  QualificationMode,
  QualificationSource,
} from "../program/program.types.js";
import type { MembershipQualificationProgressDto } from "./tiers.types.js";

export const SPEND_QUALIFICATION_CURRENCY = "VND";

/**
 * Adds `months` calendar months in UTC, clamping the day of month to the last
 * valid day of the target month (e.g. Jan 31 + 1 month -> Feb 28/29).
 */
export function addUtcCalendarMonthsClamped(baseDate: Date, months: number): Date {
  if (!Number.isInteger(months) || months < 1) {
    throw new HttpError(400, "INVALID_LOYALTY_CONFIG");
  }
  const baseYear = baseDate.getUTCFullYear();
  const baseMonth = baseDate.getUTCMonth();
  const baseDay = baseDate.getUTCDate();

  const totalMonths = baseYear * 12 + baseMonth + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths % 12;

  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(baseDay, lastDayOfTargetMonth);

  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      clampedDay,
      baseDate.getUTCHours(),
      baseDate.getUTCMinutes(),
      baseDate.getUTCSeconds(),
      baseDate.getUTCMilliseconds(),
    ),
  );
}

export function computeOrderPaidQualificationDelta(params: {
  mode: QualificationMode;
  sources: readonly QualificationSource[];
  breakdown: PreviewBreakdown;
  paidAmount: FixedDecimal;
  currency: string;
}): FixedDecimal {
  if (params.mode === "NONE") {
    return FixedDecimal.ZERO;
  }

  if (params.mode === "SPEND") {
    if (params.currency !== SPEND_QUALIFICATION_CURRENCY) {
      throw new HttpError(400, "UNSUPPORTED_QUALIFICATION_CURRENCY", false);
    }
    return params.paidAmount;
  }

  // POINTS mode: sum only implemented order-level sources from post-cap breakdown.
  let delta = FixedDecimal.ZERO;
  const sourceSet = new Set(params.sources);
  if (sourceSet.has("BASE")) {
    delta = delta.add(FixedDecimal.parse(params.breakdown.basePoints));
  }
  if (sourceSet.has("TIER_BONUS")) {
    delta = delta.add(FixedDecimal.parse(params.breakdown.tierBonusPoints));
  }
  if (sourceSet.has("CONDITIONAL_BONUS")) {
    delta = delta.add(FixedDecimal.parse(params.breakdown.conditionalBonusPoints));
  }
  return delta;
}

export function resolveTierForQualification<
  T extends { threshold: { toString(): string } },
>(tiers: readonly T[], qualificationValue: FixedDecimal): T | null {
  if (tiers.length === 0) return null;

  let best: T | null = null;
  let bestThreshold: FixedDecimal | null = null;

  for (const tier of tiers) {
    const threshold = FixedDecimal.parse(tier.threshold.toString());
    if (threshold.lte(qualificationValue)) {
      if (bestThreshold === null || threshold.gt(bestThreshold)) {
        best = tier;
        bestThreshold = threshold;
      }
    }
  }

  return best;
}

export function buildQualificationProgress(params: {
  mode: QualificationMode;
  qualificationValue: FixedDecimal;
  tiers: ReadonlyArray<{ code: string; threshold: { toString(): string } }>;
  seasonNumber: number | null;
  nextResetAt: Date | null;
}): MembershipQualificationProgressDto {
  if (params.mode === "NONE") {
    return {
      mode: "NONE",
      value: "0",
      unit: null,
      seasonNumber: null,
      nextResetAt: null,
      nextTier: null,
      remaining: null,
    };
  }

  const unit = params.mode === "POINTS" ? "POINTS" : "VND";
  const sortedTiers = [...params.tiers]
    .map((t) => ({
      code: t.code,
      thresholdDec: FixedDecimal.parse(t.threshold.toString()),
    }))
    .sort((a, b) => a.thresholdDec.cmp(b.thresholdDec));

  const next = sortedTiers.find((t) => t.thresholdDec.gt(params.qualificationValue)) ?? null;

  return {
    mode: params.mode,
    value: params.qualificationValue.toString(),
    unit,
    seasonNumber: params.seasonNumber,
    nextResetAt: params.nextResetAt ? params.nextResetAt.toISOString() : null,
    nextTier: next
      ? {
          code: next.code,
          threshold: next.thresholdDec.toString(),
        }
      : null,
    remaining: next ? next.thresholdDec.sub(params.qualificationValue).toString() : null,
  };
}
