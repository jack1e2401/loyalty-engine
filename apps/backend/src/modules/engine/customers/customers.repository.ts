import { Prisma } from "../../../generated/prisma/client.js";
import { buildPaginationMeta, type PaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import type { CustomerLookupFilter, IdentifyCustomerInput } from "./customers.validation.js";

export interface EngineCustomerDto {
  id: number;
  merchantId: number;
  externalCustomerId: string;
  email: string | null;
  phone: string | null;
  displayName: string | null;
  metadata: Prisma.JsonValue | null;
  createdAt: string;
  updatedAt: string;
}

const customerSelect = {
  id: true,
  merchantId: true,
  externalCustomerId: true,
  email: true,
  phone: true,
  displayName: true,
  metadata: true,
  createdAt: true,
  updatedAt: true,
} as const;

type SelectedCustomer = {
  id: number;
  merchantId: number;
  externalCustomerId: string;
  email: string | null;
  phone: string | null;
  displayName: string | null;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
};

function toCustomerDto(row: SelectedCustomer): EngineCustomerDto {
  return {
    id: row.id,
    merchantId: row.merchantId,
    externalCustomerId: row.externalCustomerId,
    email: row.email,
    phone: row.phone,
    displayName: row.displayName,
    metadata: row.metadata,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function buildUpdateData(input: IdentifyCustomerInput): Prisma.CustomerUpdateInput {
  const data: Prisma.CustomerUpdateInput = {};
  if (input.email !== undefined) data.email = input.email;
  if (input.phone !== undefined) data.phone = input.phone;
  if (input.displayName !== undefined) data.displayName = input.displayName;
  if (input.metadata !== undefined) {
    data.metadata = input.metadata === null ? Prisma.JsonNull : input.metadata;
  }
  return data;
}

function isRetryableIdentifyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "P2002" || error.code === "P2034";
}

async function identifyOnce(
  merchantId: number,
  input: IdentifyCustomerInput,
): Promise<{ customer: EngineCustomerDto; created: boolean }> {
  const existing = await prisma.customer.findUnique({
    where: {
      merchantId_externalCustomerId: {
        merchantId,
        externalCustomerId: input.externalCustomerId,
      },
    },
    select: customerSelect,
  });

  if (!existing) {
    const created = await prisma.customer.create({
      data: {
        merchantId,
        externalCustomerId: input.externalCustomerId,
        email: input.email ?? null,
        phone: input.phone ?? null,
        displayName: input.displayName ?? null,
        ...(input.metadata !== undefined
          ? { metadata: input.metadata === null ? Prisma.JsonNull : input.metadata }
          : {}),
      },
      select: customerSelect,
    });
    return { customer: toCustomerDto(created), created: true };
  }

  const updateData = buildUpdateData(input);
  if (Object.keys(updateData).length === 0) {
    return { customer: toCustomerDto(existing), created: false };
  }

  const updated = await prisma.customer.update({
    where: { id: existing.id, merchantId },
    data: updateData,
    select: customerSelect,
  });
  return { customer: toCustomerDto(updated), created: false };
}

export const engineCustomersRepository = {
  async identifyCustomer(
    merchantId: number,
    input: IdentifyCustomerInput,
  ): Promise<{ customer: EngineCustomerDto; created: boolean }> {
    const maxAttempts = 10;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await identifyOnce(merchantId, input);
      } catch (error) {
        // Concurrent first-time identify for the same (merchantId, externalCustomerId) can race on INSERT.
        if (isRetryableIdentifyError(error) && attempt < maxAttempts) {
          continue;
        }
        throw error;
      }
    }
    throw new Error("Unreachable identifyCustomer retry state");
  },

  async findCustomers(
    merchantId: number,
    filter: CustomerLookupFilter,
    pagination: PaginationParams,
  ): Promise<{ customers: EngineCustomerDto[]; pagination: PaginationMeta }> {
    const where = {
      merchantId,
      ...(filter.externalCustomerId ? { externalCustomerId: filter.externalCustomerId } : {}),
      ...(filter.email ? { email: filter.email } : {}),
      ...(filter.phone ? { phone: filter.phone } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.customer.count({ where }),
      prisma.customer.findMany({
        where,
        orderBy: { id: "desc" },
        skip: pagination.skip,
        take: pagination.limit,
        select: customerSelect,
      }),
    ]);
    return {
      customers: rows.map(toCustomerDto),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  },

  async findById(merchantId: number, customerId: number): Promise<EngineCustomerDto | null> {
    const row = await prisma.customer.findFirst({
      where: { id: customerId, merchantId },
      select: customerSelect,
    });
    return row ? toCustomerDto(row) : null;
  },
};
