import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import { resolveConsistentMerchant } from "../../../../../apps/backend/src/modules/platform/auth/auth.repository.js";

describe("owner merchant consistency", () => {
  const merchantA = { id: 1, ownerId: 10, name: "Shop A", slug: "shop-a", isActive: true };
  const merchantB = { id: 2, ownerId: 20, name: "Shop B", slug: "shop-b", isActive: true };

  it("resolves matching owner merchant and staff merchant cleanly", () => {
    assert.deepEqual(
      resolveConsistentMerchant({
        id: 10,
        merchantId: 1,
        merchant: merchantA,
        staffMerchant: merchantA,
      }),
      merchantA,
    );

    assert.deepEqual(
      resolveConsistentMerchant({
        id: 11,
        merchantId: 1,
        merchant: null,
        staffMerchant: merchantA,
      }),
      merchantA,
    );
  });

  it("throws OWNER_MERCHANT_INCONSISTENT when user.merchantId conflicts with Merchant.ownerId", () => {
    assert.throws(
      () =>
        resolveConsistentMerchant({
          id: 10,
          merchantId: 2,
          merchant: merchantA,
          staffMerchant: merchantB,
        }),
      (err) => err instanceof HttpError && err.statusCode === 409 && err.code === "OWNER_MERCHANT_INCONSISTENT",
    );

    assert.throws(
      () =>
        resolveConsistentMerchant({
          id: 10,
          merchantId: null,
          merchant: merchantA,
          staffMerchant: null,
        }),
      (err) => err instanceof HttpError && err.statusCode === 409 && err.code === "OWNER_MERCHANT_INCONSISTENT",
    );
  });
});
