import { HttpError } from "../../../lib/http-error.js";
import type { PaginationParams } from "../../../lib/pagination.js";
import { hashPassword } from "../../../lib/password.js";
import { getUniqueConstraintTarget } from "../../../lib/request-params.js";
import { adminMerchantsRepository } from "./admin-merchants.repository.js";
import type { CreateMerchantProvisionInput } from "./admin-merchants.validation.js";

export const adminMerchantsService = {
  async listMerchants(pagination: PaginationParams) {
    return adminMerchantsRepository.listMerchants(pagination);
  },

  async createMerchant(input: CreateMerchantProvisionInput) {
    const passwordHash = await hashPassword(input.password);
    try {
      return await adminMerchantsRepository.createMerchantWithOwner({
        email: input.email,
        name: input.name,
        phone: input.phone,
        merchantName: input.merchantName,
        merchantSlug: input.merchantSlug,
        passwordHash,
      });
    } catch (error) {
      const target = getUniqueConstraintTarget(error);
      if (target !== null) {
        const lower = target.toLowerCase();
        if (lower.includes("slug")) throw new HttpError(409, "MERCHANT_SLUG_TAKEN");
        if (lower.includes("phone")) throw new HttpError(409, "PHONE_TAKEN");
        throw new HttpError(409, "EMAIL_TAKEN");
      }
      throw error;
    }
  },

  async setMerchantStatus(merchantId: number, isActive: boolean) {
    const merchant = await adminMerchantsRepository.updateMerchantStatus(merchantId, isActive);
    if (!merchant) throw new HttpError(404, "MERCHANT_NOT_FOUND");
    return merchant;
  },

  async getMerchantDetail(merchantId: number) {
    const detail = await adminMerchantsRepository.getMerchantDetail(merchantId);
    if (!detail) throw new HttpError(404, "MERCHANT_NOT_FOUND");
    return detail;
  },

  async resetOwnerPassword(merchantId: number, newPassword: string): Promise<void> {
    const passwordHash = await hashPassword(newPassword);
    const updated = await adminMerchantsRepository.resetOwnerPassword(merchantId, passwordHash, new Date());
    if (!updated) throw new HttpError(404, "MERCHANT_NOT_FOUND");
  },
};
