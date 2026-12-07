import { sanitizeApiKeyScopes, type ApiKeyScope } from "../../../lib/api-key-scopes.js";
import { buildPaginationMeta, type PaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";

export interface ApiKeySummaryDto {
  id: number;
  name: string;
  keyPrefix: string;
  scopes: ApiKeyScope[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

const summarySelect = {
  id: true,
  name: true,
  keyPrefix: true,
  scopes: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
} as const;

type SelectedSummary = {
  id: number;
  name: string;
  keyPrefix: string;
  scopes: unknown;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

function toSummaryDto(row: SelectedSummary): ApiKeySummaryDto {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes: sanitizeApiKeyScopes(row.scopes),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export const apiKeysRepository = {
  async createKey(input: {
    merchantId: number;
    createdById: number;
    name: string;
    keyPrefix: string;
    hashedSecret: string;
    scopes: ApiKeyScope[];
    expiresAt?: Date;
  }): Promise<ApiKeySummaryDto> {
    const created = await prisma.merchantApiKey.create({
      data: {
        merchantId: input.merchantId,
        createdById: input.createdById,
        name: input.name,
        keyPrefix: input.keyPrefix,
        hashedSecret: input.hashedSecret,
        scopes: input.scopes,
        expiresAt: input.expiresAt ?? null,
      },
      select: summarySelect,
    });
    return toSummaryDto(created);
  },

  async listKeys(
    merchantId: number,
    pagination: PaginationParams,
  ): Promise<{ apiKeys: ApiKeySummaryDto[]; pagination: PaginationMeta }> {
    const [total, rows] = await Promise.all([
      prisma.merchantApiKey.count({ where: { merchantId } }),
      prisma.merchantApiKey.findMany({
        where: { merchantId },
        orderBy: { id: "desc" },
        skip: pagination.skip,
        take: pagination.limit,
        select: summarySelect,
      }),
    ]);
    return {
      apiKeys: rows.map(toSummaryDto),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  },

  async revokeKey(merchantId: number, keyId: number): Promise<ApiKeySummaryDto | null> {
    const existing = await prisma.merchantApiKey.findFirst({
      where: { id: keyId, merchantId },
      select: summarySelect,
    });
    if (!existing) return null;
    if (existing.revokedAt) return toSummaryDto(existing);

    const updated = await prisma.merchantApiKey.update({
      where: { id: keyId },
      data: { revokedAt: new Date() },
      select: summarySelect,
    });
    return toSummaryDto(updated);
  },

  async findByIdForMerchant(merchantId: number, keyId: number): Promise<ApiKeySummaryDto | null> {
    const existing = await prisma.merchantApiKey.findFirst({
      where: { id: keyId, merchantId },
      select: summarySelect,
    });
    return existing ? toSummaryDto(existing) : null;
  },

  async updateKey(
    merchantId: number,
    keyId: number,
    data: { name?: string; scopes?: ApiKeyScope[] },
  ): Promise<ApiKeySummaryDto> {
    const updated = await prisma.merchantApiKey.update({
      where: { id: keyId, merchantId },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.scopes !== undefined ? { scopes: data.scopes } : {}),
      },
      select: summarySelect,
    });
    return toSummaryDto(updated);
  },

  async findForVerification(keyPrefix: string) {
    return prisma.merchantApiKey.findUnique({
      where: { keyPrefix },
      select: {
        id: true,
        merchantId: true,
        keyPrefix: true,
        hashedSecret: true,
        scopes: true,
        expiresAt: true,
        revokedAt: true,
        merchant: { select: { isActive: true } },
      },
    });
  },

  async touchLastUsed(keyId: number): Promise<void> {
    await prisma.merchantApiKey.update({
      where: { id: keyId },
      data: { lastUsedAt: new Date() },
      select: { id: true },
    });
  },
};
