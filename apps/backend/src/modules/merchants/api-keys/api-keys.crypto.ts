import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getUniqueConstraintTarget } from "../../../lib/request-params.js";

export const API_KEY_SCOPES = [
  "customers:read",
  "customers:write",
  "transactions:read",
  "transactions:earn",
  "transactions:reverse",
  "vouchers:read",
  "vouchers:write",
  "vouchers:consume",
  "events:write",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

const scopeSet = new Set<string>(API_KEY_SCOPES);

export function isValidApiKeyScope(value: unknown): value is ApiKeyScope {
  return typeof value === "string" && scopeSet.has(value);
}

export function sanitizeApiKeyScopes(input: unknown): ApiKeyScope[] {
  if (!Array.isArray(input)) return [];
  const unique = new Set<ApiKeyScope>();
  for (const item of input) {
    if (isValidApiKeyScope(item)) unique.add(item);
  }
  return Array.from(unique);
}

export function generateApiKeyPair(): {
  identifier: string;
  secret: string;
  plaintextKey: string;
} {
  const identifier = randomBytes(4).toString("hex");
  // 32 random bytes = 256-bit CSPRNG secret (43 base64url chars)
  const secret = randomBytes(32).toString("base64url");
  return {
    identifier,
    secret,
    plaintextKey: `${identifier}_${secret}`,
  };
}

export function parseApiKey(rawKey: string): { identifier: string; secret: string } | null {
  const trimmed = rawKey.trim();
  const match = /^([a-f0-9]{8})_([A-Za-z0-9_-]{32,128})$/.exec(trimmed);
  if (!match?.[1] || !match[2]) return null;
  return {
    identifier: match[1],
    secret: match[2],
  };
}

export function hashApiKeySecret(secret: string, pepper = ""): string {
  return createHash("sha256").update(`${pepper}:${secret}`).digest("hex");
}

export function verifyApiKeySecret(secret: string, storedHashHex: string, pepper = ""): boolean {
  if (!/^[a-f0-9]{64}$/.test(storedHashHex)) return false;
  const candidateHex = hashApiKeySecret(secret, pepper);
  return timingSafeEqual(Buffer.from(candidateHex, "hex"), Buffer.from(storedHashHex, "hex"));
}

export async function retryOnKeyIdentifierCollision<T>(operation: () => Promise<T>, maxAttempts = 5): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const target = getUniqueConstraintTarget(error);
      if (target !== null && attempt < maxAttempts) {
        continue;
      }
      throw error;
    }
  }
  throw new Error("Unreachable API key generation retry state");
}
