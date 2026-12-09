import { HttpError } from "../../../lib/http-error.js";
import type { PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import { withTransactionRetry } from "../../../lib/prisma-transaction.js";
import { missionsRepository, toMissionDto } from "./missions.repository.js";
import {
  MAX_ACTIVE_MISSIONS_PER_MERCHANT,
  type CreateMissionInput,
  type CustomerMissionsListDto,
  type MissionDto,
  type MissionListDto,
  type MissionListFilter,
  type MissionProgressFilter,
  type MissionProgressListDto,
  type MissionsSummaryDto,
  type UpdateMissionInput,
} from "./missions.types.js";
import { parseMissionTarget, validateMissionInvariants } from "./missions.validation.js";

export const missionsService = {
  async listMissions(
    merchantId: number,
    filter: MissionListFilter,
    pagination: PaginationParams,
  ): Promise<MissionListDto> {
    return missionsRepository.findMany(merchantId, filter, pagination);
  },

  async createMission(merchantId: number, input: CreateMissionInput): Promise<MissionDto> {
    const created = await prisma.mission.create({
      data: {
        merchantId,
        status: "DRAFT",
        name: input.name,
        description: input.description,
        type: input.type,
        customEventName: input.customEventName,
        target: input.target.toString(),
        rewardPoints: input.rewardPoints.toString(),
        budgetTotal: input.budgetTotal.toString(),
        budgetUsed: "0",
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        terms: input.terms,
      },
    });
    return toMissionDto(created);
  },

  async getMission(merchantId: number, missionId: number): Promise<MissionDto> {
    const mission = await missionsRepository.findById(merchantId, missionId);
    if (!mission) {
      throw new HttpError(404, "MISSION_NOT_FOUND");
    }
    return toMissionDto(mission);
  },

  async updateMission(
    merchantId: number,
    missionId: number,
    input: UpdateMissionInput,
  ): Promise<MissionDto> {
    return withTransactionRetry(() =>
      prisma.$transaction(async (tx) => {
        const [existing] = await missionsRepository.lockMissionsByIdsInTx(tx, merchantId, [missionId]);
        if (!existing) {
          throw new HttpError(404, "MISSION_NOT_FOUND");
        }

        if (existing.status === "ACTIVE" || existing.status === "PAUSED") {
          if (
            input.type !== undefined ||
            input.customEventName !== undefined ||
            input.target !== undefined ||
            input.rewardPoints !== undefined ||
            input.startsAt !== undefined ||
            input.endsAt !== undefined
          ) {
            throw new HttpError(409, "MISSION_FROZEN_AFTER_ACTIVATION");
          }

          if (input.budgetTotal !== undefined) {
            if (
              input.budgetTotal.lt(existing.budgetTotal) ||
              input.budgetTotal.lt(existing.budgetUsed) ||
              input.budgetTotal.lt(existing.rewardPoints)
            ) {
              throw new HttpError(409, "INVALID_BUDGET_UPDATE");
            }
          }

          const updated = await tx.mission.update({
            where: { id: existing.id },
            data: {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.description !== undefined ? { description: input.description } : {}),
              ...(input.terms !== undefined ? { terms: input.terms } : {}),
              ...(input.budgetTotal !== undefined ? { budgetTotal: input.budgetTotal.toString() } : {}),
            },
          });
          return toMissionDto(updated);
        }

        // DRAFT: full edit with re-validation across merged fields
        const mergedType = input.type ?? existing.type;
        const mergedCustomEventName =
          input.customEventName !== undefined
            ? input.customEventName
            : mergedType === "CUSTOM_EVENT_COUNT"
              ? existing.customEventName
              : null;
        const rawMergedTarget =
          input.target !== undefined
            ? input.target.toString()
            : existing.target.toString();
        const mergedTarget = parseMissionTarget(mergedType, rawMergedTarget);
        const mergedRewardPoints = input.rewardPoints ?? existing.rewardPoints;
        const mergedBudgetTotal = input.budgetTotal ?? existing.budgetTotal;
        const mergedStartsAt = input.startsAt ?? existing.startsAt;
        const mergedEndsAt = input.endsAt ?? existing.endsAt;

        validateMissionInvariants({
          type: mergedType,
          customEventName: mergedCustomEventName,
          target: mergedTarget,
          rewardPoints: mergedRewardPoints,
          budgetTotal: mergedBudgetTotal,
          startsAt: mergedStartsAt,
          endsAt: mergedEndsAt,
        });

        const updated = await tx.mission.update({
          where: { id: existing.id },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.terms !== undefined ? { terms: input.terms } : {}),
            type: mergedType,
            customEventName: mergedCustomEventName,
            target: mergedTarget.toString(),
            rewardPoints: mergedRewardPoints.toString(),
            budgetTotal: mergedBudgetTotal.toString(),
            startsAt: mergedStartsAt,
            endsAt: mergedEndsAt,
          },
        });
        return toMissionDto(updated);
      }),
    );
  },

  async activateMission(merchantId: number, missionId: number): Promise<MissionDto> {
    return withTransactionRetry(() =>
      prisma.$transaction(async (tx) => {
        // Lock Merchant FOR UPDATE first to serialize concurrent activations, then lock target Mission FOR UPDATE.
        await missionsRepository.lockMerchantForUpdateInTx(tx, merchantId);
        const [existing] = await missionsRepository.lockMissionsByIdsInTx(tx, merchantId, [missionId]);
        if (!existing) {
          throw new HttpError(404, "MISSION_NOT_FOUND");
        }

        if (existing.status === "ACTIVE") {
          const row = await missionsRepository.findByIdInTx(tx, merchantId, missionId);
          return toMissionDto(row!);
        }

        const activeCount = await tx.mission.count({
          where: { merchantId, status: "ACTIVE" },
        });
        if (activeCount >= MAX_ACTIVE_MISSIONS_PER_MERCHANT) {
          throw new HttpError(409, "ACTIVE_MISSION_LIMIT_EXCEEDED");
        }

        const updated = await tx.mission.update({
          where: { id: existing.id },
          data: { status: "ACTIVE" },
        });
        return toMissionDto(updated);
      }),
    );
  },

  async pauseMission(merchantId: number, missionId: number): Promise<MissionDto> {
    return withTransactionRetry(() =>
      prisma.$transaction(async (tx) => {
        const [existing] = await missionsRepository.lockMissionsByIdsInTx(tx, merchantId, [missionId]);
        if (!existing) {
          throw new HttpError(404, "MISSION_NOT_FOUND");
        }

        if (existing.status === "DRAFT") {
          throw new HttpError(409, "INVALID_MISSION_STATUS");
        }

        if (existing.status === "PAUSED") {
          const row = await missionsRepository.findByIdInTx(tx, merchantId, missionId);
          return toMissionDto(row!);
        }

        const updated = await tx.mission.update({
          where: { id: existing.id },
          data: { status: "PAUSED" },
        });
        return toMissionDto(updated);
      }),
    );
  },

  async listMissionProgress(
    merchantId: number,
    missionId: number,
    filter: MissionProgressFilter,
    pagination: PaginationParams,
  ): Promise<MissionProgressListDto> {
    const mission = await missionsRepository.findById(merchantId, missionId);
    if (!mission) {
      throw new HttpError(404, "MISSION_NOT_FOUND");
    }
    const result = await missionsRepository.listMissionProgress(
      merchantId,
      missionId,
      filter,
      pagination,
    );
    return {
      missionId,
      entries: result.entries,
      pagination: result.pagination,
    };
  },

  async getSummary(merchantId: number): Promise<MissionsSummaryDto> {
    return missionsRepository.getSummary(merchantId);
  },

  async listCustomerMissions(
    merchantId: number,
    customerId: number,
    pagination: PaginationParams,
  ): Promise<CustomerMissionsListDto> {
    const customer = await prisma.customer.findFirst({
      where: { merchantId, id: customerId },
      select: { id: true },
    });
    if (!customer) {
      throw new HttpError(404, "CUSTOMER_NOT_FOUND");
    }
    const result = await missionsRepository.listCustomerMissions(
      merchantId,
      customerId,
      pagination,
    );
    return {
      customerId,
      missions: result.missions,
      pagination: result.pagination,
    };
  },
};
