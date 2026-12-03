import { resolveConsistentMerchant } from "../../platform/auth/auth.repository.js";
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
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        merchantId: true,
        accountStatus: true,
        merchant: { select: { id: true, ownerId: true, name: true, slug: true, isActive: true } },
        staffMerchant: { select: { id: true, ownerId: true, name: true, slug: true, isActive: true } },
      },
    });
    if (!user || user.accountStatus !== "ACTIVE") return null;

    const merchant = resolveConsistentMerchant(user);
    if (!merchant || !merchant.isActive) return null;

    return {
      id: merchant.id,
      name: merchant.name,
      slug: merchant.slug,
      isActive: merchant.isActive,
    };
  },
};
