import type { AccountStatus } from "../../../generated/prisma/enums.js";

export type Credentials = {
  email: string;
  password: string;
};

export type MerchantRegistrationInput = Credentials & {
  name?: string;
  phone?: string;
  merchantName: string;
  merchantSlug: string;
};

export type UserDto = {
  id: number;
  email: string;
  phone: string | null;
  name: string | null;
  isOwner: boolean;
  accountStatus: AccountStatus;
  isActive: boolean;
};

export type MerchantDto = {
  id: number;
  name: string;
  slug: string;
  isActive: boolean;
};

export type AuthenticatedUser = UserDto & {
  merchantId: number | null;
  merchantIsActive: boolean | null;
};

export type LoginIdentity = {
  user: UserDto;
  passwordHash: string;
  merchant: MerchantDto | null;
};
