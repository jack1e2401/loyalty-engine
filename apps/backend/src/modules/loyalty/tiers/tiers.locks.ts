import type { Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";

export interface LockedProgramRow {
  id: number;
  merchantId: number;
  activeVersionId: number | null;
  currentSeasonNumber: number | null;
  seasonStartedAt: Date | null;
  nextResetAt: Date | null;
}

export interface LockedMembershipRow {
  id: number;
  programId: number;
  customerId: number;
  tierId: number | null;
  qualificationValue: FixedDecimal;
  tierChangedAt: Date | null;
}

interface RawProgramRow {
  id: number | bigint;
  merchantId: number | bigint;
  activeVersionId: number | bigint | null;
  currentSeasonNumber: number | bigint | null;
  seasonStartedAt: Date | string | null;
  nextResetAt: Date | string | null;
}

interface RawMembershipRow {
  id: number | bigint;
  programId: number | bigint;
  customerId: number | bigint;
  tierId: number | bigint | null;
  qualificationValue: Prisma.Decimal | string;
  tierChangedAt: Date | string | null;
}

function toDateOrNull(val: Date | string | null): Date | null {
  if (val === null) return null;
  return val instanceof Date ? val : new Date(val);
}

function mapProgramRow(row: RawProgramRow): LockedProgramRow {
  return {
    id: Number(row.id),
    merchantId: Number(row.merchantId),
    activeVersionId: row.activeVersionId === null ? null : Number(row.activeVersionId),
    currentSeasonNumber: row.currentSeasonNumber === null ? null : Number(row.currentSeasonNumber),
    seasonStartedAt: toDateOrNull(row.seasonStartedAt),
    nextResetAt: toDateOrNull(row.nextResetAt),
  };
}

function mapMembershipRow(row: RawMembershipRow): LockedMembershipRow {
  return {
    id: Number(row.id),
    programId: Number(row.programId),
    customerId: Number(row.customerId),
    tierId: row.tierId === null ? null : Number(row.tierId),
    qualificationValue: FixedDecimal.parse(row.qualificationValue.toString()),
    tierChangedAt: toDateOrNull(row.tierChangedAt),
  };
}

export async function lockProgramForShareByMerchantId(
  tx: Prisma.TransactionClient,
  merchantId: number,
): Promise<LockedProgramRow | null> {
  const rows = await tx.$queryRaw<RawProgramRow[]>`
    SELECT id, merchantId, activeVersionId, currentSeasonNumber, seasonStartedAt, nextResetAt
    FROM LoyaltyProgram
    WHERE merchantId = ${merchantId}
    LIMIT 1
    FOR SHARE
  `;
  const row = rows[0];
  return row ? mapProgramRow(row) : null;
}

export async function lockProgramForUpdateByMerchantId(
  tx: Prisma.TransactionClient,
  merchantId: number,
): Promise<LockedProgramRow | null> {
  const rows = await tx.$queryRaw<RawProgramRow[]>`
    SELECT id, merchantId, activeVersionId, currentSeasonNumber, seasonStartedAt, nextResetAt
    FROM LoyaltyProgram
    WHERE merchantId = ${merchantId}
    LIMIT 1
    FOR UPDATE
  `;
  const row = rows[0];
  return row ? mapProgramRow(row) : null;
}

export async function lockProgramForUpdateById(
  tx: Prisma.TransactionClient,
  programId: number,
): Promise<LockedProgramRow | null> {
  const rows = await tx.$queryRaw<RawProgramRow[]>`
    SELECT id, merchantId, activeVersionId, currentSeasonNumber, seasonStartedAt, nextResetAt
    FROM LoyaltyProgram
    WHERE id = ${programId}
    LIMIT 1
    FOR UPDATE
  `;
  const row = rows[0];
  return row ? mapProgramRow(row) : null;
}

export async function lockMembershipForUpdateByCustomerId(
  tx: Prisma.TransactionClient,
  programId: number,
  customerId: number,
): Promise<LockedMembershipRow | null> {
  const rows = await tx.$queryRaw<RawMembershipRow[]>`
    SELECT id, programId, customerId, tierId, qualificationValue, tierChangedAt
    FROM LoyaltyMembership
    WHERE programId = ${programId} AND customerId = ${customerId}
    LIMIT 1
    FOR UPDATE
  `;
  const row = rows[0];
  return row ? mapMembershipRow(row) : null;
}
