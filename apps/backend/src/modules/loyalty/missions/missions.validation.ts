import type {
  MissionProgressStatus,
  MissionStatus,
  MissionType,
} from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { hasControlCharacters, readObject } from "../../../lib/request-params.js";
import { parseStrictPositivePointDecimal } from "../points/points.decimal.js";
import {
  CUSTOM_EVENT_NAME_REGEX,
  RESERVED_EVENT_NAMES,
  type CreateMissionInput,
  type MissionListFilter,
  type MissionProgressFilter,
  type UpdateMissionInput,
} from "./missions.types.js";

const VALID_MISSION_TYPES = new Set<string>([
  "ORDER_COUNT",
  "SPEND_TOTAL",
  "CHECKIN",
  "CUSTOM_EVENT_COUNT",
]);
const VALID_MISSION_STATUSES = new Set<string>(["DRAFT", "ACTIVE", "PAUSED"]);
const VALID_PROGRESS_STATUSES = new Set<string>(["IN_PROGRESS", "COMPLETED", "WAITING_BUDGET"]);

const ALLOWED_CREATE_FIELDS = new Set([
  "name",
  "description",
  "type",
  "customEventName",
  "target",
  "rewardPoints",
  "budgetTotal",
  "startsAt",
  "endsAt",
  "terms",
]);

const ISO_TZ_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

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

function readOptionalNullableText(raw: unknown, maxLength: number): string | null | undefined {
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

export function parseIsoTimestamp(raw: unknown, errorCode = "INVALID_INPUT"): Date {
  if (typeof raw !== "string") {
    throw new HttpError(400, errorCode);
  }
  const trimmed = raw.trim();
  const match = ISO_TZ_TIMESTAMP_REGEX.exec(trimmed);
  if (!match) {
    throw new HttpError(400, errorCode);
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
    throw new HttpError(400, errorCode);
  }

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new HttpError(400, errorCode);
  }

  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, errorCode);
  }
  return date;
}

export function validateCustomEventName(raw: unknown, errorCode = "INVALID_INPUT"): string {
  if (typeof raw !== "string") {
    throw new HttpError(400, errorCode);
  }
  const value = raw.trim();
  if (RESERVED_EVENT_NAMES.has(value.toUpperCase())) {
    throw new HttpError(400, errorCode);
  }
  if (!CUSTOM_EVENT_NAME_REGEX.test(value)) {
    throw new HttpError(400, errorCode);
  }
  return value;
}

export function parseMissionTarget(type: MissionType, raw: unknown): FixedDecimal {
  if (type === "SPEND_TOTAL") {
    return parseStrictPositivePointDecimal(raw, "INVALID_INPUT");
  }
  // Count types: positive integer (accepts safe integer number or integer string)
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > 2_147_483_647) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    return FixedDecimal.parse(String(raw));
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 2_147_483_647) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    return FixedDecimal.parse(String(parsed));
  }
  throw new HttpError(400, "INVALID_INPUT");
}

function readMissionType(raw: unknown): MissionType {
  if (typeof raw !== "string" || !VALID_MISSION_TYPES.has(raw)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return raw as MissionType;
}

export function validateMissionInvariants(params: {
  type: MissionType;
  customEventName: string | null;
  target: FixedDecimal;
  rewardPoints: FixedDecimal;
  budgetTotal: FixedDecimal;
  startsAt: Date;
  endsAt: Date;
}): void {
  if (!params.rewardPoints.isPositive()) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  if (params.budgetTotal.lt(params.rewardPoints)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  if (!params.target.isPositive()) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  if (params.startsAt.getTime() >= params.endsAt.getTime()) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  if (params.type === "CUSTOM_EVENT_COUNT") {
    if (params.customEventName === null) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    validateCustomEventName(params.customEventName, "INVALID_INPUT");
  } else if (params.customEventName !== null) {
    throw new HttpError(400, "INVALID_INPUT");
  }
}

export function validateCreateMissionInput(rawBody: unknown): CreateMissionInput {
  const obj = readObject(rawBody);
  rejectUnknownFields(obj, ALLOWED_CREATE_FIELDS);

  const name = readRequiredString(obj.name, 191);
  const description = readOptionalNullableText(obj.description, 5000) ?? null;
  const terms = readOptionalNullableText(obj.terms, 5000) ?? null;
  const type = readMissionType(obj.type);

  let customEventName: string | null = null;
  if (type === "CUSTOM_EVENT_COUNT") {
    customEventName = validateCustomEventName(obj.customEventName, "INVALID_INPUT");
  } else if (obj.customEventName !== undefined && obj.customEventName !== null) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const target = parseMissionTarget(type, obj.target);
  const rewardPoints = parseStrictPositivePointDecimal(obj.rewardPoints, "INVALID_INPUT");
  const budgetTotal = parseStrictPositivePointDecimal(obj.budgetTotal, "INVALID_INPUT");
  const startsAt = parseIsoTimestamp(obj.startsAt, "INVALID_INPUT");
  const endsAt = parseIsoTimestamp(obj.endsAt, "INVALID_INPUT");

  validateMissionInvariants({
    type,
    customEventName,
    target,
    rewardPoints,
    budgetTotal,
    startsAt,
    endsAt,
  });

  return {
    name,
    description,
    type,
    customEventName,
    target,
    rewardPoints,
    budgetTotal,
    startsAt,
    endsAt,
    terms,
  };
}

export function validateUpdateMissionInput(rawBody: unknown): UpdateMissionInput {
  const obj = readObject(rawBody);
  rejectUnknownFields(obj, ALLOWED_CREATE_FIELDS);

  if (Object.keys(obj).length === 0) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const input: UpdateMissionInput = {};
  if (obj.name !== undefined) {
    input.name = readRequiredString(obj.name, 191);
  }
  if (obj.description !== undefined) {
    input.description = readOptionalNullableText(obj.description, 5000) ?? null;
  }
  if (obj.terms !== undefined) {
    input.terms = readOptionalNullableText(obj.terms, 5000) ?? null;
  }
  if (obj.type !== undefined) {
    input.type = readMissionType(obj.type);
  }
  if (obj.customEventName !== undefined) {
    input.customEventName =
      obj.customEventName === null ? null : validateCustomEventName(obj.customEventName, "INVALID_INPUT");
  }
  if (obj.target !== undefined) {
    // Re-validated against resolved type in service; parse positively here
    input.target =
      input.type !== undefined
        ? parseMissionTarget(input.type, obj.target)
        : parseMissionTarget(
            typeof obj.target === "number" ? "ORDER_COUNT" : "SPEND_TOTAL",
            obj.target,
          );
  }
  if (obj.rewardPoints !== undefined) {
    input.rewardPoints = parseStrictPositivePointDecimal(obj.rewardPoints, "INVALID_INPUT");
  }
  if (obj.budgetTotal !== undefined) {
    input.budgetTotal = parseStrictPositivePointDecimal(obj.budgetTotal, "INVALID_INPUT");
  }
  if (obj.startsAt !== undefined) {
    input.startsAt = parseIsoTimestamp(obj.startsAt, "INVALID_INPUT");
  }
  if (obj.endsAt !== undefined) {
    input.endsAt = parseIsoTimestamp(obj.endsAt, "INVALID_INPUT");
  }

  return input;
}

export function readMissionListFilter(query: Record<string, unknown>): MissionListFilter {
  const filter: MissionListFilter = {};
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !VALID_MISSION_STATUSES.has(query.status)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.status = query.status as MissionStatus;
  }
  if (query.type !== undefined) {
    if (typeof query.type !== "string" || !VALID_MISSION_TYPES.has(query.type)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.type = query.type as MissionType;
  }
  return filter;
}

export function readMissionProgressFilter(query: Record<string, unknown>): MissionProgressFilter {
  const filter: MissionProgressFilter = {};
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !VALID_PROGRESS_STATUSES.has(query.status)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.status = query.status as MissionProgressStatus;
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
  return filter;
}
