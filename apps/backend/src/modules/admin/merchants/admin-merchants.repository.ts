import { prisma } from "../../../lib/prisma.js";
import type { MerchantDto, UserDto } from "../../platform/auth/auth.types.js";
import type { CreateMerchantProvisionInput } from "./admin-merchants.validation.js";

export interface AdminMerchantListItem extends MerchantDto {
  owner: { id: number; email: string; name: string | null; phone: string | null };
  createdAt: string;
}

export const adminMerchantsRepository = {
  async createMerchantWithOwner(
    input: Omit<CreateMerchantProvisionInput, "password"> & { passwordHash: string },
  ): Promise<{ merchant: MerchantDto; user: UserDto }> {
    return prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          email: input.email,
          phone: input.phone ?? null,
          passwordHash: input.passwordHash,
          name: input.name ?? null,
          isOwner: true,
          accountStatus: "ACTIVE",
        },
        select: { id: true },
      });

      const merchant = await tx.merchant.create({
        data: {
          ownerId: createdUser.id,
          name: input.merchantName,
          slug: input.merchantSlug,
          isActive: true,
        },
        select: { id: true, name: true, slug: true, isActive: true },
      });

      const updatedUser = await tx.user.update({
        where: { id: createdUser.id },
        data: { merchantId: merchant.id },
        select: { id: true, email: true, phone: true, name: true, isOwner: true, accountStatus: true },
      });

      return {
        merchant,
        user: {
          ...updatedUser,
          isActive: updatedUser.accountStatus === "ACTIVE",
        },
      };
    });
  },

  async listMerchants(): Promise<AdminMerchantListItem[]> {
    const rows = await prisma.merchant.findMany({
      orderBy: { id: "desc" },
      select: {
        id: true,
        name: true,
        slug: true,
        isActive: true,
        createdAt: true,
        owner: { select: { id: true, email: true, name: true, phone: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      isActive: row.isActive,
      owner: row.owner,
      createdAt: row.createdAt.toISOString(),
    }));
  },

  async updateMerchantStatus(merchantId: number, isActive: boolean): Promise<MerchantDto | null> {
    const existing = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { id: true },
    });
    if (!existing) return null;

    return prisma.merchant.update({
      where: { id: merchantId },
      data: { isActive },
      select: { id: true, name: true, slug: true, isActive: true },
    });
  },
};
