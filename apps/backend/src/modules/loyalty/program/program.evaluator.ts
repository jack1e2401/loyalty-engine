import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import {
  DAYS_OF_WEEK,
  type EarnRuleCondition,
  type LoyaltyProgramConfig,
  type PreviewBreakdown,
  type PreviewInput,
} from "./program.types.js";

function matchesCondition(condition: EarnRuleCondition, input: PreviewInput): boolean {
  if (condition.field === "AMOUNT") {
    const txAmount = FixedDecimal.parse(input.transaction.amount);
    const targetAmount = FixedDecimal.parse(condition.value as string);
    switch (condition.operator) {
      case "EQ":
        return txAmount.eq(targetAmount);
      case "NEQ":
        return !txAmount.eq(targetAmount);
      case "GT":
        return txAmount.gt(targetAmount);
      case "GTE":
        return txAmount.gte(targetAmount);
      case "LT":
        return txAmount.lt(targetAmount);
      case "LTE":
        return txAmount.lte(targetAmount);
      default:
        return false;
    }
  }

  let actualValue: string | null = null;
  if (condition.field === "CHANNEL") {
    actualValue = input.transaction.channel;
  } else if (condition.field === "EXTERNAL_BRANCH_ID") {
    actualValue = input.transaction.externalBranchId;
  } else if (condition.field === "DAY_OF_WEEK") {
    // Phase 2 evaluates DAY_OF_WEEK in UTC based on evaluationAt.
    actualValue = DAYS_OF_WEEK[input.evaluationAt.getUTCDay()] ?? null;
  }

  if (actualValue === null) {
    return condition.operator === "NEQ";
  }

  if (condition.operator === "EQ") {
    return actualValue === condition.value;
  }
  if (condition.operator === "NEQ") {
    return actualValue !== condition.value;
  }
  if (condition.operator === "IN") {
    return Array.isArray(condition.value) && condition.value.includes(actualValue);
  }
  return false;
}

export function evaluateEarnPreview(
  config: LoyaltyProgramConfig,
  input: PreviewInput,
  policyVersion: number | null,
): PreviewBreakdown {
  let resolvedTierCode: string | null = null;
  let tierMultiplier = FixedDecimal.ONE;

  if (config.qualification.mode === "NONE") {
    if (input.tierCode !== null) {
      throw new HttpError(400, "INVALID_LOYALTY_CONFIG");
    }
  } else {
    const targetTier = input.tierCode
      ? config.tiers.find((tier) => tier.code === input.tierCode)
      : config.tiers[0];
    if (!targetTier) {
      throw new HttpError(400, "INVALID_LOYALTY_CONFIG");
    }
    resolvedTierCode = targetTier.code;
    tierMultiplier = FixedDecimal.parse(targetTier.multiplier);
  }

  const amount = FixedDecimal.parse(input.transaction.amount);
  const amountPerPoint = FixedDecimal.parse(config.earn.base.amountPerPoint);

  const rawBasePoints = amount.div(amountPerPoint);
  const baselinePoints = rawBasePoints.mul(tierMultiplier);
  const rawTierBonus = baselinePoints.sub(rawBasePoints);

  let bestTotal = baselinePoints;
  let winningRuleCode: string | null = null;
  const matchedRuleCodes: string[] = [];

  for (const rule of config.earn.rules) {
    const allMatch = rule.conditions.every((cond) => matchesCondition(cond, input));
    if (!allMatch) continue;
    matchedRuleCodes.push(rule.code);

    const effectVal = FixedDecimal.parse(rule.effect.value);
    const candidateTotal =
      rule.effect.type === "ADD_POINTS"
        ? baselinePoints.add(effectVal)
        : baselinePoints.mul(effectVal);

    // Best Reward Wins without stacking; strict '>' ensures declaration-order tie-breaking
    // and prevents any rule from reducing the baseline.
    if (candidateTotal.gt(bestTotal)) {
      bestTotal = candidateTotal;
      winningRuleCode = rule.code;
    }
  }

  const rawConditionalBonus = bestTotal.sub(baselinePoints);

  let basePoints = rawBasePoints;
  let tierBonusPoints = rawTierBonus;
  let conditionalBonusPoints = rawConditionalBonus;
  let totalPoints = bestTotal;
  let appliedCap: string | null = null;

  if (config.earn.cap !== null) {
    const capDec = FixedDecimal.parse(config.earn.cap);
    if (bestTotal.gt(capDec)) {
      appliedCap = capDec.toString();
      totalPoints = capDec;

      let excess = bestTotal.sub(capDec);

      if (conditionalBonusPoints.isPositive()) {
        const cutConditional = FixedDecimal.min(conditionalBonusPoints, excess);
        conditionalBonusPoints = conditionalBonusPoints.sub(cutConditional);
        excess = excess.sub(cutConditional);
      }

      if (tierBonusPoints.isPositive() && excess.isPositive()) {
        const cutTier = FixedDecimal.min(tierBonusPoints, excess);
        tierBonusPoints = tierBonusPoints.sub(cutTier);
        excess = excess.sub(cutTier);
      }

      if (basePoints.isPositive() && excess.isPositive()) {
        const cutBase = FixedDecimal.min(basePoints, excess);
        basePoints = basePoints.sub(cutBase);
      }
    }
  }

  return {
    policySource: input.policySource,
    policyVersion,
    tierCode: resolvedTierCode,
    tierMultiplier: tierMultiplier.toString(),
    basePoints: basePoints.toString(),
    tierBonusPoints: tierBonusPoints.toString(),
    conditionalBonusPoints: conditionalBonusPoints.toString(),
    winningRuleCode,
    appliedCap,
    totalPoints: totalPoints.toString(),
    matchedRuleCodes,
  };
}
