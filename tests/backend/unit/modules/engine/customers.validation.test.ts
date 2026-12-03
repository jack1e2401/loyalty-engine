import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import {
  readCustomerLookupQuery,
  readIdentifyCustomerInput,
} from "../../../../../apps/backend/src/modules/engine/customers/customers.validation.js";

describe("engine customers validation", () => {
  it("requires externalCustomerId while keeping email, phone, displayName, and metadata optional", () => {
    const full = readIdentifyCustomerInput({
      externalCustomerId: "  CUS-001  ",
      email: "  USER@Example.COM ",
      phone: " 0901234567 ",
      displayName: "  Nguyen Van A ",
      metadata: { channel: "zalo-mini-app", vip: true },
    });

    assert.deepEqual(full, {
      externalCustomerId: "CUS-001",
      email: "user@example.com",
      phone: "0901234567",
      displayName: "Nguyen Van A",
      metadata: { channel: "zalo-mini-app", vip: true },
    });

    const externalIdOnly = readIdentifyCustomerInput({ externalCustomerId: "POS-0901234567" });
    assert.deepEqual(externalIdOnly, {
      externalCustomerId: "POS-0901234567",
      email: undefined,
      phone: undefined,
      displayName: undefined,
      metadata: undefined,
    });
  });

  it("validates lookup query parameters and ignores client merchantId", () => {
    assert.deepEqual(
      readCustomerLookupQuery({
        externalCustomerId: " CUS-001 ",
        email: " Test@Shop.VN ",
        phone: " 0901234567 ",
        merchantId: "999",
      }),
      {
        externalCustomerId: "CUS-001",
        email: "test@shop.vn",
        phone: "0901234567",
      },
    );
    assert.deepEqual(readCustomerLookupQuery({}), {});
  });

  it("rejects missing externalCustomerId, bad email/phone, non-object metadata, and unknown fields", () => {
    assert.throws(
      () => readIdentifyCustomerInput({ email: "a@b.com", phone: "0901234567" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyCustomerInput({ externalCustomerId: "   " }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyCustomerInput({ externalCustomerId: "CUS-1", email: "not-an-email" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyCustomerInput({ externalCustomerId: "CUS-1", phone: "12" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyCustomerInput({ externalCustomerId: "CUS-1", metadata: ["not-an-object"] }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyCustomerInput({ externalCustomerId: "CUS-1", merchantId: 2 }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
  });
});
