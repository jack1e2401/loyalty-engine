import type { Prisma } from "../../../generated/prisma/client.js";
import { HttpError } from "../../../lib/http-error.js";
import { readEmail, readObject, readOptionalPhone } from "../../../lib/request-params.js";

export interface IdentifyMemberInput {
  email: string;
  phone?: string | null;
  displayName?: string | null;
  metadata?: Prisma.InputJsonObject | null;
}

function readOptionalNullableString(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "INVALID_INPUT");
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength) throw new HttpError(400, "INVALID_INPUT");
  return trimmed;
}

function readOptionalNullablePhone(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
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

export function readIdentifyMemberInput(value: unknown): IdentifyMemberInput {
  const input = readObject(value);
  const allowed = new Set(["email", "phone", "displayName", "metadata"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  return {
    email: readEmail(input.email),
    phone: readOptionalNullablePhone(input.phone),
    displayName: readOptionalNullableString(input.displayName, 191),
    metadata: readOptionalMetadata(input.metadata),
  };
}

export function readMemberLookupQuery(query: Record<string, unknown>): { email?: string; phone?: string } {
  const email = query.email !== undefined ? readEmail(query.email) : undefined;
  const phone = query.phone !== undefined ? readOptionalPhone(query.phone) : undefined;
  return {
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
  };
}
