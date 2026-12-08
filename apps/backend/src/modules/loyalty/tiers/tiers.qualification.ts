import type { Prisma, TierChangeReason } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { assertWithinDecimal38_12 } from "../points/points.decimal.js";
import type { QualificationMode } from "../program/program.types.js";
import type { LockedMembershipRow } from "./tiers.locks.js";
import { resolveTierForQualification } from "./tiers.math.js";
import type { QualificationEffectDto } from "./tiers.types.js";

export interface PendingTierHistoryInsert {
  membershipId: number;
  previousTierId: number | null;
  newTierId: number | null;
  qualificationBefore: string;
  qualificationAfter: string;
  seasonNumber: number | null;
  previousSeasonNumber: number | null;
  reason: TierChangeReason;
  createdAt: Date;
}

export async function insertTierHistoryInTx(
  tx: Prisma.TransactionClient,
  input: PendingTierHistoryInsert,
  internalEventId: number | null,
): Promise<void> {
  await tx.loyaltyTierHistory.create({
    data: {
      membershipId: input.membershipId,
      previousTierId: input.previousTierId,
      newTierId: input.newTierId,
      qualificationBefore: input.qualificationBefore,
      qualificationAfter: input.qualificationAfter,
      seasonNumber: input.seasonNumber,
      previousSeasonNumber: input.previousSeasonNumber,
      reason: input.reason,
      eventId: internalEventId,
      createdAt: input.createdAt,
    },
  });
}

export async function applyOrderPaidQualificationInTx(
  tx: Prisma.TransactionClient,
  params: {
    membership: LockedMembershipRow;
    mode: QualificationMode;
    policyVersion: number;
    tiers: ReadonlyArray<{ id: number; code: string; threshold: string }>;
    currentSeasonNumber: number | null;
    delta: FixedDecimal;
    effectiveNow: Date;
  },
): Promise<{
  effect: QualificationEffectDto;
  historyInsert: PendingTierHistoryInsert | null;
}> {
  if (params.mode === "NONE") {
    return {
      effect: {
        mode: "NONE",
        delta: "0",
        valueAfter: "0",
        seasonNumber: null,
        tierBefore: null,
        tierAfter: null,
        policyVersion: params.policyVersion,
      },
      historyInsert: null,
    };
  }

  const tierById = new Map(params.tiers.map((t) => [t.id, t]));
  const currentTier = params.membership.tierId !== null ? (tierById.get(params.membership.tierId) ?? null) : null;
  const tierBefore = currentTier?.code ?? null;

  const qualBefore = params.membership.qualificationValue;
  const qualAfter = qualBefore.add(params.delta);
  assertWithinDecimal38_12(qualAfter);

  const newTier = resolveTierForQualification(params.tiers, qualAfter);
  const tierAfter = newTier?.code ?? null;
  const tierChanged = tierBefore !== tierAfter;

  if (!params.delta.isZero() || tierChanged || params.membership.tierId !== (newTier?.id ?? null)) {
    await tx.loyaltyMembership.update({
      where: { id: params.membership.id },
      data: {
        qualificationValue: qualAfter.toString(),
        tierId: newTier?.id ?? null,
        ...(tierChanged ? { tierChangedAt: params.effectiveNow } : {}),
      },
    });
  }

  return {
    effect: {
      mode: params.mode,
      delta: params.delta.toString(),
      valueAfter: qualAfter.toString(),
      seasonNumber: params.currentSeasonNumber,
      tierBefore,
      tierAfter,
      policyVersion: params.policyVersion,
    },
    historyInsert: tierChanged
      ? {
          membershipId: params.membership.id,
          previousTierId: params.membership.tierId,
          newTierId: newTier?.id ?? null,
          qualificationBefore: qualBefore.toString(),
          qualificationAfter: qualAfter.toString(),
          seasonNumber: params.currentSeasonNumber,
          previousSeasonNumber: null,
          reason: "ORDER_PAID",
          createdAt: params.effectiveNow,
        }
      : null,
  };
}

export async function applyOrderRefundedQualificationInTx(
  tx: Prisma.TransactionClient,
  params: {
    membership: LockedMembershipRow;
    mode: QualificationMode;
    policyVersion: number;
    tiers: ReadonlyArray<{ id: number; code: string; threshold: string }>;
    currentSeasonNumber: number | null;
    paidQualification: QualificationEffectDto | undefined;
    effectiveNow: Date;
  },
): Promise<{
  effect: QualificationEffectDto;
  historyInsert: PendingTierHistoryInsert | null;
}> {
  if (!params.paidQualification) {
    throw new HttpError(409, "LEGACY_EVENT_MISSING_QUALIFICATION", false);
  }

  if (params.mode === "NONE") {
    return {
      effect: {
        mode: "NONE",
        delta: "0",
        valueAfter: "0",
        seasonNumber: null,
        tierBefore: null,
        tierAfter: null,
        policyVersion: params.policyVersion,
      },
      historyInsert: null,
    };
  }

  const tierById = new Map(params.tiers.map((t) => [t.id, t]));
  const currentTier = params.membership.tierId !== null ? (tierById.get(params.membership.tierId) ?? null) : null;
  const tierBefore = currentTier?.code ?? null;
  const qualBefore = params.membership.qualificationValue;

  const paidSeason = params.paidQualification.seasonNumber ?? null;
  const currentSeason = params.currentSeasonNumber ?? null;

  if (paidSeason !== currentSeason) {
    return {
      effect: {
        mode: params.mode,
        delta: "0",
        valueAfter: qualBefore.toString(),
        seasonNumber: currentSeason,
        tierBefore,
        tierAfter: tierBefore,
        policyVersion: params.policyVersion,
        reason: "OLD_SEASON",
      },
      historyInsert: null,
    };
  }

  const paidDelta = FixedDecimal.parse(params.paidQualification.delta);
  const refundDelta = FixedDecimal.ZERO.sub(paidDelta);
  const qualAfter = qualBefore.sub(paidDelta);
  if (qualAfter.isNegative()) {
    throw new HttpError(409, "QUALIFICATION_UNDERFLOW", false);
  }

  const newTier = resolveTierForQualification(params.tiers, qualAfter);
  const tierAfter = newTier?.code ?? null;
  const tierChanged = tierBefore !== tierAfter;

  if (!paidDelta.isZero() || tierChanged || params.membership.tierId !== (newTier?.id ?? null)) {
    await tx.loyaltyMembership.update({
      where: { id: params.membership.id },
      data: {
        qualificationValue: qualAfter.toString(),
        tierId: newTier?.id ?? null,
        ...(tierChanged ? { tierChangedAt: params.effectiveNow } : {}),
      },
    });
  }

  return {
    effect: {
      mode: params.mode,
      delta: refundDelta.toString(),
      valueAfter: qualAfter.toString(),
      seasonNumber: currentSeason,
      tierBefore,
      tierAfter,
      policyVersion: params.policyVersion,
    },
    historyInsert: tierChanged
      ? {
          membershipId: params.membership.id,
          previousTierId: params.membership.tierId,
          newTierId: newTier?.id ?? null,
          qualificationBefore: qualBefore.toString(),
          qualificationAfter: qualAfter.toString(),
          seasonNumber: currentSeason,
          previousSeasonNumber: null,
          reason: "ORDER_REFUNDED",
          createdAt: params.effectiveNow,
        }
      : null,
  };
}
