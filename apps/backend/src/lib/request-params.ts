import { HttpError } from "./http-error.js";

const MAX_ROUTE_ID = 2_147_483_647;

export function readRouteId(value: unknown): number {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1 || id > MAX_ROUTE_ID) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return id;
}

export function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function readObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return value as Record<string, unknown>;
}

export function readEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (email.length > 191 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return email;
}

export function readPassword(raw: unknown, minLength: number): string {
  const password = typeof raw === "string" ? raw : "";
  if (password.length < minLength || password.length > 128) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return password;
}

export function readOptionalPhone(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") throw new HttpError(400, "INVALID_INPUT");
  const phone = raw.trim();
  if (phone.length < 6 || phone.length > 40 || hasControlCharacters(phone)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return phone;
}

function readStringArray(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts = value.filter((item): item is string => typeof item === "string");
  return parts.length > 0 ? parts.join(",") : null;
}

export function getUniqueConstraintTarget(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "P2002") {
    return null;
  }
  const meta = "meta" in error && typeof error.meta === "object" && error.meta !== null ? (error.meta as Record<string, unknown>) : null;
  const target = meta?.target;
  const fromTargetArray = readStringArray(target);
  if (fromTargetArray) return fromTargetArray;
  if (typeof target === "string" && target.length > 0) return target;

  const adapterError =
    meta && typeof meta.driverAdapterError === "object" && meta.driverAdapterError !== null
      ? (meta.driverAdapterError as Record<string, unknown>)
      : null;
  const cause =
    adapterError && typeof adapterError.cause === "object" && adapterError.cause !== null
      ? (adapterError.cause as Record<string, unknown>)
      : null;
  const constraint =
    cause && typeof cause.constraint === "object" && cause.constraint !== null
      ? (cause.constraint as Record<string, unknown>)
      : null;

  const fromFields = readStringArray(constraint?.fields);
  if (fromFields) return fromFields;
  if (typeof constraint?.index === "string" && constraint.index.length > 0) return constraint.index;
  if (typeof cause?.originalMessage === "string" && cause.originalMessage.length > 0) return cause.originalMessage;

  return "message" in error && typeof error.message === "string" ? error.message : "";
}
