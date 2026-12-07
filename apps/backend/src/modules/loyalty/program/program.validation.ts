import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import {
  CONDITION_FIELDS,
  DAYS_OF_WEEK,
  EARN_RULE_EFFECT_TYPES,
  EXPIRATION_MODES,
  QUALIFICATION_MODES,
  QUALIFICATION_SOURCES,
  type ConditionField,
  type ConditionOperator,
  type EarnRuleCondition,
  type EarnRuleConfig,
  type EarnRuleEffectType,
  type ExpirationMode,
  type LoyaltyProgramConfig,
  type PreviewInput,
  type QualificationMode,
  type QualificationSource,
  type TierConfig,
} from "./program.types.js";

const CODE_REGEX = /^[A-Z0-9_-]{1,64}$/;
const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
const MAX_RULES = 50;
const MAX_CONDITIONS_PER_RULE = 20;
const MAX_TIERS = 100;
const MAX_EXPIRY_DAYS = 3650;
const MAX_SEASON_DURATION_MONTHS = 60;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function failConfig(): never {
  throw new HttpError(400, "INVALID_LOYALTY_CONFIG");
}

function parsePositiveDecimal(raw: unknown): string {
  const dec = FixedDecimal.tryParse(raw);
  if (!dec || !dec.isPositive()) failConfig();
  return dec.toString();
}

function parseNonNegativeDecimal(raw: unknown): string {
  const dec = FixedDecimal.tryParse(raw);
  if (!dec || dec.isNegative()) failConfig();
  return dec.toString();
}

const MAX_TIER_MULTIPLIER = FixedDecimal.parse("1000");

function parseTierMultiplier(raw: unknown): string {
  const str = typeof raw === "number" ? raw.toString() : typeof raw === "string" ? raw.trim() : "";
  if (!/^[+-]?\d+(\.\d+)?$/.test(str)) failConfig();
  const [, fracPart = ""] = str.split(".");
  if (fracPart.replace(/0+$/, "").length > 4) failConfig();

  const dec = FixedDecimal.tryParse(str);
  if (!dec || dec.lt(FixedDecimal.ONE) || dec.gt(MAX_TIER_MULTIPLIER)) failConfig();
  return dec.toString();
}

function parseCode(raw: unknown): string {
  if (typeof raw !== "string") failConfig();
  const normalized = raw.trim().toUpperCase();
  if (!CODE_REGEX.test(normalized)) failConfig();
  return normalized;
}

function parseOptionalText(raw: unknown, maxLen: number): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") failConfig();
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLen) failConfig();
  return trimmed;
}

function parseCondition(raw: unknown): EarnRuleCondition {
  if (!isRecord(raw)) failConfig();
  const field = raw.field;
  const operator = raw.operator;
  if (typeof field !== "string" || !(CONDITION_FIELDS as readonly string[]).includes(field)) {
    failConfig();
  }
  const typedField = field as ConditionField;

  if (typedField === "AMOUNT") {
    const validOps: readonly ConditionOperator[] = ["EQ", "NEQ", "GT", "GTE", "LT", "LTE"];
    if (typeof operator !== "string" || !validOps.includes(operator as ConditionOperator)) {
      failConfig();
    }
    return {
      field: typedField,
      operator: operator as ConditionOperator,
      value: parseNonNegativeDecimal(raw.value),
    };
  }

  const validStringOps: readonly ConditionOperator[] = ["EQ", "NEQ", "IN"];
  if (typeof operator !== "string" || !validStringOps.includes(operator as ConditionOperator)) {
    failConfig();
  }
  const typedOp = operator as ConditionOperator;

  if (typedOp === "IN") {
    if (!Array.isArray(raw.value) || raw.value.length === 0 || raw.value.length > 50) {
      failConfig();
    }
    const items = raw.value.map((item) => {
      if (typeof item !== "string") failConfig();
      const trimmed = item.trim();
      if (trimmed.length === 0 || trimmed.length > 191) failConfig();
      if (typedField === "DAY_OF_WEEK") {
        const upper = trimmed.toUpperCase();
        if (!(DAYS_OF_WEEK as readonly string[]).includes(upper)) failConfig();
        return upper;
      }
      return trimmed;
    });
    return { field: typedField, operator: typedOp, value: items };
  }

  if (typeof raw.value !== "string") failConfig();
  const trimmed = raw.value.trim();
  if (trimmed.length === 0 || trimmed.length > 191) failConfig();
  if (typedField === "DAY_OF_WEEK") {
    const upper = trimmed.toUpperCase();
    if (!(DAYS_OF_WEEK as readonly string[]).includes(upper)) failConfig();
    return { field: typedField, operator: typedOp, value: upper };
  }
  return { field: typedField, operator: typedOp, value: trimmed };
}

function parseRules(rawRules: unknown): EarnRuleConfig[] {
  if (rawRules === undefined) return [];
  if (!Array.isArray(rawRules) || rawRules.length > MAX_RULES) failConfig();

  const seenCodes = new Set<string>();
  return rawRules.map((raw) => {
    if (!isRecord(raw)) failConfig();
    const code = parseCode(raw.code);
    if (seenCodes.has(code)) failConfig();
    seenCodes.add(code);

    const name = parseOptionalText(raw.name, 191);
    if (!Array.isArray(raw.conditions) || raw.conditions.length === 0 || raw.conditions.length > MAX_CONDITIONS_PER_RULE) {
      failConfig();
    }
    const conditions = raw.conditions.map(parseCondition);

    if (!isRecord(raw.effect)) failConfig();
    const effectType = raw.effect.type;
    if (typeof effectType !== "string" || !(EARN_RULE_EFFECT_TYPES as readonly string[]).includes(effectType)) {
      failConfig();
    }
    const typedEffectType = effectType as EarnRuleEffectType;
    const effectValue =
      typedEffectType === "ADD_POINTS"
        ? parseNonNegativeDecimal(raw.effect.value)
        : parsePositiveDecimal(raw.effect.value);

    return {
      code,
      name,
      conditions,
      effect: {
        type: typedEffectType,
        value: effectValue,
      },
    };
  });
}

function parseTiers(rawTiers: unknown, mode: QualificationMode): TierConfig[] {
  if (mode === "NONE") {
    if (rawTiers === undefined) return [];
    if (!Array.isArray(rawTiers) || rawTiers.length !== 0) failConfig();
    return [];
  }

  if (!Array.isArray(rawTiers) || rawTiers.length === 0 || rawTiers.length > MAX_TIERS) {
    failConfig();
  }

  const seenCodes = new Set<string>();
  const seenNames = new Set<string>();
  const seenThresholds = new Set<string>();

  const parsed = rawTiers.map((raw) => {
    if (!isRecord(raw)) failConfig();
    const code = parseCode(raw.code);
    if (seenCodes.has(code)) failConfig();
    seenCodes.add(code);

    if (typeof raw.name !== "string") failConfig();
    const name = raw.name.trim();
    if (name.length === 0 || name.length > 100) failConfig();
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) failConfig();
    seenNames.add(nameKey);

    const threshold = parseNonNegativeDecimal(raw.threshold);
    if (seenThresholds.has(threshold)) failConfig();
    seenThresholds.add(threshold);

    const multiplier = parseTierMultiplier(raw.multiplier);

    let color: string | null = null;
    if (raw.color !== undefined && raw.color !== null) {
      if (typeof raw.color !== "string" || !HEX_COLOR_REGEX.test(raw.color.trim())) {
        failConfig();
      }
      color = raw.color.trim().toUpperCase();
    }

    const icon = parseOptionalText(raw.icon, 191);

    return { code, name, threshold, multiplier, color, icon };
  });

  parsed.sort((a, b) => FixedDecimal.parse(a.threshold).cmp(FixedDecimal.parse(b.threshold)));

  if (!FixedDecimal.parse(parsed[0]!.threshold).isZero()) {
    failConfig();
  }

  return parsed;
}

export function parseProgramConfig(body: unknown): LoyaltyProgramConfig {
  if (!isRecord(body)) failConfig();

  // 1. Earn
  if (!isRecord(body.earn) || !isRecord(body.earn.base)) failConfig();
  const amountPerPoint = parsePositiveDecimal(body.earn.base.amountPerPoint);
  const cap =
    body.earn.cap === undefined || body.earn.cap === null ? null : parsePositiveDecimal(body.earn.cap);
  const rules = parseRules(body.earn.rules);

  // 2. Expiration
  if (!isRecord(body.expiration)) failConfig();
  const expMode = body.expiration.mode;
  if (typeof expMode !== "string" || !(EXPIRATION_MODES as readonly string[]).includes(expMode)) {
    failConfig();
  }
  const typedExpMode = expMode as ExpirationMode;
  let expiryDays: number | null = null;
  if (typedExpMode === "NEVER") {
    if (body.expiration.expiryDays !== undefined && body.expiration.expiryDays !== null) {
      failConfig();
    }
  } else {
    const rawDays = body.expiration.expiryDays;
    if (typeof rawDays !== "number" || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > MAX_EXPIRY_DAYS) {
      failConfig();
    }
    expiryDays = rawDays;
  }

  // 3. Qualification
  if (!isRecord(body.qualification)) failConfig();
  const qMode = body.qualification.mode;
  if (typeof qMode !== "string" || !(QUALIFICATION_MODES as readonly string[]).includes(qMode)) {
    failConfig();
  }
  const typedQMode = qMode as QualificationMode;
  let sources: QualificationSource[] = [];
  if (typedQMode === "POINTS") {
    if (!Array.isArray(body.qualification.sources) || body.qualification.sources.length === 0) {
      failConfig();
    }
    const sourceSet = new Set<QualificationSource>();
    for (const s of body.qualification.sources) {
      if (typeof s !== "string" || !(QUALIFICATION_SOURCES as readonly string[]).includes(s)) {
        failConfig();
      }
      sourceSet.add(s as QualificationSource);
    }
    sources = QUALIFICATION_SOURCES.filter((s) => sourceSet.has(s));
  } else {
    if (
      body.qualification.sources !== undefined &&
      (!Array.isArray(body.qualification.sources) || body.qualification.sources.length !== 0)
    ) {
      failConfig();
    }
  }

  // 4. Tiers
  const tiers = parseTiers(body.tiers, typedQMode);

  // 5. Season
  if (!isRecord(body.season) || typeof body.season.enabled !== "boolean") failConfig();
  const seasonEnabled = body.season.enabled;
  let durationMonths: number | null = null;
  let resetMapping: Record<string, string> | null = null;

  if (!seasonEnabled) {
    if (body.season.durationMonths !== undefined && body.season.durationMonths !== null) {
      failConfig();
    }
    if (body.season.resetMapping !== undefined && body.season.resetMapping !== null) {
      failConfig();
    }
  } else {
    if (typedQMode === "NONE") failConfig();

    const rawMonths = body.season.durationMonths;
    if (
      typeof rawMonths !== "number" ||
      !Number.isInteger(rawMonths) ||
      rawMonths < 1 ||
      rawMonths > MAX_SEASON_DURATION_MONTHS
    ) {
      failConfig();
    }
    durationMonths = rawMonths;

    if (!isRecord(body.season.resetMapping)) failConfig();
    const tierByCode = new Map(tiers.map((t) => [t.code, t]));
    const rawMapping = body.season.resetMapping;
    const mappingKeys = Object.keys(rawMapping);
    if (mappingKeys.length !== tiers.length) failConfig();

    const normalizedMapping: Record<string, string> = {};
    for (const tier of tiers) {
      const targetRaw = rawMapping[tier.code];
      if (typeof targetRaw !== "string") failConfig();
      const targetCode = targetRaw.trim().toUpperCase();
      const targetTier = tierByCode.get(targetCode);
      if (!targetTier) failConfig();

      // Reset mapping can only maintain or downgrade rank, never upgrade.
      const sourceThreshold = FixedDecimal.parse(tier.threshold);
      const targetThreshold = FixedDecimal.parse(targetTier.threshold);
      if (targetThreshold.gt(sourceThreshold)) {
        failConfig();
      }
      normalizedMapping[tier.code] = targetCode;
    }
    resetMapping = normalizedMapping;
  }

  return {
    earn: {
      base: { amountPerPoint },
      cap,
      rules,
    },
    expiration: {
      mode: typedExpMode,
      expiryDays,
    },
    qualification: {
      mode: typedQMode,
      sources,
    },
    tiers,
    season: {
      enabled: seasonEnabled,
      durationMonths,
      resetMapping,
    },
  };
}

export function parsePreviewInput(body: unknown): PreviewInput {
  if (!isRecord(body)) throw new HttpError(400, "INVALID_INPUT");

  const policySource = body.policySource ?? "ACTIVE";
  if (policySource !== "ACTIVE" && policySource !== "PENDING") {
    throw new HttpError(400, "INVALID_INPUT");
  }

  if (!isRecord(body.transaction)) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const amountDec = FixedDecimal.tryParse(body.transaction.amount);
  if (!amountDec || amountDec.isNegative()) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const channel = parseOptionalText(body.transaction.channel, 191);
  const externalBranchId = parseOptionalText(body.transaction.externalBranchId, 191);

  let tierCode: string | null = null;
  if (body.tierCode !== undefined && body.tierCode !== null) {
    if (typeof body.tierCode !== "string") throw new HttpError(400, "INVALID_INPUT");
    const trimmed = body.tierCode.trim().toUpperCase();
    if (!CODE_REGEX.test(trimmed)) throw new HttpError(400, "INVALID_INPUT");
    tierCode = trimmed;
  }

  let evaluationAt = new Date();
  if (body.evaluationAt !== undefined && body.evaluationAt !== null) {
    if (typeof body.evaluationAt !== "string") throw new HttpError(400, "INVALID_INPUT");
    const parsedDate = new Date(body.evaluationAt);
    if (Number.isNaN(parsedDate.getTime())) throw new HttpError(400, "INVALID_INPUT");
    evaluationAt = parsedDate;
  }

  return {
    policySource,
    transaction: {
      amount: amountDec.toString(),
      channel,
      externalBranchId,
    },
    tierCode,
    evaluationAt,
  };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA);
    const keysB = Object.keys(recB);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((key) => Object.prototype.hasOwnProperty.call(recB, key) && deepEqual(recA[key], recB[key]));
  }
  return false;
}

export function areProgramConfigsEqual(a: LoyaltyProgramConfig, b: LoyaltyProgramConfig): boolean {
  return deepEqual(a, b);
}
