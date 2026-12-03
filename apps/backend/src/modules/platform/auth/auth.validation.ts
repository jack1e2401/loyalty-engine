import { HttpError } from "../../../lib/http-error.js";
import { readEmail, readObject, readPassword } from "../../../lib/request-params.js";
import type { Credentials } from "./auth.types.js";

export function readLogin(value: unknown): Credentials {
  const input = readObject(value);
  if (Object.keys(input).some((key) => !["email", "password"].includes(key))) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return {
    email: readEmail(input.email),
    password: readPassword(input.password, 1),
  };
}
