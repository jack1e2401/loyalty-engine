import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import {
  readCreateMerchantUserInput,
  readMerchantUserStatusInput,
} from "../../../../../apps/backend/src/modules/merchants/users/users.validation.js";

describe("merchant users validation", () => {
  it("validates staff creation payload with optional phone", () => {
    const withPhone = readCreateMerchantUserInput({
      email: "  Staff@Shop.VN ",
      password: "staff-password-123",
      name: "  Bob ",
      phone: " 0909888777 ",
    });

    assert.deepEqual(withPhone, {
      email: "staff@shop.vn",
      password: "staff-password-123",
      name: "Bob",
      phone: "0909888777",
    });

    const emailOnly = readCreateMerchantUserInput({
      email: "staff2@shop.vn",
      password: "staff-password-123",
    });
    assert.deepEqual(emailOnly, {
      email: "staff2@shop.vn",
      password: "staff-password-123",
    });
  });

  it("validates ACTIVE and SUSPENDED accountStatus transitions", () => {
    assert.deepEqual(readMerchantUserStatusInput({ accountStatus: "SUSPENDED" }), {
      accountStatus: "SUSPENDED",
    });
    assert.deepEqual(readMerchantUserStatusInput({ accountStatus: "ACTIVE" }), {
      accountStatus: "ACTIVE",
    });

    assert.throws(
      () => readMerchantUserStatusInput({ accountStatus: "REJECTED" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
  });
});
