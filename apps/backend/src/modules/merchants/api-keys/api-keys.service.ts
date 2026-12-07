import { env } from "../../../config/env.js";
import { HttpError } from "../../../lib/http-error.js";
import type { PaginationMeta, PaginationParams } from "../../../lib/pagination.js";
import {
  generateApiKeyPair,
  hashApiKeySecret,
  retryOnKeyIdentifierCollision,
} from "./api-keys.crypto.js";
import { apiKeysRepository, type ApiKeySummaryDto } from "./api-keys.repository.js";
import type { CreateApiKeyInput, UpdateApiKeyInput } from "./api-keys.validation.js";

export const apiKeysService = {
  async listKeys(
    merchantId: number,
    pagination: PaginationParams,
  ): Promise<{ apiKeys: ApiKeySummaryDto[]; pagination: PaginationMeta }> {
    return apiKeysRepository.listKeys(merchantId, pagination);
  },

  async createKey(
    merchantId: number,
    createdById: number,
    input: CreateApiKeyInput,
  ): Promise<{ apiKey: ApiKeySummaryDto; plaintextKey: string }> {
    return retryOnKeyIdentifierCollision(async () => {
      const { identifier, secret, plaintextKey } = generateApiKeyPair();
      const hashedSecret = hashApiKeySecret(secret, env.apiKeyPepper);
      const apiKey = await apiKeysRepository.createKey({
        merchantId,
        createdById,
        name: input.name,
        keyPrefix: identifier,
        hashedSecret,
        scopes: input.scopes,
        expiresAt: input.expiresAt,
      });
      return { apiKey, plaintextKey };
    });
  },

  async revokeKey(merchantId: number, keyId: number): Promise<ApiKeySummaryDto> {
    const revoked = await apiKeysRepository.revokeKey(merchantId, keyId);
    if (!revoked) throw new HttpError(404, "API_KEY_NOT_FOUND");
    return revoked;
  },

  async updateKey(merchantId: number, keyId: number, input: UpdateApiKeyInput): Promise<ApiKeySummaryDto> {
    const existing = await apiKeysRepository.findByIdForMerchant(merchantId, keyId);
    if (!existing) throw new HttpError(404, "API_KEY_NOT_FOUND");
    if (existing.revokedAt !== null) throw new HttpError(409, "API_KEY_REVOKED");
    if (existing.expiresAt !== null && new Date(existing.expiresAt) <= new Date()) {
      throw new HttpError(409, "API_KEY_EXPIRED");
    }
    return apiKeysRepository.updateKey(merchantId, keyId, input);
  },
};
