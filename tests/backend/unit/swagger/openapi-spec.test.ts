import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openApiDocument } from "../../../../apps/backend/src/swagger/index.js";

function collectRefs(node: unknown, refs: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
  } else if (typeof node === "object" && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") {
        refs.push(value);
      } else {
        collectRefs(value, refs);
      }
    }
  }
  return refs;
}

describe("openApiDocument", () => {
  it("exposes valid OpenAPI 3.0.3 paths and resolves every schema $ref", () => {
    assert.equal(openApiDocument.openapi, "3.0.3");
    const paths = Object.keys(openApiDocument.paths);
    assert.ok(paths.length >= 10);
    assert.ok(paths.includes("/api/engine/v1/customers/identify"));
    assert.ok(paths.includes("/api/engine/v1/customers"));
    assert.ok(paths.includes("/api/engine/v1/customers/{id}"));
    for (const path of paths) {
      assert.ok(path.startsWith("/api/"), `Expected /api/ prefix on ${path}`);
    }

    const schemaNames = new Set(Object.keys(openApiDocument.components.schemas));
    for (const ref of collectRefs(openApiDocument)) {
      const prefix = "#/components/schemas/";
      assert.ok(ref.startsWith(prefix), `Unexpected $ref format: ${ref}`);
      const target = ref.slice(prefix.length);
      assert.ok(schemaNames.has(target), `Missing referenced schema: ${target}`);
    }
  });
});
