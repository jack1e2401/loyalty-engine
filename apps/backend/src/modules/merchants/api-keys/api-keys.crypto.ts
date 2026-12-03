import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getUniqueConstraintTarget } from "../../../lib/request-params.js";

export function generateApiKeyPair(): {
  identifier: string;
  secret: string;
  plaintextKey: string;
} {
  // 8 random bytes = 64-bit identifier (16 hex chars) to keep collision probability negligible
  const identifier = randomBytes(8).toString("hex");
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
  const match = /^([a-f0-9]{16})_([A-Za-z0-9_-]{32,128})$/.exec(trimmed);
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
