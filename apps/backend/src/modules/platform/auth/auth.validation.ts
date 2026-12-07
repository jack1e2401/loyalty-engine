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

export function readChangePassword(value: unknown): { currentPassword: string; newPassword: string } {
  const input = readObject(value);
  if (Object.keys(input).some((key) => !["currentPassword", "newPassword"].includes(key))) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const currentPassword = readPassword(input.currentPassword, 1);
  const newPassword = readPassword(input.newPassword, 12);
  if (newPassword === currentPassword) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return { currentPassword, newPassword };
}
