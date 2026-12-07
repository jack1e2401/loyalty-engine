export const QUALIFICATION_MODES = ["POINTS", "SPEND", "NONE"] as const;
export type QualificationMode = (typeof QUALIFICATION_MODES)[number];

export const EXPIRATION_MODES = ["NEVER", "ROLLING"] as const;
export type ExpirationMode = (typeof EXPIRATION_MODES)[number];

export const EARN_RULE_EFFECT_TYPES = ["ADD_POINTS", "MULTIPLY_POINTS"] as const;
export type EarnRuleEffectType = (typeof EARN_RULE_EFFECT_TYPES)[number];

export const QUALIFICATION_SOURCES = [
  "BASE",
  "TIER_BONUS",
  "CONDITIONAL_BONUS",
  "MISSION",
  "MINIGAME",
  "REFERRAL",
  "MANUAL_ADJUSTMENT",
] as const;
export type QualificationSource = (typeof QUALIFICATION_SOURCES)[number];

export const CONDITION_FIELDS = ["AMOUNT", "CHANNEL", "EXTERNAL_BRANCH_ID", "DAY_OF_WEEK"] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];

export const CONDITION_OPERATORS = ["EQ", "NEQ", "GT", "GTE", "LT", "LTE", "IN"] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const DAYS_OF_WEEK = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
] as const;
export type DayOfWeek = (typeof DAYS_OF_WEEK)[number];

export interface EarnRuleCondition {
  field: ConditionField;
  operator: ConditionOperator;
  value: string | string[];
}

export interface EarnRuleConfig {
  code: string;
  name: string | null;
  conditions: EarnRuleCondition[];
  effect: {
    type: EarnRuleEffectType;
    value: string;
  };
}

export interface TierConfig {
  code: string;
  name: string;
  threshold: string;
  multiplier: string;
  color: string | null;
  icon: string | null;
}

export interface LoyaltyProgramConfig {
  earn: {
    base: {
      amountPerPoint: string;
    };
    cap: string | null;
    rules: EarnRuleConfig[];
  };
  expiration: {
    mode: ExpirationMode;
    expiryDays: number | null;
  };
  qualification: {
    mode: QualificationMode;
    sources: QualificationSource[];
  };
  tiers: TierConfig[];
  season: {
    enabled: boolean;
    durationMonths: number | null;
    resetMapping: Record<string, string> | null;
  };
}

export type ActivationMode = "APPLY_NOW" | "SEASONAL_RESET";
export type PolicySource = "ACTIVE" | "PENDING";

export interface PreviewInput {
  policySource: PolicySource;
  transaction: {
    amount: string;
    channel: string | null;
    externalBranchId: string | null;
  };
  tierCode: string | null;
  evaluationAt: Date;
}

export interface PreviewBreakdown {
  policySource: PolicySource;
  policyVersion: number | null;
  tierCode: string | null;
  tierMultiplier: string;
  basePoints: string;
  tierBonusPoints: string;
  conditionalBonusPoints: string;
  winningRuleCode: string | null;
  appliedCap: string | null;
  totalPoints: string;
  matchedRuleCodes: string[];
}
