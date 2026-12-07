import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";
import type { AuthenticatedUser, LoginIdentity, UserDto } from "./auth.types.js";

const userSelection = {
  id: true,
  email: true,
  phone: true,
  name: true,
  merchantId: true,
  accountStatus: true,
  merchant: { select: { id: true, ownerId: true, name: true, slug: true, isActive: true } },
  staffMerchant: { select: { id: true, ownerId: true, name: true, slug: true, isActive: true } },
} as const;

type SelectedMerchant = { id: number; ownerId: number; name: string; slug: string; isActive: boolean };

type SelectedAuthUser = {
  id: number;
  email: string;
  phone: string | null;
  name: string | null;
  merchantId: number | null;
  accountStatus: UserDto["accountStatus"];
  merchant: SelectedMerchant | null;
  staffMerchant: SelectedMerchant | null;
};

export function resolveConsistentMerchant(user: {
  id: number;
  merchantId: number | null;
  merchant: SelectedMerchant | null;
  staffMerchant: SelectedMerchant | null;
}): SelectedMerchant | null {
  if (user.merchant) {
    if (user.merchant.ownerId !== user.id || user.merchantId !== user.merchant.id) {
      throw new HttpError(409, "OWNER_MERCHANT_INCONSISTENT");
    }
    return user.merchant;
  }
  return user.staffMerchant ?? null;
}

function toUserDto(user: SelectedAuthUser, merchant: SelectedMerchant | null): UserDto {
  const isOwner = merchant !== null && merchant.ownerId === user.id;

  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    name: user.name,
    isOwner,
    accountStatus: user.accountStatus,
    isActive: user.accountStatus === "ACTIVE",
  };
}

export const authRepository = {
  async createRefreshSession(input: { userId: number; familyId: string; tokenHash: string; expiresAt: Date }) {
    return prisma.refreshSession.create({ data: input, select: { id: true } });
  },

  async findRefreshSession(tokenHash: string) {
    return prisma.refreshSession.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, familyId: true, expiresAt: true, revokedAt: true },
    });
  },

  async rotateRefreshSession(input: {
    currentId: number;
    userId: number;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const revoked = await tx.refreshSession.updateMany({
        where: { id: input.currentId, revokedAt: null, expiresAt: { gt: input.now } },
        data: { revokedAt: input.now },
      });
      if (revoked.count !== 1) return false;

      const replacement = await tx.refreshSession.create({
        data: {
          userId: input.userId,
          familyId: input.familyId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
        },
        select: { id: true },
      });
      await tx.refreshSession.update({
        where: { id: input.currentId },
        data: { replacedById: replacement.id },
      });
      return true;
    }, { isolationLevel: "Serializable" });
  },

  async revokeRefreshFamily(familyId: string, now = new Date()): Promise<void> {
    await prisma.refreshSession.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: now } });
  },

  async findByEmail(email: string): Promise<LoginIdentity | null> {
    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        ...userSelection,
        passwordHash: true,
      },
    });
    if (!user) return null;
    const merchant = resolveConsistentMerchant(user);
    return {
      user: toUserDto(user, merchant),
      passwordHash: user.passwordHash,
      merchant: merchant ? { id: merchant.id, name: merchant.name, slug: merchant.slug, isActive: merchant.isActive } : null,
    };
  },

  async findUser(userId: number): Promise<AuthenticatedUser | null> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: userSelection,
    });
    if (!user) return null;
    const merchant = resolveConsistentMerchant(user);
    return {
      ...toUserDto(user, merchant),
      merchantId: merchant?.id ?? user.merchantId ?? null,
      merchantIsActive: merchant?.isActive ?? null,
    };
  },

  async findPasswordHashByUserId(userId: number): Promise<string | null> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    return user?.passwordHash ?? null;
  },

  async changePasswordAndRevokeSessions(userId: number, passwordHash: string, now = new Date()): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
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
