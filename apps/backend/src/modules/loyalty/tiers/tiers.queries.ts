import type { TierChangeReason } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { buildPaginationMeta, type PaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import { buildQualificationProgress } from "./tiers.math.js";
import type {
  MerchantCustomerMembershipDto,
  MerchantTierHistoryItemDto,
  TierHistoryEntryDto,
  TierHistoryQueryFilter,
} from "./tiers.types.js";

const VALID_TIER_CHANGE_REASONS = new Set<string>([
  "ORDER_PAID",
  "ORDER_REFUNDED",
  "POLICY_APPLIED",
  "SEASON_RESET",
]);

const ISO_TZ_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

function parseStrictIsoTimestamp(raw: unknown): Date {
  if (typeof raw !== "string") {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const trimmed = raw.trim();
  const match = ISO_TZ_TIMESTAMP_REGEX.exec(trimmed);
  if (!match) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tzHour = match[8] !== undefined ? Number(match[8]) : 0;
  const tzMinute = match[9] !== undefined ? Number(match[9]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 23 ||
    tzMinute > 59
  ) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return date;
}

function parsePositiveIntParam(raw: unknown): number {
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 2_147_483_647) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return parsed;
}

export function readTierHistoryQueryFilter(query: Record<string, unknown>): TierHistoryQueryFilter {
  const filter: TierHistoryQueryFilter = {};

  if (query.reason !== undefined) {
    if (typeof query.reason !== "string" || !VALID_TIER_CHANGE_REASONS.has(query.reason)) {
      throw new HttpError(400, "INVALID_INPUT");
    }
    filter.reason = query.reason as TierChangeReason;
  }

  if (query.seasonNumber !== undefined) {
    filter.seasonNumber = parsePositiveIntParam(query.seasonNumber);
  }

  if (query.customerId !== undefined) {
    filter.customerId = parsePositiveIntParam(query.customerId);
  }

  if (query.from !== undefined) {
    filter.from = parseStrictIsoTimestamp(query.from);
  }

  if (query.to !== undefined) {
    filter.to = parseStrictIsoTimestamp(query.to);
  }

  if (filter.from && filter.to && filter.from > filter.to) {
    throw new HttpError(400, "INVALID_INPUT");
  }

  return filter;
}

export async function getMembershipTierHistory(
  merchantId: number,
  membershipId: number,
  pagination: PaginationParams,
): Promise<{ history: TierHistoryEntryDto[]; pagination: PaginationMeta }> {
  const membership = await prisma.loyaltyMembership.findFirst({
    where: {
      id: membershipId,
      program: { merchantId },
      customer: { merchantId },
    },
    select: { id: true },
  });

  if (!membership) {
    throw new HttpError(404, "MEMBERSHIP_NOT_FOUND");
  }

  const where = { membershipId: membership.id };
  const [total, rows] = await Promise.all([
    prisma.loyaltyTierHistory.count({ where }),
    prisma.loyaltyTierHistory.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: pagination.skip,
      take: pagination.limit,
      include: {
        previousTier: { select: { code: true } },
        newTier: { select: { code: true } },
        event: { select: { eventId: true } },
      },
    }),
  ]);

  const history: TierHistoryEntryDto[] = rows.map((row) => ({
    id: row.id,
    membershipId: row.membershipId,
    previousTierId: row.previousTierId,
    previousTierCode: row.previousTier?.code ?? null,
    newTierId: row.newTierId,
    newTierCode: row.newTier?.code ?? null,
    qualificationBefore: FixedDecimal.parse(row.qualificationBefore.toString()).toString(),
    qualificationAfter: FixedDecimal.parse(row.qualificationAfter.toString()).toString(),
    seasonNumber: row.seasonNumber,
    previousSeasonNumber: row.previousSeasonNumber,
    reason: row.reason,
    eventId: row.event?.eventId ?? null,
    createdAt: row.createdAt.toISOString(),
  }));

  return {
    history,
    pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
  };
}

export async function getCustomerMembership(
  merchantId: number,
  customerId: number,
): Promise<{ membership: MerchantCustomerMembershipDto }> {
  const program = await prisma.loyaltyProgram.findUnique({
    where: { merchantId },
    select: {
      id: true,
      currentSeasonNumber: true,
      nextResetAt: true,
      activeVersion: {
        select: {
          qualificationMode: true,
          tiers: {
            orderBy: { sortOrder: "asc" },
            select: { code: true, threshold: true },
          },
        },
      },
    },
  });

  if (!program || !program.activeVersion) {
    throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
  }

  const customer = await prisma.customer.findFirst({
    where: { id: customerId, merchantId },
    select: {
      id: true,
      externalCustomerId: true,
      email: true,
      phone: true,
      displayName: true,
    },
  });

  if (!customer) {
    throw new HttpError(404, "CUSTOMER_NOT_FOUND");
  }

  const row = await prisma.loyaltyMembership.findFirst({
    where: {
      programId: program.id,
      customerId: customer.id,
    },
    include: {
      tier: {
        select: {
          id: true,
          code: true,
          name: true,
          threshold: true,
          multiplier: true,
          color: true,
          icon: true,
        },
      },
    },
  });

  if (!row) {
    throw new HttpError(404, "MEMBERSHIP_NOT_FOUND");
  }

  return {
    membership: {
      id: row.id,
      programId: row.programId,
      customerId: row.customerId,
      joinedAt: row.joinedAt.toISOString(),
      tierChangedAt: row.tierChangedAt ? row.tierChangedAt.toISOString() : null,
      customer,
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
      qualification: buildQualificationProgress({
        mode: program.activeVersion.qualificationMode,
        qualificationValue: FixedDecimal.parse(row.qualificationValue.toString()),
        tiers: program.activeVersion.tiers,
        seasonNumber: program.currentSeasonNumber,
        nextResetAt: program.nextResetAt,
      }),
    },
  };
}

export async function listMerchantTierHistory(
  merchantId: number,
  filter: TierHistoryQueryFilter,
  pagination: PaginationParams,
): Promise<{ history: MerchantTierHistoryItemDto[]; pagination: PaginationMeta }> {
  const program = await prisma.loyaltyProgram.findUnique({
    where: { merchantId },
    select: { id: true, activeVersionId: true },
  });

  if (!program || program.activeVersionId === null) {
    throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
  }

  const where = {
    membership: {
      programId: program.id,
      customer: { merchantId },
      ...(filter.customerId !== undefined ? { customerId: filter.customerId } : {}),
    },
    ...(filter.reason !== undefined ? { reason: filter.reason } : {}),
    ...(filter.seasonNumber !== undefined ? { seasonNumber: filter.seasonNumber } : {}),
    ...(filter.from !== undefined || filter.to !== undefined
      ? {
          createdAt: {
            ...(filter.from !== undefined ? { gte: filter.from } : {}),
            ...(filter.to !== undefined ? { lte: filter.to } : {}),
          },
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.loyaltyTierHistory.count({ where }),
    prisma.loyaltyTierHistory.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: pagination.skip,
      take: pagination.limit,
      include: {
        previousTier: { select: { code: true } },
        newTier: { select: { code: true } },
        event: { select: { eventId: true } },
        membership: {
          select: {
            customerId: true,
            customer: { select: { externalCustomerId: true } },
          },
        },
      },
    }),
  ]);

  const history: MerchantTierHistoryItemDto[] = rows.map((row) => ({
    id: row.id,
    membershipId: row.membershipId,
    customerId: row.membership.customerId,
    externalCustomerId: row.membership.customer.externalCustomerId,
    previousTierId: row.previousTierId,
    previousTierCode: row.previousTier?.code ?? null,
    newTierId: row.newTierId,
    newTierCode: row.newTier?.code ?? null,
    qualificationBefore: FixedDecimal.parse(row.qualificationBefore.toString()).toString(),
    qualificationAfter: FixedDecimal.parse(row.qualificationAfter.toString()).toString(),
    seasonNumber: row.seasonNumber,
    previousSeasonNumber: row.previousSeasonNumber,
    reason: row.reason,
    eventId: row.event?.eventId ?? null,
    createdAt: row.createdAt.toISOString(),
  }));

  return {
    history,
    pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
  };
}
