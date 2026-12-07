import { HttpError } from "../../../lib/http-error.js";
import { readEmail, readObject, readOptionalPhone, readPassword } from "../../../lib/request-params.js";

export interface CreateMerchantProvisionInput {
  email: string;
  password: string;
  name?: string;
  phone?: string;
  merchantName: string;
  merchantSlug: string;
}

function readMerchantSlug(raw: unknown): string {
  const slug = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (slug.length < 2 || slug.length > 80 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return slug;
}

export function readCreateMerchantInput(value: unknown): CreateMerchantProvisionInput {
  const input = readObject(value);
  const allowed = new Set(["email", "password", "name", "phone", "merchantName", "merchantSlug"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const merchantName = typeof input.merchantName === "string" ? input.merchantName.trim() : "";
  if (merchantName.length < 2 || merchantName.length > 191) {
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
    merchantName,
    merchantSlug: readMerchantSlug(input.merchantSlug),
  };
}

export function readMerchantStatusInput(value: unknown): { isActive: boolean } {
  const input = readObject(value);
  const keys = Object.keys(input);
  if (keys.length !== 1 || typeof input.isActive !== "boolean") {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return { isActive: input.isActive };
}

export function readResetOwnerPasswordInput(value: unknown): { newPassword: string } {
  const input = readObject(value);
  const keys = Object.keys(input);
  if (keys.length !== 1 || !Object.prototype.hasOwnProperty.call(input, "newPassword")) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return { newPassword: readPassword(input.newPassword, 12) };
}
