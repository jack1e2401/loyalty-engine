import type {
  Prisma,
  Reward,
  RewardRedemption,
  Voucher,
  VoucherProviderOperation,
} from "../../../generated/prisma/client.js";
import { buildPaginationMeta, type PaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import { dbDecimalToFixed } from "../points/points.decimal.js";
import {
  MAX_PROVIDER_ATTEMPTS,
  type RedemptionListFilter,
  type RewardDto,
  type RewardListFilter,
  type RewardRedemptionDto,
  type VoucherDto,
  type VoucherListFilter,
  type VoucherProviderOperationDto,
} from "./rewards.types.js";

function toDecimalString(value: Parameters<typeof dbDecimalToFixed>[0]): string {
  return dbDecimalToFixed(value).toString();
}

function toNullableDecimalString(value: Parameters<typeof dbDecimalToFixed>[0] | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return toDecimalString(value);
}

export function mapRewardToDto(row: Reward): RewardDto {
  return {
    id: row.id,
    merchantId: row.merchantId,
    status: row.status,
    name: row.name,
    description: row.description,
    pointCost: toDecimalString(row.pointCost),
    type: row.type,
    value: toDecimalString(row.value),
    currency: row.currency,
    minOrderAmount: toNullableDecimalString(row.minOrderAmount),
    maxDiscountAmount: toNullableDecimalString(row.maxDiscountAmount),
    validityDays: row.validityDays,
    stockTotal: row.stockTotal,
    issuedCount: row.issuedCount,
    providerKey: row.providerKey,
    externalOfferId: row.externalOfferId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function mapVoucherToDto(row: Voucher): VoucherDto {
  return {
    id: row.id,
    redemptionId: row.redemptionId,
    merchantId: row.merchantId,
    customerId: row.customerId,
    providerKey: row.providerKey,
    providerVoucherId: row.providerVoucherId,
    code: row.code,
    state: row.state,
    type: row.type,
    value: toDecimalString(row.value),
    currency: row.currency,
    minOrderAmount: toNullableDecimalString(row.minOrderAmount),
    maxDiscountAmount: toNullableDecimalString(row.maxDiscountAmount),
    issuedAt: row.issuedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    usedAt: row.usedAt ? row.usedAt.toISOString() : null,
    orderId: row.orderId,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    cancelReason: row.cancelReason,
    cancelReverseLedgerId: row.cancelReverseLedgerId,
    acceptedMerchantScope: Array.isArray(row.acceptedMerchantScope)
      ? (row.acceptedMerchantScope as number[])
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function mapRedemptionToDto(
  row: RewardRedemption & { voucher?: Voucher | null },
): RewardRedemptionDto {
  return {
    id: row.id,
    merchantId: row.merchantId,
    customerId: row.customerId,
    rewardId: row.rewardId,
    idempotencyKey: row.idempotencyKey,
    externalOperationId: row.externalOperationId,
    state: row.state,
    providerKey: row.providerKey,
    externalOfferId: row.externalOfferId,
    pointCostSnapshot: toDecimalString(row.pointCostSnapshot),
    typeSnapshot: row.typeSnapshot,
    valueSnapshot: toDecimalString(row.valueSnapshot),
    currencySnapshot: row.currencySnapshot,
    minOrderAmountSnapshot: toNullableDecimalString(row.minOrderAmountSnapshot),
    maxDiscountAmountSnapshot: toNullableDecimalString(row.maxDiscountAmountSnapshot),
    validityDaysSnapshot: row.validityDaysSnapshot,
    rewardNameSnapshot: row.rewardNameSnapshot,
    burnLedgerId: row.burnLedgerId,
    reverseLedgerId: row.reverseLedgerId,
    attemptCount: row.attemptCount,
    lastErrorCode: row.lastErrorCode,
    lastErrorMessage: row.lastErrorMessage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    voucher: row.voucher ? mapVoucherToDto(row.voucher) : null,
  };
}

export function mapVoucherOpToDto(row: VoucherProviderOperation): VoucherProviderOperationDto {
  return {
    id: row.id,
    voucherId: row.voucherId,
    merchantId: row.merchantId,
    operationType: row.operationType,
    externalOperationId: row.externalOperationId,
    state: row.state,
    attemptCount: row.attemptCount,
    lastErrorCode: row.lastErrorCode,
    lastErrorMessage: row.lastErrorMessage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

export async function lockRewardForUpdate(
  tx: Prisma.TransactionClient,
  merchantId: number,
  rewardId: number,
): Promise<Reward | null> {
  const rows = await tx.$queryRaw<Reward[]>`
    SELECT id, merchantId, status, name, description, pointCost, type, value, currency,
           minOrderAmount, maxDiscountAmount, validityDays, stockTotal, issuedCount,
           providerKey, externalOfferId, createdAt, updatedAt
    FROM Reward
    WHERE id = ${rewardId} AND merchantId = ${merchantId}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function lockRedemptionById(
  tx: Prisma.TransactionClient,
  redemptionId: number,
): Promise<RewardRedemption | null> {
  const rows = await tx.$queryRaw<RewardRedemption[]>`
    SELECT id, merchantId, customerId, rewardId, idempotencyKey, requestHash,
           externalOperationId, state, providerKey, externalOfferId,
           pointCostSnapshot, typeSnapshot, valueSnapshot, currencySnapshot,
           minOrderAmountSnapshot, maxDiscountAmountSnapshot, validityDaysSnapshot,
           rewardNameSnapshot, burnLedgerId, reverseLedgerId, attemptCount, leaseUntil,
           lastErrorCode, lastErrorMessage, resultMetadata, createdAt, updatedAt, completedAt
    FROM RewardRedemption
    WHERE id = ${redemptionId}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function lockVoucherForUpdate(
  tx: Prisma.TransactionClient,
  merchantId: number,
  selector: { code?: string; voucherId?: number },
): Promise<Voucher | null> {
  if (selector.voucherId !== undefined) {
    const rows = await tx.$queryRaw<Voucher[]>`
      SELECT id, redemptionId, merchantId, customerId, providerKey, providerVoucherId,
             code, state, type, value, currency, minOrderAmount, maxDiscountAmount,
             issuedAt, expiresAt, usedAt, orderId, redeemIdempotencyKey, redeemRequestHash,
             cancelledAt, cancelReason, cancelReverseLedgerId, acceptedMerchantScope,
             createdAt, updatedAt
      FROM Voucher
      WHERE id = ${selector.voucherId} AND merchantId = ${merchantId}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }
  const rows = await tx.$queryRaw<Voucher[]>`
    SELECT id, redemptionId, merchantId, customerId, providerKey, providerVoucherId,
           code, state, type, value, currency, minOrderAmount, maxDiscountAmount,
           issuedAt, expiresAt, usedAt, orderId, redeemIdempotencyKey, redeemRequestHash,
           cancelledAt, cancelReason, cancelReverseLedgerId, acceptedMerchantScope,
           createdAt, updatedAt
    FROM Voucher
    WHERE code = ${selector.code!} AND merchantId = ${merchantId}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function listRewards(
  merchantId: number,
  filter: RewardListFilter,
  pagination: PaginationParams,
): Promise<{ items: RewardDto[]; meta: PaginationMeta }> {
  const where: Prisma.RewardWhereInput = {
    merchantId,
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.providerKey ? { providerKey: filter.providerKey } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.reward.findMany({
      where,
      orderBy: [{ id: "desc" }],
      skip: pagination.skip,
      take: pagination.limit,
    }),
    prisma.reward.count({ where }),
  ]);

  return {
    items: rows.map(mapRewardToDto),
    meta: buildPaginationMeta(pagination.page, pagination.limit, total),
  };
}

export async function listRedemptions(
  merchantId: number,
  filter: RedemptionListFilter,
  pagination: PaginationParams,
): Promise<{ items: RewardRedemptionDto[]; meta: PaginationMeta }> {
  const where: Prisma.RewardRedemptionWhereInput = {
    merchantId,
    ...(filter.state ? { state: filter.state } : {}),
    ...(filter.customerId !== undefined ? { customerId: filter.customerId } : {}),
    ...(filter.rewardId !== undefined ? { rewardId: filter.rewardId } : {}),
    ...(filter.providerKey ? { providerKey: filter.providerKey } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.rewardRedemption.findMany({
      where,
      include: { voucher: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: pagination.skip,
      take: pagination.limit,
    }),
    prisma.rewardRedemption.count({ where }),
  ]);

  return {
    items: rows.map(mapRedemptionToDto),
    meta: buildPaginationMeta(pagination.page, pagination.limit, total),
  };
}

export async function listVouchers(
  merchantId: number,
  filter: VoucherListFilter,
  pagination: PaginationParams,
): Promise<{ items: VoucherDto[]; meta: PaginationMeta }> {
  const where: Prisma.VoucherWhereInput = {
    merchantId,
    ...(filter.state ? { state: filter.state } : {}),
    ...(filter.customerId !== undefined ? { customerId: filter.customerId } : {}),
    ...(filter.providerKey ? { providerKey: filter.providerKey } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.voucher.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: pagination.skip,
      take: pagination.limit,
    }),
    prisma.voucher.count({ where }),
  ]);

  return {
    items: rows.map(mapVoucherToDto),
    meta: buildPaginationMeta(pagination.page, pagination.limit, total),
  };
}

export async function claimRedemptionAttempt(
  redemptionId: number,
  now: Date,
  leaseUntil: Date,
): Promise<boolean> {
  const result = await prisma.rewardRedemption.updateMany({
    where: {
      id: redemptionId,
      state: "PENDING",
      attemptCount: { lt: MAX_PROVIDER_ATTEMPTS },
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    data: {
      attemptCount: { increment: 1 },
      leaseUntil,
    },
  });
  return result.count === 1;
}

export async function claimVoucherOpAttempt(
  opId: number,
  now: Date,
  leaseUntil: Date,
): Promise<boolean> {
  const result = await prisma.voucherProviderOperation.updateMany({
    where: {
      id: opId,
      state: "PENDING",
      attemptCount: { lt: MAX_PROVIDER_ATTEMPTS },
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    data: {
      attemptCount: { increment: 1 },
      leaseUntil,
    },
  });
  return result.count === 1;
}
