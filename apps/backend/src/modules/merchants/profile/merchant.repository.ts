import { prisma } from "../../../lib/prisma.js";
import type { MerchantDto } from "../../platform/auth/auth.types.js";

export const merchantRepository = {
  async findActiveMerchantById(merchantId: number): Promise<MerchantDto | null> {
    return prisma.merchant.findFirst({
      where: { id: merchantId, isActive: true },
      select: { id: true, name: true, slug: true, isActive: true },
    });
  },

  async findActiveMerchantByUserId(userId: number): Promise<MerchantDto | null> {
    return prisma.merchant.findFirst({
      where: {
        isActive: true,
        OR: [
          { ownerId: userId },
          { staffMembers: { some: { id: userId, accountStatus: "ACTIVE" } } },
        ],
      },
      select: { id: true, name: true, slug: true, isActive: true },
    });
  },
};
