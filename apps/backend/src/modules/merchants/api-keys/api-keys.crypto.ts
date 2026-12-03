import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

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

export function generateApiKeyPair(mode: "live" | "test" = "live"): {
  keyPrefix: string;
  secret: string;
  plaintextKey: string;
} {
  const keyPrefix = `loy_${mode}_${randomBytes(4).toString("hex")}`;
  const secret = randomBytes(24).toString("base64url");
  return {
    keyPrefix,
    secret,
    plaintextKey: `${keyPrefix}_${secret}`,
  };
}

export function parseApiKey(rawKey: string): { keyPrefix: string; secret: string } | null {
  const trimmed = rawKey.trim();
  const match = /^(loy_(?:live|test)_[a-f0-9]{8})_([A-Za-z0-9_-]{32,128})$/.exec(trimmed);
  if (!match?.[1] || !match[2]) return null;
  return {
    keyPrefix: match[1],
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
