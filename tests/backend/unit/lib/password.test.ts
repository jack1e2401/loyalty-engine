import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hashPassword, verifyPassword } from "../../../../apps/backend/src/lib/password.js";

describe("password hashing", () => {
  it("hashes with scrypt and verifies matching and non-matching passwords", async () => {
    const hash = await hashPassword("super-secret-password-123");
    assert.ok(hash.startsWith("scrypt:1:"));
    assert.equal(await verifyPassword("super-secret-password-123", hash), true);
    assert.equal(await verifyPassword("wrong-password", hash), false);
    assert.equal(await verifyPassword("anything", "invalid-format"), false);
  });
});
