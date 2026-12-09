import {
  Prisma,
  type Mission,
  type MissionProgressStatus,
  type MissionStatus,
  type MissionType,
} from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import {
  buildPaginationMeta,
  type PaginationMeta,
  type PaginationParams,
} from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import { dbDecimalToFixed } from "../points/points.decimal.js";
import type {
  CustomerMissionItemDto,
  MissionDto,
  MissionListFilter,
  MissionProgressFilter,
  MissionProgressItemDto,
  MissionsSummaryDto,
} from "./missions.types.js";

export interface LockedMissionRow {
  id: number;
  merchantId: number;
  status: MissionStatus;
  type: MissionType;
  customEventName: string | null;
  target: FixedDecimal;
  rewardPoints: FixedDecimal;
  budgetTotal: FixedDecimal;
  budgetUsed: FixedDecimal;
  startsAt: Date;
  endsAt: Date;
}

export interface LockedMissionProgressRow {
  id: number;
  merchantId: number;
  missionId: number;
  customerId: number;
  progressValue: FixedDecimal;
  status: MissionProgressStatus;
  activeGrantLedgerId: number | null;
  completedAt: Date | null;
}

interface RawMissionRow {
  id: number | bigint;
  merchantId: number | bigint;
  status: MissionStatus;
  type: MissionType;
  customEventName: string | null;
  target: Prisma.Decimal | string;
  rewardPoints: Prisma.Decimal | string;
  budgetTotal: Prisma.Decimal | string;
  budgetUsed: Prisma.Decimal | string;
  startsAt: Date | string;
  endsAt: Date | string;
}

interface RawMissionProgressRow {
  id: number | bigint;
  merchantId: number | bigint;
  missionId: number | bigint;
  customerId: number | bigint;
  progressValue: Prisma.Decimal | string;
  status: MissionProgressStatus;
  activeGrantLedgerId: number | bigint | null;
  completedAt: Date | string | null;
}

function toDate(val: Date | string): Date {
  return val instanceof Date ? val : new Date(val);
}

function toMySqlUtcDateTime(date: Date): string {
  return date.toISOString().slice(0, 23).replace("T", " ");
}

function mapLockedMission(row: RawMissionRow): LockedMissionRow {
  return {
    id: Number(row.id),
    merchantId: Number(row.merchantId),
    status: row.status,
    type: row.type,
    customEventName: row.customEventName,
    target: dbDecimalToFixed(row.target),
    rewardPoints: dbDecimalToFixed(row.rewardPoints),
    budgetTotal: dbDecimalToFixed(row.budgetTotal),
    budgetUsed: dbDecimalToFixed(row.budgetUsed),
    startsAt: toDate(row.startsAt),
    endsAt: toDate(row.endsAt),
  };
}

function mapLockedProgress(row: RawMissionProgressRow): LockedMissionProgressRow {
  return {
    id: Number(row.id),
    merchantId: Number(row.merchantId),
    missionId: Number(row.missionId),
    customerId: Number(row.customerId),
    progressValue: dbDecimalToFixed(row.progressValue),
    status: row.status,
    activeGrantLedgerId: row.activeGrantLedgerId === null ? null : Number(row.activeGrantLedgerId),
    completedAt: row.completedAt === null ? null : toDate(row.completedAt),
  };
}

export function toMissionDto(row: Mission): MissionDto {
  const budgetTotal = dbDecimalToFixed(row.budgetTotal);
  const budgetUsed = dbDecimalToFixed(row.budgetUsed);
  const budgetRemaining = FixedDecimal.max(budgetTotal.sub(budgetUsed), FixedDecimal.ZERO);
  return {
    id: row.id,
    merchantId: row.merchantId,
    status: row.status,
    name: row.name,
    description: row.description,
    type: row.type,
    customEventName: row.customEventName,
    target: dbDecimalToFixed(row.target).toString(),
    rewardPoints: dbDecimalToFixed(row.rewardPoints).toString(),
    budgetTotal: budgetTotal.toString(),
    budgetUsed: budgetUsed.toString(),
    budgetRemaining: budgetRemaining.toString(),
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    terms: row.terms,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const missionsRepository = {
  async findById(merchantId: number, missionId: number): Promise<Mission | null> {
    return prisma.mission.findFirst({
      where: { merchantId, id: missionId },
    });
  },

  async findByIdInTx(
    tx: Prisma.TransactionClient,
    merchantId: number,
    missionId: number,
  ): Promise<Mission | null> {
    return tx.mission.findFirst({
      where: { merchantId, id: missionId },
    });
  },

  async lockMerchantForUpdateInTx(
    tx: Prisma.TransactionClient,
    merchantId: number,
  ): Promise<void> {
    await tx.$queryRaw<Array<{ id: number | bigint }>>(Prisma.sql`
      SELECT id FROM Merchant WHERE id = ${merchantId} FOR UPDATE
    `);
  },

  async lockEligibleMissionsForEventInTx(
    tx: Prisma.TransactionClient,
    params: {
      merchantId: number;
      types: readonly MissionType[];
      customEventName?: string;
      now: Date;
    },
  ): Promise<LockedMissionRow[]> {
    const nowStr = toMySqlUtcDateTime(params.now);
    const typeList = Prisma.join(params.types.map((t) => Prisma.sql`${t}`));
    const customFilter = params.customEventName
      ? Prisma.sql`AND customEventName = ${params.customEventName}`
      : Prisma.empty;

    const rows = await tx.$queryRaw<RawMissionRow[]>(Prisma.sql`
      SELECT id, merchantId, status, type, customEventName, target, rewardPoints, budgetTotal, budgetUsed, startsAt, endsAt
      FROM Mission
      WHERE merchantId = ${params.merchantId}
        AND status = 'ACTIVE'
        AND startsAt <= ${nowStr}
        AND endsAt > ${nowStr}
        AND type IN (${typeList})
        ${customFilter}
      ORDER BY id ASC
      FOR UPDATE
    `);
    return rows.map(mapLockedMission);
  },

  async lockMissionsByIdsInTx(
    tx: Prisma.TransactionClient,
    merchantId: number,
    missionIds: readonly number[],
  ): Promise<LockedMissionRow[]> {
    if (missionIds.length === 0) return [];
    const idList = Prisma.join(missionIds.map((id) => Prisma.sql`${id}`));
    const rows = await tx.$queryRaw<RawMissionRow[]>(Prisma.sql`
      SELECT id, merchantId, status, type, customEventName, target, rewardPoints, budgetTotal, budgetUsed, startsAt, endsAt
      FROM Mission
      WHERE merchantId = ${merchantId}
        AND id IN (${idList})
      ORDER BY id ASC
      FOR UPDATE
    `);
    return rows.map(mapLockedMission);
  },

  async lockProgressByMissionIdsInTx(
    tx: Prisma.TransactionClient,
    merchantId: number,
    customerId: number,
    missionIds: readonly number[],
  ): Promise<Map<number, LockedMissionProgressRow>> {
    const result = new Map<number, LockedMissionProgressRow>();
    if (missionIds.length === 0) return result;
    const idList = Prisma.join(missionIds.map((id) => Prisma.sql`${id}`));
    const rows = await tx.$queryRaw<RawMissionProgressRow[]>(Prisma.sql`
      SELECT id, merchantId, missionId, customerId, progressValue, status, activeGrantLedgerId, completedAt
      FROM MissionProgress
      WHERE merchantId = ${merchantId}
        AND customerId = ${customerId}
        AND missionId IN (${idList})
      ORDER BY missionId ASC
      FOR UPDATE
    `);
    for (const row of rows) {
      const mapped = mapLockedProgress(row);
      result.set(mapped.missionId, mapped);
    }
    return result;
  },

  async findMany(
    merchantId: number,
    filter: MissionListFilter,
    pagination: PaginationParams,
  ): Promise<{ missions: MissionDto[]; pagination: PaginationMeta }> {
    const where: Prisma.MissionWhereInput = {
      merchantId,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.type ? { type: filter.type } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.mission.count({ where }),
      prisma.mission.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: pagination.skip,
        take: pagination.limit,
      }),
    ]);
    return {
      missions: rows.map(toMissionDto),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  },

  async listMissionProgress(
    merchantId: number,
    missionId: number,
    filter: MissionProgressFilter,
    pagination: PaginationParams,
  ): Promise<{ entries: MissionProgressItemDto[]; pagination: PaginationMeta }> {
    const where: Prisma.MissionProgressWhereInput = {
      merchantId,
      missionId,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.customerId !== undefined ? { customerId: filter.customerId } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.missionProgress.count({ where }),
      prisma.missionProgress.findMany({
        where,
        include: {
          customer: {
            select: {
              externalCustomerId: true,
              displayName: true,
            },
          },
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        skip: pagination.skip,
        take: pagination.limit,
      }),
    ]);

    return {
      entries: rows.map((row) => ({
        id: row.id,
        missionId: row.missionId,
        customerId: row.customerId,
        externalCustomerId: row.customer.externalCustomerId,
        displayName: row.customer.displayName,
        progressValue: dbDecimalToFixed(row.progressValue).toString(),
        status: row.status,
        activeGrantLedgerId: row.activeGrantLedgerId,
        completedAt: row.completedAt ? row.completedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  },

  async listCustomerMissions(
    merchantId: number,
    customerId: number,
    pagination: PaginationParams,
  ): Promise<{ missions: CustomerMissionItemDto[]; pagination: PaginationMeta }> {
    const where: Prisma.MissionWhereInput = {
      merchantId,
      OR: [
        { status: "ACTIVE" },
        { progresses: { some: { merchantId, customerId } } },
      ],
    };

    const [total, rows] = await Promise.all([
      prisma.mission.count({ where }),
      prisma.mission.findMany({
        where,
        include: {
          progresses: {
            where: { merchantId, customerId },
            take: 1,
          },
        },
        orderBy: [{ status: "asc" }, { endsAt: "asc" }, { id: "asc" }],
        skip: pagination.skip,
        take: pagination.limit,
      }),
    ]);

    return {
      missions: rows.map((row) => {
        const progress = row.progresses[0] ?? null;
        const progressStatus: MissionProgressStatus = progress?.status ?? "IN_PROGRESS";
        const rewardPoints = dbDecimalToFixed(row.rewardPoints).toString();
        return {
          missionId: row.id,
          name: row.name,
          description: row.description,
          type: row.type,
          customEventName: row.customEventName,
          missionStatus: row.status,
          startsAt: row.startsAt.toISOString(),
          endsAt: row.endsAt.toISOString(),
          target: dbDecimalToFixed(row.target).toString(),
          rewardPoints,
          progressValue: progress ? dbDecimalToFixed(progress.progressValue).toString() : "0",
          progressStatus,
          waitingBudget: progressStatus === "WAITING_BUDGET",
          earnedPoints: progress?.activeGrantLedgerId !== null && progress?.activeGrantLedgerId !== undefined
            ? rewardPoints
            : "0",
          activeGrantLedgerId: progress?.activeGrantLedgerId ?? null,
          completedAt: progress?.completedAt ? progress.completedAt.toISOString() : null,
          terms: row.terms,
        };
      }),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  },

  async getSummary(merchantId: number): Promise<MissionsSummaryDto> {
    const rows = await prisma.mission.findMany({
      where: { merchantId },
      select: {
        status: true,
        budgetTotal: true,
        budgetUsed: true,
      },
    });

    let draft = 0;
    let active = 0;
    let paused = 0;
    let totalAllocated = FixedDecimal.ZERO;
    let totalUsed = FixedDecimal.ZERO;

    for (const row of rows) {
      if (row.status === "DRAFT") draft += 1;
      else if (row.status === "ACTIVE") active += 1;
      else if (row.status === "PAUSED") paused += 1;

      totalAllocated = totalAllocated.add(dbDecimalToFixed(row.budgetTotal));
      totalUsed = totalUsed.add(dbDecimalToFixed(row.budgetUsed));
    }

    const totalRemaining = FixedDecimal.max(totalAllocated.sub(totalUsed), FixedDecimal.ZERO);

    return {
      counts: {
        draft,
        active,
        paused,
        total: rows.length,
      },
      budget: {
        totalAllocated: totalAllocated.toString(),
        totalUsed: totalUsed.toString(),
        totalRemaining: totalRemaining.toString(),
      },
    };
  },
};
