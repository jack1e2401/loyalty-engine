import { HttpError } from "../../../lib/http-error.js";
import { readEmail, readObject, readOptionalPhone, readPassword } from "../../../lib/request-params.js";
import type { AccountStatus } from "../../../generated/prisma/enums.js";

export interface CreateMerchantUserInput {
  email: string;
  password: string;
  name?: string;
  phone?: string;
}

export function readCreateMerchantUserInput(value: unknown): CreateMerchantUserInput {
  const input = readObject(value);
  const allowed = new Set(["email", "password", "name", "phone"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  let name: string | undefined;
  if (input.name !== undefined) {
    if (typeof input.name !== "string") throw new HttpError(400, "INVALID_INPUT");
    const trimmed = input.name.trim();
    if (trimmed.length === 0 || trimmed.length > 191) throw new HttpError(400, "INVALID_INPUT");
    name = trimmed;
  }

  const phone = readOptionalPhone(input.phone);

  return {
    email: readEmail(input.email),
    password: readPassword(input.password, 12),
    ...(name ? { name } : {}),
    ...(phone ? { phone } : {}),
  };
}

export function readMerchantUserStatusInput(value: unknown): { accountStatus: AccountStatus } {
  const input = readObject(value);
  const keys = Object.keys(input);
  if (keys.length !== 1 || (input.accountStatus !== "ACTIVE" && input.accountStatus !== "SUSPENDED")) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return { accountStatus: input.accountStatus };
}

export function readResetUserPasswordInput(value: unknown): { newPassword: string } {
  const input = readObject(value);
  const keys = Object.keys(input);
  if (keys.length !== 1 || !Object.prototype.hasOwnProperty.call(input, "newPassword")) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return { newPassword: readPassword(input.newPassword, 12) };
}
