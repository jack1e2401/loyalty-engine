import type { LoyaltyEventStatus, LoyaltyEventType } from "../../../generated/prisma/client.js";
import { env } from "../../../config/env.js";
import { HttpError } from "../../../lib/http-error.js";
import { hasControlCharacters, readObject } from "../../../lib/request-params.js";
import { validateCustomEventName } from "../../loyalty/missions/missions.validation.js";
import { parseStrictPositivePointDecimal } from "../../loyalty/points/points.decimal.js";
import type { LoyaltyEventQueryFilter, ProcessEventInput } from "./events.types.js";

const MAX_EVENT_ID_LENGTH = 128;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const ISO_TZ_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

const ALLOWED_TOP_LEVEL_FIELDS = new Set([
  "eventId",
  "type",
  "externalCustomerId",
  "occurredAt",
  "data",
]);
const ALLOWED_ORDER_PAID_DATA_FIELDS = new Set(["orderId", "amount", "currency"]);
const ALLOWED_ORDER_REFUNDED_DATA_FIELDS = new Set([
  "orderId",
  "refundType",
  "refundAmount",
  "currency",
]);
const ALLOWED_CHECKIN_DATA_FIELDS = new Set<string>();
const ALLOWED_CUSTOM_EVENT_DATA_FIELDS = new Set(["eventName", "actionId"]);

function rejectUnknownFields(obj: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, "INVALID_EVENT", false);
    }
  }
}

function readOpaqueId(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new HttpError(400, "INVALID_EVENT", false);
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_EVENT_ID_LENGTH ||
    hasControlCharacters(trimmed)
  ) {
    throw new HttpError(400, "INVALID_EVENT", false);
  }
  return trimmed;
}

function parseStrictIsoTimestamp(
  raw: unknown,
  errorCode: string,
  retryable?: boolean,
): Date {
  if (typeof raw !== "string") {
    throw new HttpError(400, errorCode, retryable);
  }
  const trimmed = raw.trim();
  const match = ISO_TZ_TIMESTAMP_REGEX.exec(trimmed);
  if (!match) {
    throw new HttpError(400, errorCode, retryable);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tzHour = match[8] !== undefined ? Number(match[8]) : 0;
  const tzMinute = match[9] !== undefined ? Number(match[9]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 23 ||
    tzMinute > 59
  ) {
    throw new HttpError(400, errorCode, retryable);
  }

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new HttpError(400, errorCode, retryable);
  }

  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, errorCode, retryable);
  }
  return date;
}

function readOccurredAt(raw: unknown, now: Date): Date {
  const date = parseStrictIsoTimestamp(raw, "INVALID_EVENT", false);
  if (date.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) {
    throw new HttpError(400, "INVALID_EVENT", false);
  }
  return date;
}

function readSupportedCurrency(raw: unknown, supportedCurrencies: readonly string[]): string {
  if (typeof raw !== "string") {
    throw new HttpError(400, "INVALID_EVENT", false);
  }
  const normalized = raw.trim().toUpperCase();
  if (normalized.length === 0 || !supportedCurrencies.includes(normalized)) {
    throw new HttpError(400, "INVALID_EVENT", false);
  }
  return normalized;
}

function readPositiveDecimal(raw: unknown) {
  try {
    return parseStrictPositivePointDecimal(raw, "INVALID_EVENT");
  } catch {
    throw new HttpError(400, "INVALID_EVENT", false);
  }
}

export function validateEventInput(
  rawBody: unknown,
  options?: { now?: Date; supportedCurrencies?: readonly string[] },
): ProcessEventInput {
  const obj = readObject(rawBody);
  if (!obj) {
    throw new HttpError(400, "INVALID_EVENT", false);
  }
  rejectUnknownFields(obj, ALLOWED_TOP_LEVEL_FIELDS);

  const now = options?.now ?? new Date();
  const supportedCurrencies = options?.supportedCurrencies ?? env.eventSupportedCurrencies;

  const eventId = readOpaqueId(obj.eventId);
  const externalCustomerId = readOpaqueId(obj.externalCustomerId);
  const occurredAt = readOccurredAt(obj.occurredAt, now);

  const data =
    obj.type === "CHECKIN" && obj.data === undefined
      ? {}
      : readObject(obj.data);
  if (!data) {
    throw new HttpError(400, "INVALID_EVENT", false);
  }

  if (obj.type === "ORDER_PAID") {
    rejectUnknownFields(data, ALLOWED_ORDER_PAID_DATA_FIELDS);
    return {
      eventId,
      type: "ORDER_PAID",
      externalCustomerId,
      occurredAt,
      data: {
        orderId: readOpaqueId(data.orderId),
        amount: readPositiveDecimal(data.amount),
        currency: readSupportedCurrency(data.currency, supportedCurrencies),
      },
    };
  }

  if (obj.type === "ORDER_REFUNDED") {
    rejectUnknownFields(data, ALLOWED_ORDER_REFUNDED_DATA_FIELDS);
    if (typeof data.refundType !== "string") {
      throw new HttpError(400, "INVALID_EVENT", false);
    }
    if (data.refundType === "PARTIAL") {
      throw new HttpError(400, "PARTIAL_REFUND_UNSUPPORTED", false);
    }
    if (data.refundType !== "FULL") {
      throw new HttpError(400, "INVALID_EVENT", false);
    }
    return {
      eventId,
      type: "ORDER_REFUNDED",
      externalCustomerId,
      occurredAt,
      data: {
        orderId: readOpaqueId(data.orderId),
        refundType: "FULL",
        refundAmount: readPositiveDecimal(data.refundAmount),
        currency: readSupportedCurrency(data.currency, supportedCurrencies),
      },
    };
  }

  if (obj.type === "CHECKIN") {
    rejectUnknownFields(data, ALLOWED_CHECKIN_DATA_FIELDS);
    return {
      eventId,
      type: "CHECKIN",
      externalCustomerId,
      occurredAt,
      data: {},
    };
  }

  if (obj.type === "CUSTOM_EVENT") {
    rejectUnknownFields(data, ALLOWED_CUSTOM_EVENT_DATA_FIELDS);
    return {
      eventId,
      type: "CUSTOM_EVENT",
      externalCustomerId,
      occurredAt,
      data: {
        eventName: validateCustomEventName(data.eventName, "INVALID_EVENT"),
        actionId: readOpaqueId(data.actionId),
      },
    };
  }

  throw new HttpError(400, "INVALID_EVENT", false);
}

const VALID_EVENT_TYPES = new Set<string>([
  "ORDER_PAID",
  "ORDER_REFUNDED",
  "CHECKIN",
  "CUSTOM_EVENT",
]);
const VALID_EVENT_STATUSES = new Set<string>(["PROCESSED", "NO_OP"]);

export function readEventIdParam(raw: unknown, controlPlane = false): string {
  if (!controlPlane) {
    return readOpaqueId(raw);
  }
  if (typeof raw !== "string") {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_EVENT_ID_LENGTH ||
    hasControlCharacters(trimmed)
  ) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return trimmed;
}

export function readEventQueryFilter(query: Record<string, unknown>): LoyaltyEventQueryFilter {
  const filter: LoyaltyEventQueryFilter = {};

  if (query.type !== undefined) {
    if (typeof query.type !== "string" || !VALID_EVENT_TYPES.has(query.type)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.type = query.type as LoyaltyEventType;
  }

  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !VALID_EVENT_STATUSES.has(query.status)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.status = query.status as LoyaltyEventStatus;
  }

  if (query.orderId !== undefined) {
    if (typeof query.orderId !== "string" || query.orderId.trim().length === 0 || query.orderId.trim().length > MAX_EVENT_ID_LENGTH || hasControlCharacters(query.orderId.trim())) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.orderId = query.orderId.trim();
  }

  if (query.eventId !== undefined) {
    if (typeof query.eventId !== "string" || query.eventId.trim().length === 0 || query.eventId.trim().length > MAX_EVENT_ID_LENGTH || hasControlCharacters(query.eventId.trim())) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.eventId = query.eventId.trim();
  }

  if (query.customerId !== undefined) {
    if (typeof query.customerId !== "string" || !/^\d+$/.test(query.customerId.trim())) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    const parsed = Number(query.customerId.trim());
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 2_147_483_647) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.customerId = parsed;
  }

  if (query.from !== undefined) {
    filter.from = parseStrictIsoTimestamp(query.from, "INVALID_INPUT");
  }

  if (query.to !== undefined) {
    filter.to = parseStrictIsoTimestamp(query.to, "INVALID_INPUT");
  }

  if (filter.from && filter.to && filter.from > filter.to) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  return filter;
}
