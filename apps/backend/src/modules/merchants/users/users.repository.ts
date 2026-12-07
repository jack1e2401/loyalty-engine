import type { AccountStatus } from "../../../generated/prisma/enums.js";
import { buildPaginationMeta, type PaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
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
  accountStatus: true,
  createdAt: true,
  updatedAt: true,
} as const;

type SelectedUser = {
  id: number;
  email: string;
  phone: string | null;
  name: string | null;
  accountStatus: AccountStatus;
  createdAt: Date;
  updatedAt: Date;
};

function toUserDto(row: SelectedUser, ownerId: number): MerchantUserDto {
  return {
    ...row,
    isOwner: row.id === ownerId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const merchantUsersRepository = {
  async listUsers(
    merchantId: number,
    pagination: PaginationParams,
  ): Promise<{ users: MerchantUserDto[]; pagination: PaginationMeta }> {
    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { ownerId: true },
    });
    if (!merchant) {
      return { users: [], pagination: buildPaginationMeta(pagination.page, pagination.limit, 0) };
    }

    const [total, rows] = await Promise.all([
      prisma.user.count({ where: { merchantId } }),
      prisma.user.findMany({
        where: { merchantId },
        orderBy: [{ id: "asc" }],
        skip: pagination.skip,
        take: pagination.limit,
        select: userSelect,
      }),
    ]);
    return {
      users: rows
        .map((row) => toUserDto(row, merchant.ownerId))
        .sort((a, b) => (a.isOwner === b.isOwner ? a.id - b.id : a.isOwner ? -1 : 1)),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  },

  async createStaffUser(
    merchantId: number,
    input: { email: string; passwordHash: string; name?: string; phone?: string },
  ): Promise<MerchantUserDto> {
    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { ownerId: true },
    });
    const created = await prisma.user.create({
      data: {
        merchantId,
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name ?? null,
        phone: input.phone ?? null,
        accountStatus: "ACTIVE",
      },
      select: userSelect,
    });
    return toUserDto(created, merchant?.ownerId ?? -1);
  },

  async findUserInMerchant(merchantId: number, userId: number): Promise<MerchantUserDto | null> {
    const [merchant, row] = await Promise.all([
      prisma.merchant.findUnique({
        where: { id: merchantId },
        select: { ownerId: true },
      }),
      prisma.user.findFirst({
        where: { id: userId, merchantId },
        select: userSelect,
      }),
    ]);
    if (!merchant || !row) return null;
    return toUserDto(row, merchant.ownerId);
  },

  async updateUserStatus(
    merchantId: number,
    userId: number,
    accountStatus: AccountStatus,
  ): Promise<MerchantUserDto> {
    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { ownerId: true },
    });
    const updated = await prisma.user.update({
      where: { id: userId },
      data: { accountStatus },
      select: userSelect,
    });
    return toUserDto(updated, merchant?.ownerId ?? -1);
  },

  async resetUserPassword(merchantId: number, userId: number, passwordHash: string, now = new Date()): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId, merchantId },
        data: { passwordHash },
        select: { id: true },
      });
      await tx.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
  },
};
