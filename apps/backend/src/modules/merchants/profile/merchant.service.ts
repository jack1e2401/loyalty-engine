import { HttpError } from "../../../lib/http-error.js";
import { merchantRepository } from "./merchant.repository.js";

export const merchantService = {
  async getOwnMerchant(userId: number) {
    const merchant = await merchantRepository.findActiveMerchantByUserId(userId);
    if (!merchant) throw new HttpError(403, "MERCHANT_NOT_ACTIVE");
    return merchant;
  },
};
