import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import { readChangePassword, readLogin } from "../../../../../apps/backend/src/modules/platform/auth/auth.validation.js";

describe("auth validation", () => {
  it("normalizes login email and rejects unknown fields", () => {
    const parsed = readLogin({
      email: "  Owner@Shop.VN ",
      password: "any-password",
    });

    assert.deepEqual(parsed, {
      email: "owner@shop.vn",
      password: "any-password",
    });

    assert.throws(
      () => readLogin({ email: "a@b.com", password: "pw", extra: true }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
  });

  it("validates change-password payload and rejects reusing currentPassword", () => {
    const parsed = readChangePassword({
      currentPassword: "OldPassword123!",
      newPassword: "NewPassword123!",
    });
    assert.deepEqual(parsed, {
      currentPassword: "OldPassword123!",
      newPassword: "NewPassword123!",
    });

    assert.throws(
      () => readChangePassword({ currentPassword: "SamePassword123!", newPassword: "SamePassword123!" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );

    assert.throws(
      () => readChangePassword({ currentPassword: "OldPassword123!", newPassword: "short" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
  });
});
