import type { AccountStatus } from "../../../generated/prisma/enums.js";
import { HttpError } from "../../../lib/http-error.js";
import type { PaginationParams } from "../../../lib/pagination.js";
import { hashPassword } from "../../../lib/password.js";
import { getUniqueConstraintTarget } from "../../../lib/request-params.js";
import { merchantUsersRepository } from "./users.repository.js";
import type { CreateMerchantUserInput } from "./users.validation.js";

export const merchantUsersService = {
  async listUsers(merchantId: number, pagination: PaginationParams) {
    return merchantUsersRepository.listUsers(merchantId, pagination);
  },

  async createUser(merchantId: number, input: CreateMerchantUserInput) {
    const passwordHash = await hashPassword(input.password);
    try {
      return await merchantUsersRepository.createStaffUser(merchantId, {
        email: input.email,
        passwordHash,
        name: input.name,
        phone: input.phone,
      });
    } catch (error) {
      const target = getUniqueConstraintTarget(error);
      if (target !== null) {
        if (target.toLowerCase().includes("phone")) throw new HttpError(409, "PHONE_TAKEN");
        throw new HttpError(409, "EMAIL_TAKEN");
      }
      throw error;
    }
  },

  async updateUserStatus(
    merchantId: number,
    actorUserId: number,
    targetUserId: number,
    accountStatus: AccountStatus,
  ) {
    const target = await merchantUsersRepository.findUserInMerchant(merchantId, targetUserId);
    if (!target) throw new HttpError(404, "USER_NOT_FOUND");
    if (target.isOwner || target.id === actorUserId) {
      throw new HttpError(403, "CANNOT_MODIFY_OWNER_STATUS");
    }
    return merchantUsersRepository.updateUserStatus(merchantId, target.id, accountStatus);
  },

  async resetUserPassword(
    merchantId: number,
    actorUserId: number,
    targetUserId: number,
    newPassword: string,
  ): Promise<void> {
    const target = await merchantUsersRepository.findUserInMerchant(merchantId, targetUserId);
    if (!target) throw new HttpError(404, "USER_NOT_FOUND");
    if (target.isOwner || target.id === actorUserId) {
      throw new HttpError(403, "CANNOT_MODIFY_OWNER_STATUS");
    }
    const passwordHash = await hashPassword(newPassword);
    await merchantUsersRepository.resetUserPassword(merchantId, target.id, passwordHash, new Date());
  },
};
