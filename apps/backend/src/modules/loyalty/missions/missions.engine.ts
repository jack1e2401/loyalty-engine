import type { MissionProgressStatus, MissionType, Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { earnPointsInTx } from "../points/points.mutations.js";
import { reversePointsInTx } from "../points/points.reversal.js";
import { missionsRepository } from "./missions.repository.js";
import {
  MISSION_ENGINE_SOURCE,
  type MissionEventEffect,
  type MissionRefundEffect,
} from "./missions.types.js";

function mapPointConflictError(error: unknown): never {
  if (error instanceof HttpError) {
    if (error.statusCode === 409) {
      throw new HttpError(409, "POINT_OPERATION_CONFLICT", false);
    }
    throw error;
  }
  throw error;
}

export async function evaluateMissionsForEventInTx(
  tx: Prisma.TransactionClient,
  params: {
    merchantId: number;
    customerId: number;
    apiKeyId: number;
    eventId: string;
    eventType: "ORDER_PAID" | "CHECKIN" | "CUSTOM_EVENT";
    orderAmount?: FixedDecimal;
    orderCurrency?: string;
    customEventName?: string;
    expiresAt: Date | null;
    effectiveNow: Date;
  },
): Promise<MissionEventEffect[]> {
  let eligibleTypes: MissionType[];
  if (params.eventType === "ORDER_PAID") {
    eligibleTypes =
      params.orderCurrency === "VND"
        ? ["ORDER_COUNT", "SPEND_TOTAL"]
        : ["ORDER_COUNT"];
  } else if (params.eventType === "CHECKIN") {
    eligibleTypes = ["CHECKIN"];
  } else {
    eligibleTypes = ["CUSTOM_EVENT_COUNT"];
  }

  // Strict lock ordering: Mission (ORDER BY id ASC FOR UPDATE) -> MissionProgress (ORDER BY missionId ASC FOR UPDATE)
  const lockedMissions = await missionsRepository.lockEligibleMissionsForEventInTx(tx, {
    merchantId: params.merchantId,
    types: eligibleTypes,
    customEventName: params.customEventName,
    now: params.effectiveNow,
  });

  if (lockedMissions.length === 0) {
    return [];
  }

  const missionIds = lockedMissions.map((m) => m.id);
  const progressMap = await missionsRepository.lockProgressByMissionIdsInTx(
    tx,
    params.merchantId,
    params.customerId,
    missionIds,
  );

  const effects: MissionEventEffect[] = [];

  for (const mission of lockedMissions) {
    const contribution =
      mission.type === "SPEND_TOTAL" ? params.orderAmount! : FixedDecimal.ONE;

    const existing = progressMap.get(mission.id) ?? null;
    const progressBefore = existing ? existing.progressValue : FixedDecimal.ZERO;
    const progressAfter = progressBefore.add(contribution);

    let activeGrantLedgerId = existing ? existing.activeGrantLedgerId : null;
    let completedAt = existing ? existing.completedAt : null;
    let nextStatus: MissionProgressStatus = existing ? existing.status : "IN_PROGRESS";
    let grantedPoints = FixedDecimal.ZERO;
    let grantLedgerId: number | null = null;

    if (progressAfter.gte(mission.target) && activeGrantLedgerId === null) {
      const nextBudgetUsed = mission.budgetUsed.add(mission.rewardPoints);
      if (nextBudgetUsed.lte(mission.budgetTotal)) {
        await tx.mission.update({
          where: { id: mission.id },
          data: { budgetUsed: nextBudgetUsed.toString() },
        });
        mission.budgetUsed = nextBudgetUsed;

        let earnResult;
        try {
          earnResult = await earnPointsInTx(
            tx,
            {
              merchantId: params.merchantId,
              customerId: params.customerId,
              amount: mission.rewardPoints,
              expiresAt: params.expiresAt,
              source: MISSION_ENGINE_SOURCE,
              referenceId: `mission:${mission.id}`,
              idempotencyKey: `mission:v1:grant:${params.eventId}:${mission.id}:${params.customerId}`,
              actor: { type: "API_KEY", id: params.apiKeyId },
              callerMetadata: {
                missionId: mission.id,
                eventId: params.eventId,
                eventType: params.eventType,
              },
            },
            { now: () => params.effectiveNow },
          );
        } catch (error) {
          mapPointConflictError(error);
        }

        activeGrantLedgerId = earnResult.ledgerId;
        grantLedgerId = earnResult.ledgerId;
        grantedPoints = mission.rewardPoints;
        nextStatus = "COMPLETED";
        completedAt = params.effectiveNow;
      } else {
        nextStatus = "WAITING_BUDGET";
      }
    }

    if (existing) {
      await tx.missionProgress.update({
        where: { id: existing.id },
        data: {
          progressValue: progressAfter.toString(),
          status: nextStatus,
          activeGrantLedgerId,
          completedAt,
        },
      });
    } else {
      await tx.missionProgress.create({
        data: {
          merchantId: params.merchantId,
          missionId: mission.id,
          customerId: params.customerId,
          progressValue: progressAfter.toString(),
          status: nextStatus,
          activeGrantLedgerId,
          completedAt,
        },
      });
    }

    effects.push({
      missionId: mission.id,
      missionType: mission.type,
      contribution: contribution.toString(),
      progressBefore: progressBefore.toString(),
      progressAfter: progressAfter.toString(),
      statusAfter: nextStatus,
      grantedPoints: grantedPoints.toString(),
      grantLedgerId: grantLedgerId === null ? null : String(grantLedgerId),
      waitingBudget: nextStatus === "WAITING_BUDGET",
    });
  }

  return effects;
}

export async function reverseMissionsForOrderRefundInTx(
  tx: Prisma.TransactionClient,
  params: {
    merchantId: number;
    customerId: number;
    apiKeyId: number;
    refundEventId: string;
    paidMissionEffects: readonly MissionEventEffect[];
    effectiveNow: Date;
  },
): Promise<MissionRefundEffect[]> {
  if (params.paidMissionEffects.length === 0) {
    return [];
  }

  const sortedEffects = [...params.paidMissionEffects].sort((a, b) => a.missionId - b.missionId);
  const missionIds = Array.from(new Set(sortedEffects.map((e) => e.missionId)));

  // Strict lock ordering: Mission (ORDER BY id ASC FOR UPDATE) -> MissionProgress (ORDER BY missionId ASC FOR UPDATE)
  const lockedMissions = await missionsRepository.lockMissionsByIdsInTx(
    tx,
    params.merchantId,
    missionIds,
  );
  const missionMap = new Map(lockedMissions.map((m) => [m.id, m]));

  const progressMap = await missionsRepository.lockProgressByMissionIdsInTx(
    tx,
    params.merchantId,
    params.customerId,
    missionIds,
  );

  const refundEffects: MissionRefundEffect[] = [];

  for (const effect of sortedEffects) {
    const mission = missionMap.get(effect.missionId);
    const progress = progressMap.get(effect.missionId);
    if (!mission || !progress) {
      throw new HttpError(409, "MISSION_PROGRESS_UNDERFLOW", false);
    }

    const contribution = FixedDecimal.parse(effect.contribution);
    const progressBefore = progress.progressValue;
    const progressAfter = progressBefore.sub(contribution);
    if (progressAfter.isNegative()) {
      throw new HttpError(409, "MISSION_PROGRESS_UNDERFLOW", false);
    }

    let nextStatus = progress.status;
    let nextGrantLedgerId = progress.activeGrantLedgerId;
    let nextCompletedAt = progress.completedAt;
    let reversedPoints = FixedDecimal.ZERO;
    let reversalLedgerId: number | null = null;
    let originalGrantLedgerId: number | null = null;

    if (progressAfter.lt(mission.target)) {
      if (progress.activeGrantLedgerId !== null) {
        originalGrantLedgerId = progress.activeGrantLedgerId;
        let reverseResult;
        try {
          reverseResult = await reversePointsInTx(
            tx,
            {
              merchantId: params.merchantId,
              customerId: params.customerId,
              originalLedgerId: progress.activeGrantLedgerId,
              source: MISSION_ENGINE_SOURCE,
              referenceId: `mission:${mission.id}`,
              idempotencyKey: `mission:v1:reverse:${params.refundEventId}:${mission.id}:${params.customerId}`,
              reason: "ORDER_REFUNDED",
              actor: { type: "API_KEY", id: params.apiKeyId },
            },
            { now: () => params.effectiveNow },
          );
        } catch (error) {
          mapPointConflictError(error);
        }

        reversalLedgerId = reverseResult.ledgerId;
        reversedPoints = FixedDecimal.ZERO.sub(FixedDecimal.parse(reverseResult.amount));

        const nextBudgetUsed = FixedDecimal.max(
          mission.budgetUsed.sub(mission.rewardPoints),
          FixedDecimal.ZERO,
        );
        await tx.mission.update({
          where: { id: mission.id },
          data: { budgetUsed: nextBudgetUsed.toString() },
        });
        mission.budgetUsed = nextBudgetUsed;

        nextGrantLedgerId = null;
        nextCompletedAt = null;
      }
      nextStatus = "IN_PROGRESS";
    }

    await tx.missionProgress.update({
      where: { id: progress.id },
      data: {
        progressValue: progressAfter.toString(),
        status: nextStatus,
        activeGrantLedgerId: nextGrantLedgerId,
        completedAt: nextCompletedAt,
      },
    });
    progress.progressValue = progressAfter;
    progress.status = nextStatus;
    progress.activeGrantLedgerId = nextGrantLedgerId;
    progress.completedAt = nextCompletedAt;

    refundEffects.push({
      missionId: mission.id,
      missionType: mission.type,
      reversedContribution: contribution.toString(),
      progressBefore: progressBefore.toString(),
      progressAfter: progressAfter.toString(),
      statusAfter: nextStatus,
      reversedPoints: reversedPoints.toString(),
      reversalLedgerId: reversalLedgerId === null ? null : String(reversalLedgerId),
      originalGrantLedgerId: originalGrantLedgerId === null ? null : String(originalGrantLedgerId),
    });
  }

  return refundEffects;
}
