import { Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { buildPaginationMeta, type PaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import type { CustomerLookupFilter, IdentifyCustomerInput } from "./customers.validation.js";

export interface EngineMembershipTierDto {
  id: number;
  code: string;
  name: string;
  threshold: string;
  multiplier: string;
  color: string | null;
  icon: string | null;
}

export interface EngineMembershipDto {
  id: number;
  programId: number;
  customerId: number;
  joinedAt: string;
  tier: EngineMembershipTierDto | null;
}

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

function toMembershipDto(row: {
  id: number;
  programId: number;
  customerId: number;
  joinedAt: Date;
  tier: {
    id: number;
    code: string;
    name: string;
    threshold: Prisma.Decimal;
    multiplier: Prisma.Decimal;
    color: string | null;
    icon: string | null;
  } | null;
}): EngineMembershipDto {
  return {
    id: row.id,
    programId: row.programId,
    customerId: row.customerId,
    joinedAt: row.joinedAt.toISOString(),
    tier: row.tier
      ? {
          id: row.tier.id,
          code: row.tier.code,
          name: row.tier.name,
          threshold: FixedDecimal.parse(row.tier.threshold.toString()).toString(),
          multiplier: FixedDecimal.parse(row.tier.multiplier.toString()).toString(),
          color: row.tier.color,
          icon: row.tier.icon,
        }
      : null,
  };
}

async function ensureMembershipInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  customerId: number,
): Promise<EngineMembershipDto | null> {
  const program = await tx.loyaltyProgram.findUnique({
    where: { merchantId },
    include: {
      activeVersion: {
        include: {
          tiers: { orderBy: { sortOrder: "asc" } },
        },
      },
    },
  });
  if (!program || !program.activeVersion) return null;

  const existingMembership = await tx.loyaltyMembership.findUnique({
    where: { customerId },
    include: { tier: true },
  });
  if (existingMembership) {
    return toMembershipDto(existingMembership);
  }

  let defaultTierId: number | null = null;
  if (program.activeVersion.qualificationMode !== "NONE") {
    const defaultTier =
      program.activeVersion.tiers.find((t) => FixedDecimal.parse(t.threshold.toString()).isZero()) ??
      program.activeVersion.tiers[0] ??
      null;
    defaultTierId = defaultTier?.id ?? null;
  }

  const createdMembership = await tx.loyaltyMembership.create({
    data: {
      programId: program.id,
      customerId,
      tierId: defaultTierId,
    },
    include: { tier: true },
  });
  return toMembershipDto(createdMembership);
}

export async function identifyCustomerInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  input: IdentifyCustomerInput,
): Promise<{ customer: EngineCustomerDto; created: boolean; membership: EngineMembershipDto | null }> {
  const existing = await tx.customer.findUnique({
    where: {
      merchantId_externalCustomerId: {
        merchantId,
        externalCustomerId: input.externalCustomerId,
      },
    },
    select: customerSelect,
  });

  if (!existing) {
    const created = await tx.customer.create({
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
    const membership = await ensureMembershipInTx(tx, merchantId, created.id);
    return { customer: toCustomerDto(created), created: true, membership };
  }

  const updateData = buildUpdateData(input);
  const customerRow =
    Object.keys(updateData).length === 0
      ? existing
      : await tx.customer.update({
          where: { id: existing.id, merchantId },
          data: updateData,
          select: customerSelect,
        });
  const membership = await ensureMembershipInTx(tx, merchantId, customerRow.id);
  return { customer: toCustomerDto(customerRow), created: false, membership };
}

async function identifyOnce(
  merchantId: number,
  input: IdentifyCustomerInput,
): Promise<{ customer: EngineCustomerDto; created: boolean; membership: EngineMembershipDto | null }> {
  return prisma.$transaction((tx) => identifyCustomerInTx(tx, merchantId, input));
}

export const engineCustomersRepository = {
  async identifyCustomer(
    merchantId: number,
    input: IdentifyCustomerInput,
  ): Promise<{ customer: EngineCustomerDto; created: boolean; membership: EngineMembershipDto | null }> {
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

  async findByExternalId(merchantId: number, externalCustomerId: string): Promise<EngineCustomerDto | null> {
    const row = await prisma.customer.findUnique({
      where: {
        merchantId_externalCustomerId: {
          merchantId,
          externalCustomerId,
        },
      },
      select: customerSelect,
    });
    return row ? toCustomerDto(row) : null;
  },

  async findMembership(merchantId: number, customerId: number): Promise<EngineMembershipDto | null> {
    const row = await prisma.loyaltyMembership.findFirst({
      where: {
        customerId,
        customer: { merchantId },
        program: { merchantId },
      },
      include: { tier: true },
    });
    return row ? toMembershipDto(row) : null;
  },
};
