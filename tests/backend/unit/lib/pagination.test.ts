import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../apps/backend/src/lib/http-error.js";
import { buildPaginationMeta, readPaginationQuery } from "../../../../apps/backend/src/lib/pagination.js";

describe("pagination helper", () => {
  it("uses defaults when page and limit are omitted", () => {
    assert.deepEqual(readPaginationQuery({}), { page: 1, limit: 50, skip: 0 });
  });

  it("parses valid positive integer page and limit", () => {
    assert.deepEqual(readPaginationQuery({ page: "3", limit: "25" }), { page: 3, limit: 25, skip: 50 });
  });

  it("rejects invalid or out-of-range page and limit values", () => {
    for (const invalid of [
      { page: "0" },
      { page: "-1" },
      { page: "abc" },
      { limit: "0" },
      { limit: "101" },
      { limit: "1.5" },
    ]) {
      assert.throws(
        () => readPaginationQuery(invalid),
        (err) => err instanceof HttpError && err.statusCode === 400 && err.code === "INVALID_INPUT",
      );
    }
  });

  it("builds accurate pagination metadata", () => {
    assert.deepEqual(buildPaginationMeta(1, 50, 0), { page: 1, limit: 50, total: 0, totalPages: 0 });
    assert.deepEqual(buildPaginationMeta(2, 20, 45), { page: 2, limit: 20, total: 45, totalPages: 3 });
  });
});
