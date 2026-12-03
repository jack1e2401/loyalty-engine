import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertValidAdminKey } from "../../../../../apps/backend/src/lib/admin-key.js";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import {
  readCreateMerchantInput,
  readMerchantStatusInput,
} from "../../../../../apps/backend/src/modules/admin/merchants/admin-merchants.validation.js";

describe("admin merchants provisioning", () => {
  it("verifies X-Admin-Key safely", () => {
    assert.doesNotThrow(() => assertValidAdminKey("secret-123", "secret-123"));

    assert.throws(
      () => assertValidAdminKey("secret-123", ""),
      (err) => err instanceof HttpError && err.statusCode === 503,
    );
    assert.throws(
      () => assertValidAdminKey(undefined, "secret-123"),
      (err) => err instanceof HttpError && err.statusCode === 401 && err.code === "ADMIN_KEY_REQUIRED",
    );
    assert.throws(
      () => assertValidAdminKey("wrong-key", "secret-123"),
      (err) => err instanceof HttpError && err.statusCode === 401 && err.code === "INVALID_ADMIN_KEY",
    );
  });

  it("validates merchant provisioning input and status updates", () => {
    const created = readCreateMerchantInput({
      email: "  Owner@Shop.VN ",
      password: "secure-password-123",
      name: "  Alice ",
      phone: " 0901234567 ",
      merchantName: "  Demo Coffee ",
      merchantSlug: " Demo-Coffee ",
    });

    assert.deepEqual(created, {
      email: "owner@shop.vn",
      password: "secure-password-123",
      name: "Alice",
      phone: "0901234567",
      merchantName: "Demo Coffee",
      merchantSlug: "demo-coffee",
    });

    assert.deepEqual(readMerchantStatusInput({ isActive: false }), { isActive: false });

    assert.throws(
      () =>
        readCreateMerchantInput({
          email: "owner@shop.vn",
          password: "short",
          merchantName: "Demo",
          merchantSlug: "demo",
        }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
  });
});
