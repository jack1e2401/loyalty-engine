import { createHash } from "node:crypto";
import type {
  RewardDiscountType,
  RewardRedemptionState,
  RewardStatus,
  VoucherState,
} from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { hasControlCharacters, readObject } from "../../../lib/request-params.js";
import { parseStrictPositivePointDecimal } from "../points/points.decimal.js";
import {
  PROVIDER_KEY_NATIVE,
  SUPPORTED_PROVIDER_KEYS,
  type CreateRewardInput,
  type RedemptionListFilter,
  type RewardListFilter,
  type UpdateRewardInput,
  type VoucherListFilter,
} from "./rewards.types.js";

const MAX_VND_AMOUNT = FixedDecimal.parse("999999999999");
const MAX_PERCENTAGE = FixedDecimal.parse("100");
const VALID_REWARD_STATUSES = new Set<string>(["ACTIVE", "INACTIVE"]);
const VALID_DISCOUNT_TYPES = new Set<string>(["FIXED_AMOUNT", "PERCENTAGE"]);
const VALID_REDEMPTION_STATES = new Set<string>(["PENDING", "COMPLETED", "FAILED", "MANUAL_REVIEW"]);
const VALID_VOUCHER_STATES = new Set<string>(["ISSUED", "USED", "CANCELLED", "EXPIRED"]);

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function canonicalHash(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function rejectUnknownFields(obj: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
  }
}

function readRequiredString(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const value = raw.trim();
  if (value.length === 0 || value.length > maxLength || hasControlCharacters(value)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return value;
}

function readOptionalNullableString(raw: unknown, maxLength: number): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "string") {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const value = raw.trim();
  if (value.length === 0) return null;
  if (value.length > maxLength || hasControlCharacters(value)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return value;
}

function readPositiveInt(raw: unknown, min = 1, max = 2_147_483_647): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < min || raw > max) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return raw;
}

function parseStrictVndInteger(raw: unknown, allowZero: boolean): FixedDecimal {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw)) {
      throw new HttpError(400, "INVALID_REWARD_VALUE");
    }
  } else if (typeof raw === "string") {
    if (!/^\d+$/.test(raw.trim())) {
      throw new HttpError(400, "INVALID_REWARD_VALUE");
    }
  } else {
    throw new HttpError(400, "INVALID_REWARD_VALUE");
  }

  const parsed = FixedDecimal.tryParse(raw);
  if (!parsed || parsed.gt(MAX_VND_AMOUNT)) {
    throw new HttpError(400, "INVALID_REWARD_VALUE");
  }
  if (allowZero ? parsed.isNegative() : !parsed.isPositive()) {
    throw new HttpError(400, "INVALID_REWARD_VALUE");
  }
  return parsed;
}

function parseStrictPercentage(raw: unknown): FixedDecimal {
  if (typeof raw !== "string" && typeof raw !== "number") {
    throw new HttpError(400, "INVALID_REWARD_VALUE");
  }
  const text = typeof raw === "number" ? raw.toString() : raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
    throw new HttpError(400, "INVALID_REWARD_VALUE");
  }
  const parsed = FixedDecimal.tryParse(text);
  if (!parsed || !parsed.isPositive() || parsed.gt(MAX_PERCENTAGE)) {
    throw new HttpError(400, "INVALID_REWARD_VALUE");
  }
  return parsed;
}

export function validateRewardValueAndPosTerms(params: {
  type: RewardDiscountType;
  rawValue?: unknown;
  resolvedValue?: FixedDecimal;
  rawMinOrderAmount?: unknown;
  resolvedMinOrderAmount?: FixedDecimal | null;
  rawMaxDiscountAmount?: unknown;
  resolvedMaxDiscountAmount?: FixedDecimal | null;
}): {
  value: FixedDecimal;
  currency: string | null;
  minOrderAmount: FixedDecimal | null;
  maxDiscountAmount: FixedDecimal | null;
} {
  const value =
    params.rawValue !== undefined
      ? params.type === "FIXED_AMOUNT"
        ? parseStrictVndInteger(params.rawValue, false)
        : parseStrictPercentage(params.rawValue)
      : params.resolvedValue!;

  if (params.type === "FIXED_AMOUNT") {
    if (!value.isPositive() || value.gt(MAX_VND_AMOUNT) || value.toString().includes(".")) {
      throw new HttpError(400, "INVALID_REWARD_VALUE");
    }
  } else {
    if (!value.isPositive() || value.gt(MAX_PERCENTAGE)) {
      throw new HttpError(400, "INVALID_REWARD_VALUE");
    }
  }

  let minOrderAmount: FixedDecimal | null = params.resolvedMinOrderAmount ?? null;
  if (params.rawMinOrderAmount !== undefined) {
    minOrderAmount =
      params.rawMinOrderAmount === null ? null : parseStrictVndInteger(params.rawMinOrderAmount, true);
  }

  let maxDiscountAmount: FixedDecimal | null = params.resolvedMaxDiscountAmount ?? null;
  if (params.rawMaxDiscountAmount !== undefined) {
    maxDiscountAmount =
      params.rawMaxDiscountAmount === null
        ? null
        : parseStrictVndInteger(params.rawMaxDiscountAmount, false);
  }

  if (params.type === "FIXED_AMOUNT" && maxDiscountAmount !== null) {
    throw new HttpError(400, "INVALID_MAX_DISCOUNT_AMOUNT");
  }

  return {
    value,
    currency: params.type === "FIXED_AMOUNT" ? "VND" : null,
    minOrderAmount,
    maxDiscountAmount,
  };
}

export function readIdempotencyKey(rawHeader: unknown): string {
  if (typeof rawHeader !== "string") {
    throw new HttpError(400, "IDEMPOTENCY_KEY_REQUIRED");
  }
  const key = rawHeader.trim();
  if (key.length === 0 || key.length > 255 || hasControlCharacters(key)) {
    throw new HttpError(400, "INVALID_IDEMPOTENCY_KEY");
  }
  return key;
}

export function readOptionalIdempotencyKey(rawHeader: unknown): string | undefined {
  if (rawHeader === undefined) return undefined;
  return readIdempotencyKey(rawHeader);
}

export function readCreateRewardPayload(merchantId: number, body: unknown): CreateRewardInput {
  const obj = readObject(body);
  rejectUnknownFields(
    obj,
    new Set([
      "status",
      "name",
      "description",
      "pointCost",
      "type",
      "value",
      "minOrderAmount",
      "maxDiscountAmount",
      "validityDays",
      "stockTotal",
      "providerKey",
      "externalOfferId",
    ]),
  );

  const name = readRequiredString(obj.name, 191);
  const description = readOptionalNullableString(obj.description, 2000) ?? null;
  const pointCost = parseStrictPositivePointDecimal(obj.pointCost);

  if (typeof obj.type !== "string" || !VALID_DISCOUNT_TYPES.has(obj.type)) {
    throw new HttpError(400, "INVALID_REWARD_TYPE");
  }
  const type = obj.type as RewardDiscountType;

  const { value, currency, minOrderAmount, maxDiscountAmount } = validateRewardValueAndPosTerms({
    type,
    rawValue: obj.value,
    rawMinOrderAmount: obj.minOrderAmount,
    rawMaxDiscountAmount: obj.maxDiscountAmount,
  });

  const validityDays = readPositiveInt(obj.validityDays, 1, 3650);

  let stockTotal: number | null = null;
  if (obj.stockTotal !== undefined && obj.stockTotal !== null) {
    stockTotal = readPositiveInt(obj.stockTotal, 1);
  }

  let status: RewardStatus = "ACTIVE";
  if (obj.status !== undefined) {
    if (typeof obj.status !== "string" || !VALID_REWARD_STATUSES.has(obj.status)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    status = obj.status as RewardStatus;
  }

  let providerKey = PROVIDER_KEY_NATIVE;
  if (obj.providerKey !== undefined) {
    if (typeof obj.providerKey !== "string" || !SUPPORTED_PROVIDER_KEYS.has(obj.providerKey)) {
      throw new HttpError(400, "INVALID_PROVIDER");
    }
    providerKey = obj.providerKey;
  }

  const externalOfferId = readOptionalNullableString(obj.externalOfferId, 191) ?? null;
  if (providerKey === PROVIDER_KEY_NATIVE && externalOfferId !== null) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  if (providerKey !== PROVIDER_KEY_NATIVE && externalOfferId === null) {
    throw new HttpError(400, "EXTERNAL_OFFER_ID_REQUIRED");
  }

  return {
    merchantId,
    status,
    name,
    description,
    pointCost,
    type,
    value,
    currency,
    minOrderAmount,
    maxDiscountAmount,
    validityDays,
    stockTotal,
    providerKey,
    externalOfferId,
  };
}

export function readUpdateRewardPayload(body: unknown): {
  rawType?: RewardDiscountType;
  rawValue?: unknown;
  rawMinOrderAmount?: unknown;
  rawMaxDiscountAmount?: unknown;
  patch: UpdateRewardInput;
} {
  const obj = readObject(body);
  rejectUnknownFields(
    obj,
    new Set([
      "status",
      "name",
      "description",
      "pointCost",
      "type",
      "value",
      "minOrderAmount",
      "maxDiscountAmount",
      "validityDays",
      "stockTotal",
      "externalOfferId",
    ]),
  );

  if (Object.keys(obj).length === 0) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const patch: UpdateRewardInput = {};

  if (obj.status !== undefined) {
    if (typeof obj.status !== "string" || !VALID_REWARD_STATUSES.has(obj.status)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    patch.status = obj.status as RewardStatus;
  }
  if (obj.name !== undefined) {
    patch.name = readRequiredString(obj.name, 191);
  }
  if ("description" in obj) {
    patch.description = readOptionalNullableString(obj.description, 2000) ?? null;
  }
  if (obj.pointCost !== undefined) {
    patch.pointCost = parseStrictPositivePointDecimal(obj.pointCost);
  }

  let rawType: RewardDiscountType | undefined;
  if (obj.type !== undefined) {
    if (typeof obj.type !== "string" || !VALID_DISCOUNT_TYPES.has(obj.type)) {
      throw new HttpError(400, "INVALID_REWARD_TYPE");
    }
    rawType = obj.type as RewardDiscountType;
    patch.type = rawType;
  }

  if (obj.validityDays !== undefined) {
    patch.validityDays = readPositiveInt(obj.validityDays, 1, 3650);
  }
  if ("stockTotal" in obj) {
    patch.stockTotal = obj.stockTotal === null ? null : readPositiveInt(obj.stockTotal, 1);
  }
  if ("externalOfferId" in obj) {
    patch.externalOfferId = readOptionalNullableString(obj.externalOfferId, 191) ?? null;
  }

  return {
    rawType,
    rawValue: "value" in obj ? obj.value : undefined,
    rawMinOrderAmount: "minOrderAmount" in obj ? obj.minOrderAmount : undefined,
    rawMaxDiscountAmount: "maxDiscountAmount" in obj ? obj.maxDiscountAmount : undefined,
    patch,
  };
}

export function readExchangePayload(body: unknown): {
  customerId?: number;
  externalCustomerId?: string;
} {
  const obj = readObject(body);
  rejectUnknownFields(obj, new Set(["customerId", "externalCustomerId"]));

  const hasCustomerId = obj.customerId !== undefined;
  const hasExternalId = obj.externalCustomerId !== undefined;
  if (hasCustomerId === hasExternalId) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  if (hasCustomerId) {
    return { customerId: readPositiveInt(obj.customerId, 1) };
  }
  return { externalCustomerId: readRequiredString(obj.externalCustomerId, 191) };
}

export function readValidateVoucherPayload(body: unknown): { code?: string; voucherId?: number } {
  const obj = readObject(body);
  rejectUnknownFields(obj, new Set(["code", "voucherId"]));

  const hasCode = obj.code !== undefined;
  const hasId = obj.voucherId !== undefined;
  if (hasCode === hasId) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  if (hasCode) {
    return { code: readRequiredString(obj.code, 128) };
  }
  return { voucherId: readPositiveInt(obj.voucherId, 1) };
}

export function readRedeemVoucherPayload(body: unknown): {
  code?: string;
  voucherId?: number;
  orderId: string;
} {
  const obj = readObject(body);
  rejectUnknownFields(obj, new Set(["code", "voucherId", "orderId"]));

  const hasCode = obj.code !== undefined;
  const hasId = obj.voucherId !== undefined;
  if (hasCode === hasId) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const orderId = readRequiredString(obj.orderId, 128);
  if (hasCode) {
    return { code: readRequiredString(obj.code, 128), orderId };
  }
  return { voucherId: readPositiveInt(obj.voucherId, 1), orderId };
}

export function readCancelVoucherPayload(body: unknown): { reason: string } {
  const obj = readObject(body);
  rejectUnknownFields(obj, new Set(["reason"]));
  const reason = readRequiredString(obj.reason, 255);
  return { reason };
}

function readQueryPositiveInt(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const num = Number(raw.trim());
  if (!Number.isSafeInteger(num) || num < 1 || num > 2_147_483_647) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return num;
}

export function readRewardListFilter(query: Record<string, unknown>): RewardListFilter {
  const filter: RewardListFilter = {};
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !VALID_REWARD_STATUSES.has(query.status)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.status = query.status as RewardStatus;
  }
  if (query.providerKey !== undefined) {
    if (typeof query.providerKey !== "string" || !SUPPORTED_PROVIDER_KEYS.has(query.providerKey)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.providerKey = query.providerKey;
  }
  return filter;
}

export function readRedemptionListFilter(query: Record<string, unknown>): RedemptionListFilter {
  const filter: RedemptionListFilter = {};
  if (query.state !== undefined) {
    if (typeof query.state !== "string" || !VALID_REDEMPTION_STATES.has(query.state)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.state = query.state as RewardRedemptionState;
  }
  filter.customerId = readQueryPositiveInt(query.customerId);
  filter.rewardId = readQueryPositiveInt(query.rewardId);
  if (query.providerKey !== undefined) {
    if (typeof query.providerKey !== "string" || !SUPPORTED_PROVIDER_KEYS.has(query.providerKey)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.providerKey = query.providerKey;
  }
  return filter;
}

export function readVoucherListFilter(query: Record<string, unknown>): VoucherListFilter {
  const filter: VoucherListFilter = {};
  if (query.state !== undefined) {
    if (typeof query.state !== "string" || !VALID_VOUCHER_STATES.has(query.state)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.state = query.state as VoucherState;
  }
  filter.customerId = readQueryPositiveInt(query.customerId);
  if (query.providerKey !== undefined) {
    if (typeof query.providerKey !== "string" || !SUPPORTED_PROVIDER_KEYS.has(query.providerKey)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.providerKey = query.providerKey;
  }
  return filter;
}
