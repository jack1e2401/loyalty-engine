import type { Request, RequestHandler } from "express";
import { env } from "../config/env.js";
import { sanitizeApiKeyScopes, type ApiKeyScope } from "../lib/api-key-scopes.js";
import { HttpError } from "../lib/http-error.js";
import {
  parseApiKey,
  verifyApiKeySecret,
} from "../modules/merchants/api-keys/api-keys.crypto.js";
import { apiKeysRepository } from "../modules/merchants/api-keys/api-keys.repository.js";

export interface AuthenticatedApiKey {
  id: number;
  merchantId: number;
  keyPrefix: string;
  scopes: ApiKeyScope[];
}

declare global {
  namespace Express {
    interface Locals {
      apiKey?: AuthenticatedApiKey;
    }
  }
}

export function extractRawApiKey(request: Pick<Request, "header">): string | null {
  const xApiKey = request.header("x-api-key");
  if (typeof xApiKey === "string" && xApiKey.trim().length > 0) {
    return xApiKey.trim();
  }
  const authorization = request.header("authorization");
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    return authorization.slice(7).trim();
  }
  return null;
}

export const authenticateApiKey: RequestHandler = async (request, response, next) => {
  const rawKey = extractRawApiKey(request);
  if (!rawKey) throw new HttpError(401, "API_KEY_REQUIRED");

  const parsed = parseApiKey(rawKey);
  if (!parsed) throw new HttpError(401, "INVALID_API_KEY");

  const record = await apiKeysRepository.findForVerification(parsed.identifier);
  if (!record || !verifyApiKeySecret(parsed.secret, record.hashedSecret, env.apiKeyPepper)) {
    throw new HttpError(401, "INVALID_API_KEY");
  }
  if (record.revokedAt) throw new HttpError(401, "API_KEY_REVOKED");
  if (record.expiresAt && record.expiresAt <= new Date()) {
    throw new HttpError(401, "API_KEY_EXPIRED");
  }
  if (!record.merchant.isActive) throw new HttpError(403, "MERCHANT_NOT_ACTIVE");

  response.locals.apiKey = {
    id: record.id,
    merchantId: record.merchantId,
    keyPrefix: record.keyPrefix,
    scopes: sanitizeApiKeyScopes(record.scopes),
  };

  void apiKeysRepository.touchLastUsed(record.id).catch(() => {});
  next();
};

export function requireScope(...anyOf: ApiKeyScope[]): RequestHandler {
  return (_request, response, next) => {
    const apiKey = response.locals.apiKey;
    if (!apiKey) throw new HttpError(401, "API_KEY_REQUIRED");
    if (anyOf.some((scope) => apiKey.scopes.includes(scope))) {
      return next();
    }
    throw new HttpError(403, "INSUFFICIENT_SCOPE");
  };
}
