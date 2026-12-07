import { isValidApiKeyScope, type ApiKeyScope } from "../../../lib/api-key-scopes.js";
import { HttpError } from "../../../lib/http-error.js";
import { readObject } from "../../../lib/request-params.js";

export interface CreateApiKeyInput {
  name: string;
  scopes: ApiKeyScope[];
  expiresAt?: Date;
}

export function readCreateApiKeyInput(value: unknown): CreateApiKeyInput {
  const input = readObject(value);
  const allowed = new Set(["name", "scopes", "expiresAt"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > 100) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const scopes = new Set<ApiKeyScope>();
  for (const scope of input.scopes) {
    if (!isValidApiKeyScope(scope)) throw new HttpError(400, "INVALID_INPUT");
    scopes.add(scope);
  }

  let expiresAt: Date | undefined;
  if (input.expiresAt !== undefined && input.expiresAt !== null) {
    if (typeof input.expiresAt !== "string") throw new HttpError(400, "INVALID_INPUT");
    const parsed = new Date(input.expiresAt);
    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    expiresAt = parsed;
  }

  return {
    name,
    scopes: Array.from(scopes),
    ...(expiresAt ? { expiresAt } : {}),
  };
}

export interface UpdateApiKeyInput {
  name?: string;
  scopes?: ApiKeyScope[];
}

export function readUpdateApiKeyInput(value: unknown): UpdateApiKeyInput {
  const input = readObject(value);
  const allowed = new Set(["name", "scopes"]);
  const keys = Object.keys(input);
  if (keys.length === 0 || keys.some((key) => !allowed.has(key))) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  let name: string | undefined;
  if (input.name !== undefined) {
    if (typeof input.name !== "string") throw new HttpError(400, "INVALID_INPUT");
    const trimmed = input.name.trim();
    if (trimmed.length < 1 || trimmed.length > 100) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    name = trimmed;
  }

  let scopes: ApiKeyScope[] | undefined;
  if (input.scopes !== undefined) {
    if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    const parsed = new Set<ApiKeyScope>();
    for (const scope of input.scopes) {
      if (!isValidApiKeyScope(scope)) throw new HttpError(400, "INVALID_INPUT");
      parsed.add(scope);
    }
    scopes = Array.from(parsed);
  }

  if (name === undefined && scopes === undefined) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  return {
    ...(name !== undefined ? { name } : {}),
    ...(scopes !== undefined ? { scopes } : {}),
  };
}
