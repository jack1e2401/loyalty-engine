import type { AccountStatus } from "../../../generated/prisma/enums.js";
import { prisma } from "../../../lib/prisma.js";

export interface MerchantUserDto {
  id: number;
  email: string;
  phone: string | null;
  name: string | null;
  isOwner: boolean;
  accountStatus: AccountStatus;
  createdAt: string;
  updatedAt: string;
}

const userSelect = {
  id: true,
  email: true,
  phone: true,
  name: true,
  isOwner: true,
  accountStatus: true,
  createdAt: true,
  updatedAt: true,
} as const;

type SelectedUser = {
  id: number;
  email: string;
  phone: string | null;
  name: string | null;
  isOwner: boolean;
  accountStatus: AccountStatus;
  createdAt: Date;
  updatedAt: Date;
};

function toUserDto(row: SelectedUser): MerchantUserDto {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const merchantUsersRepository = {
  async listUsers(merchantId: number): Promise<MerchantUserDto[]> {
    const rows = await prisma.user.findMany({
      where: { merchantId },
      orderBy: [{ isOwner: "desc" }, { id: "asc" }],
      select: userSelect,
    });
    return rows.map(toUserDto);
  },

  async createStaffUser(
    merchantId: number,
    input: { email: string; passwordHash: string; name?: string; phone?: string },
  ): Promise<MerchantUserDto> {
    const created = await prisma.user.create({
      data: {
        merchantId,
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name ?? null,
        phone: input.phone ?? null,
        isOwner: false,
        accountStatus: "ACTIVE",
      },
      select: userSelect,
    });
    return toUserDto(created);
  },

  async findUserInMerchant(merchantId: number, userId: number): Promise<MerchantUserDto | null> {
    const row = await prisma.user.findFirst({
      where: { id: userId, merchantId },
      select: userSelect,
    });
    return row ? toUserDto(row) : null;
  },

  async updateUserStatus(userId: number, accountStatus: AccountStatus): Promise<MerchantUserDto> {
    const updated = await prisma.user.update({
      where: { id: userId },
      data: { accountStatus },
      select: userSelect,
    });
    return toUserDto(updated);
  },
};
