import { Prisma, type TierChangeReason } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { buildPaginationMeta, type PaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import { assertWithinDecimal38_12 } from "../points/points.decimal.js";
import { delayWithJitter, isRetryableDbConcurrencyError } from "../points/points.tx.js";
import type { LoyaltyProgramConfig, QualificationMode } from "../program/program.types.js";
import { areProgramConfigsEqual, parseProgramConfig } from "../program/program.validation.js";
import {
  lockProgramForShareByMerchantId,
  lockProgramForUpdateById,
  type LockedMembershipRow,
  type LockedProgramRow,
} from "./tiers.locks.js";
import { addUtcCalendarMonthsClamped, resolveTierForQualification } from "./tiers.math.js";
import type {
  QualificationEffectDto,
  SeasonResetBatchResult,
  TierHistoryEntryDto,
} from "./tiers.types.js";

const DEFAULT_MAX_RETRIES = 5;
const TX_MAX_WAIT_MS = 10_000;
const TX_TIMEOUT_MS = 15_000;

const versionInclude = {
  tiers: { orderBy: { sortOrder: "asc" as const } },
  earnRules: { orderBy: { sortOrder: "asc" as const } },
} as const;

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

function versionRowToConfig(
  version: Prisma.LoyaltyPolicyVersionGetPayload<{ include: typeof versionInclude }>,
): LoyaltyProgramConfig {
  return {
    earn: {
      base: {
        amountPerPoint: FixedDecimal.parse(version.amountPerPoint.toString()).toString(),
      },
      cap: version.earnCap !== null ? FixedDecimal.parse(version.earnCap.toString()).toString() : null,
      rules: version.earnRules.map((rule) => ({
        code: rule.code,
        name: rule.name,
        conditions: rule.conditions as unknown as LoyaltyProgramConfig["earn"]["rules"][number]["conditions"],
        effect: {
          type: rule.effectType,
          value: FixedDecimal.parse(rule.effectValue.toString()).toString(),
        },
      })),
    },
    expiration: {
      mode: version.expirationMode,
      expiryDays: version.expiryDays,
    },
    qualification: {
      mode: version.qualificationMode,
      sources: version.qualificationSources as unknown as LoyaltyProgramConfig["qualification"]["sources"],
    },
    tiers: version.tiers.map((tier) => ({
      code: tier.code,
      name: tier.name,
      threshold: FixedDecimal.parse(tier.threshold.toString()).toString(),
      multiplier: FixedDecimal.parse(tier.multiplier.toString()).toString(),
      color: tier.color,
      icon: tier.icon,
    })),
    season: {
      enabled: version.seasonEnabled,
      durationMonths: version.seasonDurationMonths,
      resetMapping: (version.seasonResetMapping as Record<string, string> | null) ?? null,
    },
  };
}

async function createVersionForResetInTx(
  tx: Prisma.TransactionClient,
  programId: number,
  versionNumber: number,
  config: LoyaltyProgramConfig,
) {
  return tx.loyaltyPolicyVersion.create({
    data: {
      programId,
      version: versionNumber,
      amountPerPoint: config.earn.base.amountPerPoint,
      earnCap: config.earn.cap,
      expirationMode: config.expiration.mode,
      expiryDays: config.expiration.expiryDays,
      qualificationMode: config.qualification.mode,
      qualificationSources: config.qualification.sources as unknown as Prisma.InputJsonValue,
      seasonEnabled: config.season.enabled,
      seasonDurationMonths: config.season.durationMonths,
      seasonResetMapping:
        config.season.resetMapping !== null
          ? (config.season.resetMapping as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      tiers: {
        create: config.tiers.map((tier, index) => ({
          code: tier.code,
          name: tier.name,
          threshold: tier.threshold,
          multiplier: tier.multiplier,
          color: tier.color,
          icon: tier.icon,
          sortOrder: index,
        })),
      },
      earnRules: {
        create: config.earn.rules.map((rule, index) => ({
          code: rule.code,
          name: rule.name,
          sortOrder: index,
          conditions: rule.conditions as unknown as Prisma.InputJsonValue,
          effectType: rule.effect.type,
          effectValue: rule.effect.value,
        })),
      },
    },
    include: versionInclude,
  });
}

export async function executeSeasonResetInTx(
  tx: Prisma.TransactionClient,
  lockedProgram: LockedProgramRow,
  effectiveNow: Date,
): Promise<{ membershipsUpdated: number }> {
  const program = await tx.loyaltyProgram.findUnique({
    where: { id: lockedProgram.id },
    include: {
      activeVersion: { include: versionInclude },
    },
  });
  if (!program || !program.activeVersion) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED");
  }
  const closingVersion = program.activeVersion;
  if (!closingVersion.seasonEnabled || closingVersion.seasonDurationMonths === null) {
    throw new HttpError(409, "INVALID_ACTIVATION_MODE");
  }

  let nextVersion = closingVersion;
  let clearPending = false;

  if (program.pendingConfig !== null) {
    const pendingConfig = parseProgramConfig(program.pendingConfig);
    if (pendingConfig.qualification.mode !== closingVersion.qualificationMode) {
      throw new HttpError(409, "QUALIFICATION_MODE_LOCKED");
    }
    if (pendingConfig.season.enabled !== closingVersion.seasonEnabled) {
      throw new HttpError(409, "INVALID_ACTIVATION_MODE");
    }

    const activeConfig = versionRowToConfig(closingVersion);
    if (areProgramConfigsEqual(activeConfig, pendingConfig)) {
      clearPending = true;
    } else {
      const latest = await tx.loyaltyPolicyVersion.findFirst({
        where: { programId: program.id },
        orderBy: { version: "desc" },
        select: { version: true },
      });
      const nextVersionNumber = (latest?.version ?? closingVersion.version) + 1;
      nextVersion = await createVersionForResetInTx(tx, program.id, nextVersionNumber, pendingConfig);
      clearPending = true;
    }
  }

  const closingMapping = (closingVersion.seasonResetMapping as Record<string, string> | null) ?? {};
  const nextTierByCode = new Map(nextVersion.tiers.map((t) => [t.code, t]));

  for (const oldTier of closingVersion.tiers) {
    const targetCode = closingMapping[oldTier.code];
    if (!targetCode || !nextTierByCode.has(targetCode)) {
      throw new HttpError(409, "INVALID_SEASON_RESET_MAPPING");
    }
  }

  // Lock all memberships for this program in deterministic order (LoyaltyProgram -> LoyaltyMembership).
  const memberships = await tx.$queryRaw<
    Array<{
      id: number | bigint;
      tierId: number | bigint | null;
      qualificationValue: Prisma.Decimal | string;
    }>
  >`
    SELECT id, tierId, qualificationValue
    FROM LoyaltyMembership
    WHERE programId = ${program.id}
    ORDER BY id ASC
    FOR UPDATE
  `;

  const oldTierById = new Map(closingVersion.tiers.map((t) => [t.id, t]));
  const fallbackNextTier = nextVersion.tiers[0] ?? null;
  const previousSeasonNumber = program.currentSeasonNumber ?? 1;
  const nextSeasonNumber = previousSeasonNumber + 1;

  for (const row of memberships) {
    const membershipId = Number(row.id);
    const oldTierId = row.tierId === null ? null : Number(row.tierId);
    const oldTier = oldTierId !== null ? (oldTierById.get(oldTierId) ?? null) : null;

    const targetCode = oldTier ? closingMapping[oldTier.code] : fallbackNextTier?.code;
    const targetTier = targetCode ? (nextTierByCode.get(targetCode) ?? null) : null;
    if (!targetTier) {
      throw new HttpError(409, "INVALID_SEASON_RESET_MAPPING");
    }

    const qualBefore = FixedDecimal.parse(row.qualificationValue.toString());
    const qualAfter = FixedDecimal.parse(targetTier.threshold.toString());
    const codeChanged = oldTier?.code !== targetTier.code;

    await tx.loyaltyMembership.update({
      where: { id: membershipId },
      data: {
        tierId: targetTier.id,
        qualificationValue: qualAfter.toString(),
        ...(codeChanged ? { tierChangedAt: effectiveNow } : {}),
      },
    });

    await tx.loyaltyTierHistory.create({
      data: {
        membershipId,
        previousTierId: oldTier?.id ?? null,
        newTierId: targetTier.id,
        qualificationBefore: qualBefore.toString(),
        qualificationAfter: qualAfter.toString(),
        seasonNumber: nextSeasonNumber,
        previousSeasonNumber,
        reason: "SEASON_RESET",
        eventId: null,
        createdAt: effectiveNow,
      },
    });
  }

  const durationMonths = nextVersion.seasonDurationMonths;
  if (durationMonths === null || durationMonths < 1) {
    throw new HttpError(409, "INVALID_LOYALTY_CONFIG");
  }
  const nextResetAt = addUtcCalendarMonthsClamped(effectiveNow, durationMonths);

  await tx.loyaltyProgram.update({
    where: { id: program.id },
    data: {
      activeVersionId: nextVersion.id,
      ...(clearPending ? { pendingConfig: Prisma.JsonNull } : {}),
      currentSeasonNumber: nextSeasonNumber,
      seasonStartedAt: effectiveNow,
      nextResetAt,
    },
  });

  return { membershipsUpdated: memberships.length };
}

/**
 * Acquires a `FOR SHARE` lock on `LoyaltyProgram` for normal event / identify processing.
 * Upgrades to `FOR UPDATE` and executes seasonal reset only when `nextResetAt <= effectiveNow`.
 */
export async function ensureProgramSeasonCurrentInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  effectiveNow: Date,
): Promise<LockedProgramRow | null> {
  const shared = await lockProgramForShareByMerchantId(tx, merchantId);
  if (!shared || shared.activeVersionId === null) {
    return shared;
  }

  if (shared.nextResetAt !== null && shared.nextResetAt <= effectiveNow) {
    const exclusive = await lockProgramForUpdateById(tx, shared.id);
    if (!exclusive) return null;
    if (exclusive.nextResetAt !== null && exclusive.nextResetAt <= effectiveNow) {
      await executeSeasonResetInTx(tx, exclusive, effectiveNow);
      return lockProgramForUpdateById(tx, shared.id);
    }
    return exclusive;
  }

  return shared;
}

export async function recalculateMembershipsOnPolicyApplyInTx(
  tx: Prisma.TransactionClient,
  params: {
    programId: number;
    oldVersion: {
      tiers: Array<{ id: number; code: string }>;
    };
    newVersion: {
      id: number;
      qualificationMode: QualificationMode;
      tiers: Array<{ id: number; code: string; threshold: Prisma.Decimal }>;
    };
    effectiveNow: Date;
  },
): Promise<void> {
  if (params.newVersion.qualificationMode === "NONE") {
    return;
  }

  const memberships = await tx.$queryRaw<
    Array<{
      id: number | bigint;
      tierId: number | bigint | null;
      qualificationValue: Prisma.Decimal | string;
    }>
  >`
    SELECT id, tierId, qualificationValue
    FROM LoyaltyMembership
    WHERE programId = ${params.programId}
    ORDER BY id ASC
    FOR UPDATE
  `;

  const oldTierById = new Map(params.oldVersion.tiers.map((t) => [t.id, t]));

  for (const row of memberships) {
    const membershipId = Number(row.id);
    const oldTierId = row.tierId === null ? null : Number(row.tierId);
    const oldTier = oldTierId !== null ? (oldTierById.get(oldTierId) ?? null) : null;
    const qualValue = FixedDecimal.parse(row.qualificationValue.toString());

    const newTier = resolveTierForQualification(params.newVersion.tiers, qualValue);
    const codeChanged = oldTier?.code !== newTier?.code;

    await tx.loyaltyMembership.update({
      where: { id: membershipId },
      data: {
        tierId: newTier?.id ?? null,
        ...(codeChanged ? { tierChangedAt: params.effectiveNow } : {}),
      },
    });

    if (codeChanged) {
      await tx.loyaltyTierHistory.create({
        data: {
          membershipId,
          previousTierId: oldTier?.id ?? null,
          newTierId: newTier?.id ?? null,
          qualificationBefore: qualValue.toString(),
          qualificationAfter: qualValue.toString(),
          seasonNumber: null,
          previousSeasonNumber: null,
          reason: "POLICY_APPLIED",
          eventId: null,
          createdAt: params.effectiveNow,
        },
      });
    }
  }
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

export async function resetProgramIfDue(
  programId: number,
  options?: { now?: () => Date },
): Promise<{ reset: boolean; membershipsUpdated: number }> {
  const effectiveNow = options?.now ? options.now() : new Date();

  for (let attempt = 1; attempt <= DEFAULT_MAX_RETRIES; attempt += 1) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const locked = await lockProgramForUpdateById(tx, programId);
          if (!locked || locked.nextResetAt === null || locked.nextResetAt > effectiveNow) {
            return { reset: false, membershipsUpdated: 0 };
          }
          const result = await executeSeasonResetInTx(tx, locked, effectiveNow);
          return { reset: true, membershipsUpdated: result.membershipsUpdated };
        },
        { maxWait: TX_MAX_WAIT_MS, timeout: TX_TIMEOUT_MS },
      );
    } catch (error) {
      if (isRetryableDbConcurrencyError(error) && attempt < DEFAULT_MAX_RETRIES) {
        await delayWithJitter(attempt);
        continue;
      }
      throw error;
    }
  }

  throw new HttpError(503, "RETRYABLE_PROCESSING_ERROR", true);
}

export async function resetDueProgramsBatch(options?: {
  now?: () => Date;
  onProgramError?: (programId: number, error: unknown) => void;
}): Promise<SeasonResetBatchResult> {
  const effectiveNow = options?.now ? options.now() : new Date();
  const duePrograms = await prisma.loyaltyProgram.findMany({
    where: {
      nextResetAt: {
        lte: effectiveNow,
      },
    },
    orderBy: { nextResetAt: "asc" },
    select: { id: true },
  });

  let programsReset = 0;
  let membershipsUpdated = 0;

  for (const prog of duePrograms) {
    try {
      const outcome = await resetProgramIfDue(prog.id, options);
      if (outcome.reset) {
        programsReset += 1;
        membershipsUpdated += outcome.membershipsUpdated;
      }
    } catch (error) {
      if (options?.onProgramError) {
        options.onProgramError(prog.id, error);
      } else {
        console.error(`[SeasonReset] Failed to reset program ${prog.id}:`, error);
      }
    }
  }

  return {
    programsChecked: duePrograms.length,
    programsReset,
    membershipsUpdated,
  };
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
