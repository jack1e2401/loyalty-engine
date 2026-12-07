import { randomUUID } from "node:crypto";
import { signAccessToken } from "../../../lib/access-token.js";
import { HttpError } from "../../../lib/http-error.js";
import { hashPassword, verifyPassword } from "../../../lib/password.js";
import { withTransactionRetry } from "../../../lib/prisma-transaction.js";
import { authRepository } from "./auth.repository.js";
import type { Credentials, UserDto } from "./auth.types.js";
import { generateRefreshToken, hashRefreshToken, REFRESH_SESSION_TTL_MS } from "./refresh-session.js";

type AuthSessionResult = { accessToken: string; user: UserDto; refreshToken: string };

function assertEligible(user: Awaited<ReturnType<typeof authRepository.findUser>>): asserts user is NonNullable<typeof user> {
  if (!user) throw new HttpError(401, "INVALID_REFRESH_TOKEN");
  if (user.accountStatus === "SUSPENDED" || !user.isActive) {
    throw new HttpError(403, "ACCOUNT_SUSPENDED");
  }
  if (user.merchantId !== null && user.merchantIsActive !== true) {
    throw new HttpError(403, "MERCHANT_NOT_ACTIVE");
  }
}

export const authService = {
  async login(input: Credentials): Promise<AuthSessionResult> {
    const identity = await authRepository.findByEmail(input.email);
    if (!identity || !(await verifyPassword(input.password, identity.passwordHash))) {
      throw new HttpError(401, "INVALID_CREDENTIALS");
    }

    assertEligible({
      ...identity.user,
      merchantId: identity.merchant?.id ?? null,
      merchantIsActive: identity.merchant?.isActive ?? null,
    });

    const refreshToken = generateRefreshToken();
    const now = new Date();
    await authRepository.createRefreshSession({
      userId: identity.user.id,
      familyId: randomUUID(),
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(now.getTime() + REFRESH_SESSION_TTL_MS),
    });

    return {
      accessToken: await signAccessToken(identity.user.id),
      user: identity.user,
      refreshToken,
    };
  },

  async refresh(token: string): Promise<AuthSessionResult> {
    const current = await authRepository.findRefreshSession(hashRefreshToken(token));
    if (!current) throw new HttpError(401, "INVALID_REFRESH_TOKEN");

    const now = new Date();
    if (current.revokedAt || current.expiresAt <= now) {
      await authRepository.revokeRefreshFamily(current.familyId, now);
      throw new HttpError(401, "INVALID_REFRESH_TOKEN");
    }

    const identity = await authRepository.findUser(current.userId);
    try {
      assertEligible(identity);
    } catch (error) {
      await authRepository.revokeRefreshFamily(current.familyId, now);
      throw error;
    }

    const refreshToken = generateRefreshToken();
    const rotated = await withTransactionRetry(() =>
      authRepository.rotateRefreshSession({
        currentId: current.id,
        userId: current.userId,
        familyId: current.familyId,
        tokenHash: hashRefreshToken(refreshToken),
        expiresAt: new Date(now.getTime() + REFRESH_SESSION_TTL_MS),
        now,
      }),
    );

    if (!rotated) {
      await authRepository.revokeRefreshFamily(current.familyId, now);
      throw new HttpError(401, "INVALID_REFRESH_TOKEN");
    }

    return {
      accessToken: await signAccessToken(identity.id),
      user: identity,
      refreshToken,
    };
  },

  async logout(token: string | null): Promise<void> {
    if (!token) return;
    const current = await authRepository.findRefreshSession(hashRefreshToken(token));
    if (current) {
      await authRepository.revokeRefreshFamily(current.familyId, new Date());
    }
  },

  async changePassword(userId: number, input: { currentPassword: string; newPassword: string }): Promise<void> {
    const currentHash = await authRepository.findPasswordHashByUserId(userId);
    if (!currentHash || !(await verifyPassword(input.currentPassword, currentHash))) {
      throw new HttpError(401, "INVALID_CREDENTIALS");
    }
    const newHash = await hashPassword(input.newPassword);
    await authRepository.changePasswordAndRevokeSessions(userId, newHash, new Date());
  },
};
