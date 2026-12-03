import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withTransactionRetry } from "../../../../apps/backend/src/lib/prisma-transaction.js";

describe("withTransactionRetry", () => {
  it("retries retryable Prisma errors P2034 and P2002 before succeeding", async () => {
    let attempts = 0;
    const result = await withTransactionRetry(async () => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error("conflict"), { code: "P2034" });
      if (attempts === 2) throw Object.assign(new Error("unique"), { code: "P2002" });
      return "ok";
    }, 3);

    assert.equal(result, "ok");
    assert.equal(attempts, 3);
  });

  it("does not retry non-retryable errors", async () => {
    let attempts = 0;
    await assert.rejects(
      withTransactionRetry(async () => {
        attempts += 1;
        throw new Error("fatal");
      }, 3),
      /fatal/,
    );
    assert.equal(attempts, 1);
  });
});
