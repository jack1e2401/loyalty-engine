import type { PointLedgerType } from "../../../generated/prisma/client.js";
import { HttpError } from "../../../lib/http-error.js";
import { hasControlCharacters, readObject } from "../../../lib/request-params.js";
import {
  parseStrictNonZeroPointDecimal,
  parseStrictPositivePointDecimal,
} from "./points.decimal.js";
import type {
  PointLedgerQueryFilter,
  PointLotQueryFilter,
  PointLotStatus,
} from "./points.types.js";

export { computePointRequestHash, type SemanticRequestHashInput } from "./points.hash.js";

const BUSINESS_KEY_REGEX = /^[A-Za-z0-9._:@/-]{1,255}$/;
const ISO_UTC_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const MAX_CALLER_METADATA_BYTES = 8 * 1024;

const VALID_LEDGER_TYPES = new Set<string>(["EARN", "BURN", "REVERSE", "ADJUST", "EXPIRE"]);
const VALID_LOT_STATUSES = new Set<string>(["ACTIVE", "DEPLETED", "EXPIRED"]);

function rejectUnknownFields(obj: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
  }
}

export function readBusinessKey(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new HttpError(400, "INVALID_IDEMPOTENCY_KEY");
  }
  const key = raw.trim();
  if (
    key.length === 0 ||
    key.length > 255 ||
    hasControlCharacters(key) ||
    !BUSINESS_KEY_REGEX.test(key)
  ) {
    throw new HttpError(400, "INVALID_IDEMPOTENCY_KEY");
  }

  const parts = key.split(":");
  if (parts.length < 3 || parts.some((part) => part.length === 0)) {
    throw new HttpError(400, "INVALID_IDEMPOTENCY_KEY");
  }
  return key;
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

function readOptionalReason(raw: unknown, required: boolean): string | null {
  if (raw === undefined || raw === null) {
    if (required) {
      throw new HttpError(400, "REASON_REQUIRED");
    }
    return null;
  }
  if (typeof raw !== "string") {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const value = raw.trim();
  if (value.length === 0) {
    if (required) {
      throw new HttpError(400, "REASON_REQUIRED");
    }
    return null;
  }
  if (value.length > 255 || hasControlCharacters(value)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return value;
}

function readIsoTimestamp(raw: unknown, errorCode = "INVALID_EXPIRY"): Date {
  if (typeof raw !== "string" || !ISO_UTC_TIMESTAMP_REGEX.test(raw.trim())) {
    throw new HttpError(400, errorCode);
  }
  const parsed = new Date(raw.trim());
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, errorCode);
  }
  return parsed;
}

function readOptionalCallerMetadata(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return null;
  const obj = readObject(raw);
  const serialized = JSON.stringify(obj);
  if (Buffer.byteLength(serialized, "utf8") > MAX_CALLER_METADATA_BYTES) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return obj;
}

function readPositiveSafeId(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > 2_147_483_647) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return raw;
}

export function readEarnPayload(body: unknown) {
  const obj = readObject(body);
  rejectUnknownFields(obj, new Set(["amount", "expiresAt", "source", "referenceId", "metadata"]));

  const amount = parseStrictPositivePointDecimal(obj.amount);

  if (!("expiresAt" in obj) || obj.expiresAt === undefined) {
    throw new HttpError(400, "INVALID_EXPIRY");
  }
  const expiresAt = obj.expiresAt === null ? null : readIsoTimestamp(obj.expiresAt, "INVALID_EXPIRY");

  const source = readRequiredString(obj.source, 100);
  const referenceId = readRequiredString(obj.referenceId, 191);
  const callerMetadata = readOptionalCallerMetadata(obj.metadata);

  return { amount, expiresAt, source, referenceId, callerMetadata };
}

export function readBurnPayload(body: unknown) {
  const obj = readObject(body);
  rejectUnknownFields(obj, new Set(["amount", "source", "referenceId", "metadata"]));

  const amount = parseStrictPositivePointDecimal(obj.amount);
  const source = readRequiredString(obj.source, 100);
  const referenceId = readRequiredString(obj.referenceId, 191);
  const callerMetadata = readOptionalCallerMetadata(obj.metadata);

  return { amount, source, referenceId, callerMetadata };
}

export function readReversePayload(body: unknown) {
  const obj = readObject(body);
  // Explicitly reject partial reversal `amount` or any unknown field.
  rejectUnknownFields(obj, new Set(["originalLedgerId", "source", "referenceId", "reason"]));

  const originalLedgerId = readPositiveSafeId(obj.originalLedgerId);
  const source = readRequiredString(obj.source, 100);
  const referenceId = readRequiredString(obj.referenceId, 191);
  const reason = readOptionalReason(obj.reason, false);

  return { originalLedgerId, source, referenceId, reason };
}

export function readAdjustPayload(body: unknown) {
  const obj = readObject(body);
  rejectUnknownFields(obj, new Set(["amount", "reason", "expiresAt", "source", "referenceId"]));

  const amount = parseStrictNonZeroPointDecimal(obj.amount);
  const reason = readOptionalReason(obj.reason, true)!;

  let expiresAt: Date | null | undefined = undefined;
  if ("expiresAt" in obj && obj.expiresAt !== undefined) {
    if (amount.isNegative()) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    expiresAt = obj.expiresAt === null ? null : readIsoTimestamp(obj.expiresAt, "INVALID_EXPIRY");
  }

  const source =
    obj.source !== undefined ? readRequiredString(obj.source, 100) : "merchant-admin";
  const referenceId =
    obj.referenceId !== undefined ? readRequiredString(obj.referenceId, 191) : "manual-adjustment";

  return { amount, reason, expiresAt, source, referenceId };
}

export function readLedgerQueryFilter(query: Record<string, unknown>): PointLedgerQueryFilter {
  const filter: PointLedgerQueryFilter = {};

  if (query.type !== undefined) {
    if (typeof query.type !== "string" || !VALID_LEDGER_TYPES.has(query.type)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.type = query.type as PointLedgerType;
  }

  if (query.source !== undefined) {
    filter.source = readRequiredString(query.source, 100);
  }

  if (query.referenceId !== undefined) {
    filter.referenceId = readRequiredString(query.referenceId, 191);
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
    filter.from = readIsoTimestamp(query.from, "INVALID_INPUT");
  }

  if (query.to !== undefined) {
    filter.to = readIsoTimestamp(query.to, "INVALID_INPUT");
  }

  if (filter.from && filter.to && filter.from > filter.to) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  return filter;
}

export function readSummaryQueryFilter(
  query: Record<string, unknown>,
): Pick<PointLedgerQueryFilter, "from" | "to"> {
  const filter: Pick<PointLedgerQueryFilter, "from" | "to"> = {};

  if (query.from !== undefined) {
    filter.from = readIsoTimestamp(query.from, "INVALID_INPUT");
  }

  if (query.to !== undefined) {
    filter.to = readIsoTimestamp(query.to, "INVALID_INPUT");
  }

  if (filter.from && filter.to && filter.from > filter.to) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  return filter;
}

export function readLotQueryFilter(query: Record<string, unknown>): PointLotQueryFilter {
  const filter: PointLotQueryFilter = {};
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !VALID_LOT_STATUSES.has(query.status)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.status = query.status as PointLotStatus;
  }
  return filter;
}
