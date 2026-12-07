import { Prisma, type PointLedgerType } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { dbDecimalToFixed, formatPointDecimal } from "./points.decimal.js";
import type { PointLedgerMetadata, PointMutationResult } from "./points.types.js";

export interface LockedWallet {
  id: number;
  merchantId: number;
  customerId: number;
  balance: FixedDecimal;
}

export interface LockedLot {
  id: number;
  walletId: number;
  earnLedgerId: number;
  originalAmount: FixedDecimal;
  remainingAmount: FixedDecimal;
  earnedAt: Date;
  expiresAt: Date | null;
}

export interface LockedLedgerRow {
  id: number;
  merchantId: number;
  walletId: number;
  type: PointLedgerType;
  amount: FixedDecimal;
  balanceAfter: FixedDecimal;
  source: string;
  referenceId: string;
  idempotencyKey: string;
  requestHash: string;
  reversalOfId: number | null;
  metadata: PointLedgerMetadata;
  createdAt: Date;
}

interface RawWalletRow {
  id: number | bigint;
  merchantId: number | bigint;
  customerId: number | bigint;
  balance: Prisma.Decimal | string;
}

interface RawLotRow {
  id: number | bigint;
  walletId: number | bigint;
  earnLedgerId: number | bigint;
  originalAmount: Prisma.Decimal | string;
  remainingAmount: Prisma.Decimal | string;
  earnedAt: Date | string;
  expiresAt: Date | string | null;
}

interface RawLedgerRow {
  id: number | bigint;
  merchantId: number | bigint;
  walletId: number | bigint;
  type: PointLedgerType;
  amount: Prisma.Decimal | string;
  balanceAfter: Prisma.Decimal | string;
  source: string;
  referenceId: string;
  idempotencyKey: string;
  requestHash: string;
  reversalOfId: number | bigint | null;
  metadata: unknown;
  createdAt: Date | string;
}

export function toMySqlUtcDateTime(date: Date): string {
  return date.toISOString().slice(0, 23).replace("T", " ");
}

function parseRawDate(value: Date | string): Date {
  if (value instanceof Date) return value;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)) {
    return new Date(`${trimmed.replace(" ", "T")}Z`);
  }
  return new Date(trimmed);
}

function parseRawMetadata(value: unknown): PointLedgerMetadata {
  if (typeof value === "string") {
    return JSON.parse(value) as PointLedgerMetadata;
  }
  return value as PointLedgerMetadata;
}

function mapRawWalletRow(row: RawWalletRow): LockedWallet {
  return {
    id: Number(row.id),
    merchantId: Number(row.merchantId),
    customerId: Number(row.customerId),
    balance: dbDecimalToFixed(row.balance),
  };
}

function mapRawLotRow(row: RawLotRow): LockedLot {
  return {
    id: Number(row.id),
    walletId: Number(row.walletId),
    earnLedgerId: Number(row.earnLedgerId),
    originalAmount: dbDecimalToFixed(row.originalAmount),
    remainingAmount: dbDecimalToFixed(row.remainingAmount),
    earnedAt: parseRawDate(row.earnedAt),
    expiresAt: row.expiresAt === null ? null : parseRawDate(row.expiresAt),
  };
}

function mapRawLedgerRow(row: RawLedgerRow): LockedLedgerRow {
  return {
    id: Number(row.id),
    merchantId: Number(row.merchantId),
    walletId: Number(row.walletId),
    type: row.type,
    amount: dbDecimalToFixed(row.amount),
    balanceAfter: dbDecimalToFixed(row.balanceAfter),
    source: row.source,
    referenceId: row.referenceId,
    idempotencyKey: row.idempotencyKey,
    requestHash: row.requestHash,
    reversalOfId: row.reversalOfId === null ? null : Number(row.reversalOfId),
    metadata: parseRawMetadata(row.metadata),
    createdAt: parseRawDate(row.createdAt),
  };
}

export function mapLedgerToMutationResult(
  ledger: {
    id: number;
    walletId: number;
    type: PointLedgerType;
    amount: FixedDecimal | Prisma.Decimal | string;
    balanceAfter: FixedDecimal | Prisma.Decimal | string;
    source: string;
    referenceId: string;
    idempotencyKey: string;
    reversalOfId: number | null;
    metadata: PointLedgerMetadata;
    createdAt: Date;
  },
  customerId: number,
  replayed: boolean,
): PointMutationResult {
  return {
    replayed,
    ledgerId: ledger.id,
    walletId: ledger.walletId,
    customerId,
    type: ledger.type,
    amount: formatPointDecimal(ledger.amount),
    balanceAfter: formatPointDecimal(ledger.balanceAfter),
    source: ledger.source,
    referenceId: ledger.referenceId,
    idempotencyKey: ledger.idempotencyKey,
    reversalOfId: ledger.reversalOfId,
    createdAt: ledger.createdAt.toISOString(),
    metadata: ledger.metadata,
  };
}

export async function lockWalletForUpdate(
  tx: Prisma.TransactionClient,
  merchantId: number,
  customerId: number,
  createIfMissing: boolean,
): Promise<LockedWallet | null> {
  const existing = await tx.$queryRaw<RawWalletRow[]>(
    Prisma.sql`SELECT id, merchantId, customerId, balance FROM PointWallet WHERE merchantId = ${merchantId} AND customerId = ${customerId} FOR UPDATE`,
  );
  if (existing.length > 0) return mapRawWalletRow(existing[0]!);
  if (!createIfMissing) return null;

  const created = await tx.pointWallet.create({
    data: { merchantId, customerId, balance: "0" },
  });
  const locked = await tx.$queryRaw<RawWalletRow[]>(
    Prisma.sql`SELECT id, merchantId, customerId, balance FROM PointWallet WHERE id = ${created.id} FOR UPDATE`,
  );
  if (locked.length === 0) throw new HttpError(500, "WALLET_LOCK_FAILED");
  return mapRawWalletRow(locked[0]!);
}

export async function lockWalletByIdForUpdate(
  tx: Prisma.TransactionClient,
  walletId: number,
): Promise<LockedWallet | null> {
  const rows = await tx.$queryRaw<RawWalletRow[]>(
    Prisma.sql`SELECT id, merchantId, customerId, balance FROM PointWallet WHERE id = ${walletId} FOR UPDATE`,
  );
  return rows.length > 0 ? mapRawWalletRow(rows[0]!) : null;
}

export async function findLedgerByIdempotencyKeyLocked(
  tx: Prisma.TransactionClient,
  merchantId: number,
  idempotencyKey: string,
): Promise<LockedLedgerRow | null> {
  const rows = await tx.$queryRaw<RawLedgerRow[]>(
    Prisma.sql`SELECT id, merchantId, walletId, type, amount, balanceAfter, source, referenceId, idempotencyKey, requestHash, reversalOfId, metadata, createdAt FROM PointLedger WHERE merchantId = ${merchantId} AND idempotencyKey = ${idempotencyKey} FOR SHARE`,
  );
  return rows.length > 0 ? mapRawLedgerRow(rows[0]!) : null;
}

export async function findLedgerByIdLocked(
  tx: Prisma.TransactionClient,
  merchantId: number,
  walletId: number,
  ledgerId: number,
): Promise<LockedLedgerRow | null> {
  const rows = await tx.$queryRaw<RawLedgerRow[]>(
    Prisma.sql`SELECT id, merchantId, walletId, type, amount, balanceAfter, source, referenceId, idempotencyKey, requestHash, reversalOfId, metadata, createdAt FROM PointLedger WHERE id = ${ledgerId} AND merchantId = ${merchantId} AND walletId = ${walletId} FOR UPDATE`,
  );
  return rows.length > 0 ? mapRawLedgerRow(rows[0]!) : null;
}

export async function findReversalOfLedgerLocked(
  tx: Prisma.TransactionClient,
  originalLedgerId: number,
): Promise<LockedLedgerRow | null> {
  const rows = await tx.$queryRaw<RawLedgerRow[]>(
    Prisma.sql`SELECT id, merchantId, walletId, type, amount, balanceAfter, source, referenceId, idempotencyKey, requestHash, reversalOfId, metadata, createdAt FROM PointLedger WHERE reversalOfId = ${originalLedgerId} FOR SHARE`,
  );
  return rows.length > 0 ? mapRawLedgerRow(rows[0]!) : null;
}

export async function lockExpiredLotsForWallet(
  tx: Prisma.TransactionClient,
  walletId: number,
  effectiveNow: Date,
): Promise<LockedLot[]> {
  const nowStr = toMySqlUtcDateTime(effectiveNow);
  const rows = await tx.$queryRaw<RawLotRow[]>(
    Prisma.sql`SELECT id, walletId, earnLedgerId, originalAmount, remainingAmount, earnedAt, expiresAt FROM PointLot WHERE walletId = ${walletId} AND remainingAmount > 0 AND expiresAt IS NOT NULL AND expiresAt <= ${nowStr} ORDER BY earnedAt ASC, id ASC FOR UPDATE`,
  );
  return rows.map(mapRawLotRow);
}

export async function lockActiveLotsFifo(
  tx: Prisma.TransactionClient,
  walletId: number,
  effectiveNow: Date,
): Promise<LockedLot[]> {
  const nowStr = toMySqlUtcDateTime(effectiveNow);
  const rows = await tx.$queryRaw<RawLotRow[]>(
    Prisma.sql`SELECT id, walletId, earnLedgerId, originalAmount, remainingAmount, earnedAt, expiresAt FROM PointLot WHERE walletId = ${walletId} AND remainingAmount > 0 AND (expiresAt IS NULL OR expiresAt > ${nowStr}) ORDER BY earnedAt ASC, id ASC FOR UPDATE`,
  );
  return rows.map(mapRawLotRow);
}

export async function lockLotByEarnLedgerId(
  tx: Prisma.TransactionClient,
  walletId: number,
  earnLedgerId: number,
): Promise<LockedLot | null> {
  const rows = await tx.$queryRaw<RawLotRow[]>(
    Prisma.sql`SELECT id, walletId, earnLedgerId, originalAmount, remainingAmount, earnedAt, expiresAt FROM PointLot WHERE walletId = ${walletId} AND earnLedgerId = ${earnLedgerId} FOR UPDATE`,
  );
  return rows.length > 0 ? mapRawLotRow(rows[0]!) : null;
}

/**
 * Batch-locks multiple lots by ID for a single wallet in one `FOR UPDATE` query (avoids N+1).
 */
export async function lockLotsByIds(
  tx: Prisma.TransactionClient,
  walletId: number,
  lotIds: number[],
): Promise<Map<number, LockedLot>> {
  const map = new Map<number, LockedLot>();
  if (lotIds.length === 0) return map;
  const uniqueIds = Array.from(new Set(lotIds));
  const rows = await tx.$queryRaw<RawLotRow[]>(
    Prisma.sql`SELECT id, walletId, earnLedgerId, originalAmount, remainingAmount, earnedAt, expiresAt FROM PointLot WHERE walletId = ${walletId} AND id IN (${Prisma.join(uniqueIds)}) FOR UPDATE`,
  );
  for (const row of rows) {
    const mapped = mapRawLotRow(row);
    map.set(mapped.id, mapped);
  }
  return map;
}

export async function findActualExpiredAmountForLot(
  tx: Prisma.TransactionClient,
  merchantId: number,
  walletId: number,
  lotId: number,
): Promise<FixedDecimal> {
  const expireKey = `system:lot-${lotId}:expire`;
  const rows = await tx.$queryRaw<RawLedgerRow[]>(
    Prisma.sql`SELECT id, merchantId, walletId, type, amount, balanceAfter, source, referenceId, idempotencyKey, requestHash, reversalOfId, metadata, createdAt FROM PointLedger WHERE merchantId = ${merchantId} AND walletId = ${walletId} AND idempotencyKey = ${expireKey} AND type = 'EXPIRE' FOR SHARE`,
  );
  if (rows.length === 0) return FixedDecimal.ZERO;
  const row = mapRawLedgerRow(rows[0]!);
  return FixedDecimal.ZERO.sub(row.amount);
}
