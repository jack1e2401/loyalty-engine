import type { Prisma } from "../../../generated/prisma/client.js";
import { HttpError } from "../../../lib/http-error.js";
import {
  hasControlCharacters,
  readEmail,
  readObject,
  readOptionalPhone,
} from "../../../lib/request-params.js";

export interface IdentifyCustomerInput {
  externalCustomerId: string;
  email?: string | null;
  phone?: string | null;
  displayName?: string | null;
  metadata?: Prisma.InputJsonObject | null;
}

export interface CustomerLookupFilter {
  externalCustomerId?: string;
  email?: string;
  phone?: string;
}

function readExternalCustomerId(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "INVALID_INPUT");
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 191 || hasControlCharacters(trimmed)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return trimmed;
}

function readOptionalNullableEmail(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "INVALID_INPUT");
  if (value.trim().length === 0) return null;
  return readEmail(value);
}

function readOptionalNullableString(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "INVALID_INPUT");
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength || hasControlCharacters(trimmed)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return trimmed;
}

function readOptionalNullablePhone(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "string" && value.trim().length === 0) return null;
  return readOptionalPhone(value);
}

function readOptionalMetadata(value: unknown): Prisma.InputJsonObject | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return value as Prisma.InputJsonObject;
}

export function readIdentifyCustomerInput(value: unknown): IdentifyCustomerInput {
  const input = readObject(value);
  const allowed = new Set(["externalCustomerId", "email", "phone", "displayName", "metadata"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  return {
    externalCustomerId: readExternalCustomerId(input.externalCustomerId),
    email: readOptionalNullableEmail(input.email),
    phone: readOptionalNullablePhone(input.phone),
    displayName: readOptionalNullableString(input.displayName, 191),
    metadata: readOptionalMetadata(input.metadata),
  };
}

export function readCustomerLookupQuery(query: Record<string, unknown>): CustomerLookupFilter {
  const externalCustomerId =
    query.externalCustomerId !== undefined ? readExternalCustomerId(query.externalCustomerId) : undefined;
  const email = query.email !== undefined ? readEmail(query.email) : undefined;
  const phone = query.phone !== undefined ? readOptionalPhone(query.phone) : undefined;
  return {
    ...(externalCustomerId ? { externalCustomerId } : {}),
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
  };
}
