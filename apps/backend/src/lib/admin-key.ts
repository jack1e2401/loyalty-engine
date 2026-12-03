import { createHash, timingSafeEqual } from "node:crypto";
import { HttpError } from "./http-error.js";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function assertValidAdminKey(provided: string | undefined, configured: string): void {
  const expected = configured.trim();
  if (!expected) throw new HttpError(503, "ADMIN_API_NOT_CONFIGURED");

  const candidate = typeof provided === "string" ? provided.trim() : "";
  if (!candidate) throw new HttpError(401, "ADMIN_KEY_REQUIRED");

  if (!timingSafeEqual(sha256(candidate), sha256(expected))) {
    throw new HttpError(401, "INVALID_ADMIN_KEY");
  }
}
