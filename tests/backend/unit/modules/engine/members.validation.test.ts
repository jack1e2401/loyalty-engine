import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../../../../../apps/backend/src/lib/http-error.js";
import {
  readIdentifyMemberInput,
  readMemberLookupQuery,
} from "../../../../../apps/backend/src/modules/engine/members/members.validation.js";

describe("engine members validation", () => {
  it("requires email, keeps phone optional, and preserves metadata", () => {
    const parsed = readIdentifyMemberInput({
      email: "  USER@Example.COM ",
      phone: " 0901234567 ",
      displayName: "  Nguyen Van A ",
      metadata: { channel: "zalo-mini-app", vip: true },
    });

    assert.deepEqual(parsed, {
      email: "user@example.com",
      phone: "0901234567",
      displayName: "Nguyen Van A",
      metadata: { channel: "zalo-mini-app", vip: true },
    });

    const emailOnly = readIdentifyMemberInput({ email: "member@shop.vn" });
    assert.equal(emailOnly.email, "member@shop.vn");
    assert.equal(emailOnly.phone, undefined);
  });

  it("validates lookup query parameters", () => {
    assert.deepEqual(readMemberLookupQuery({ email: " Test@Shop.VN " }), { email: "test@shop.vn" });
    assert.deepEqual(readMemberLookupQuery({ phone: " 0901234567 " }), { phone: "0901234567" });
    assert.deepEqual(readMemberLookupQuery({}), {});
  });

  it("rejects missing email, bad phone, non-object metadata, and unknown fields", () => {
    assert.throws(
      () => readIdentifyMemberInput({ phone: "0901234567" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyMemberInput({ email: "not-an-email" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyMemberInput({ email: "a@b.com", phone: "12" }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyMemberInput({ email: "a@b.com", metadata: ["not-an-object"] }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
    assert.throws(
      () => readIdentifyMemberInput({ email: "a@b.com", points: 999 }),
      (err) => err instanceof HttpError && err.statusCode === 400,
    );
  });
});
