import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import {
  generateApiKeyPair,
  hashApiKeySecret,
  parseApiKey,
  retryOnKeyIdentifierCollision,
  sanitizeApiKeyScopes,
  verifyApiKeySecret,
} from "../../../../../apps/backend/src/modules/merchants/api-keys/api-keys.crypto.js";
import { readCreateApiKeyInput } from "../../../../../apps/backend/src/modules/merchants/api-keys/api-keys.validation.js";

describe("merchant API keys", () => {
  it("generates parseable identifier_secret keys and verifies 256-bit secrets with constant-time comparison", () => {
    const pair = generateApiKeyPair();
    assert.match(pair.identifier, /^[a-f0-9]{8}$/);
    assert.equal(pair.secret.length, 43);

    const parsed = parseApiKey(pair.plaintextKey);
    assert.deepEqual(parsed, { identifier: pair.identifier, secret: pair.secret });

    const pepper = "server-pepper-value";
    const digest = hashApiKeySecret(pair.secret, pepper);
    assert.equal(digest.length, 64);
    assert.equal(verifyApiKeySecret(pair.secret, digest, pepper), true);
    assert.equal(verifyApiKeySecret(`${pair.secret}x`, digest, pepper), false);
    assert.equal(verifyApiKeySecret(pair.secret, digest, "wrong-pepper"), false);
  });

  it("retries P2002 identifier collisions and rejects malformed keys or invalid scopes", async () => {
    assert.equal(parseApiKey("not-a-key"), null);
    assert.equal(parseApiKey("loy_live_12345678_short"), null);
    assert.equal(parseApiKey("12345678_short"), null);
    assert.deepEqual(sanitizeApiKeyScopes(["customers:read", "bogus:scope", "customers:read"]), ["customers:read"]);

    let attempts = 0;
    const result = await retryOnKeyIdentifierCollision(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw {
          code: "P2002",
          meta: { driverAdapterError: { cause: { constraint: { index: "MerchantApiKey_keyPrefix_key" } } } },
        };
      }
      return "ok";
    });
    assert.equal(result, "ok");
    assert.equal(attempts, 2);
  });

  it("validates create API key payloads", () => {
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    const input = readCreateApiKeyInput({
      name: "  POS Server  ",
      scopes: ["customers:write", "customers:read", "customers:write"],
      expiresAt: futureIso,
    });

    assert.equal(input.name, "POS Server");
    assert.deepEqual(input.scopes, ["customers:write", "customers:read"]);
    assert.ok(input.expiresAt instanceof Date);

    assert.throws(
      () => readCreateApiKeyInput({ name: "Bad", scopes: [] }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );

    assert.throws(
      () => readCreateApiKeyInput({ name: "Bad", scopes: ["invalid:scope"] }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );

    assert.throws(
      () => readCreateApiKeyInput({ name: "Bad", scopes: ["customers:read"], expiresAt: "2020-01-01T00:00:00Z" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
  });
});
