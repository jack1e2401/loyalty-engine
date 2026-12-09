import { randomUUID } from "node:crypto";
import type { Prisma, Reward } from "../../../generated/prisma/client.js";
import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";
import { withTransactionRetry } from "../../../lib/prisma-transaction.js";
import { getUniqueConstraintTarget } from "../../../lib/request-params.js";
import { dbDecimalToFixed } from "../points/points.decimal.js";
import { burnPointsInTx } from "../points/points.mutations.js";
import { reversePointsInTx } from "../points/points.reversal.js";
import type { PointActor } from "../points/points.types.js";
import {
  computeExpiresAt,
  generateNativeVoucherCode,
  getVoucherProvider,
} from "./rewards.provider.js";
import {
  claimRedemptionAttempt,
  lockRedemptionById,
  lockRewardForUpdate,
  mapRedemptionToDto,
  mapRewardToDto,
} from "./rewards.repository.js";
import {
  CLAIM_LEASE_MS,
  MAX_PROVIDER_ATTEMPTS,
  PROVIDER_KEY_NATIVE,
  REWARD_ENGINE_SOURCE,
  type CreateRewardInput,
  type ExchangeRewardInput,
  type ExchangeRewardResult,
  type RewardDto,
  type RewardEngineHooks,
  type RewardRedemptionDto,
  type UpdateRewardInput,
} from "./rewards.types.js";
import { canonicalHash, validateRewardValueAndPosTerms } from "./rewards.validation.js";

function isUniqueError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export async function createReward(input: CreateRewardInput): Promise<RewardDto> {
  const row = await prisma.reward.create({
    data: {
      merchantId: input.merchantId,
      status: input.status,
      name: input.name,
      description: input.description,
      pointCost: input.pointCost.toString(),
      type: input.type,
      value: input.value.toString(),
      currency: input.currency,
      minOrderAmount: input.minOrderAmount ? input.minOrderAmount.toString() : null,
      maxDiscountAmount: input.maxDiscountAmount ? input.maxDiscountAmount.toString() : null,
      validityDays: input.validityDays,
      stockTotal: input.stockTotal,
      issuedCount: 0,
      providerKey: input.providerKey,
      externalOfferId: input.externalOfferId,
    },
  });
  return mapRewardToDto(row);
}

export async function getRewardById(merchantId: number, rewardId: number): Promise<RewardDto> {
  const row = await prisma.reward.findFirst({
    where: { id: rewardId, merchantId },
  });
  if (!row) {
    throw new HttpError(404, "REWARD_NOT_FOUND");
  }
  return mapRewardToDto(row);
}

export async function updateReward(
  merchantId: number,
  rewardId: number,
  raw: {
    rawType?: Reward["type"];
    rawValue?: unknown;
    rawMinOrderAmount?: unknown;
    rawMaxDiscountAmount?: unknown;
    patch: UpdateRewardInput;
  },
): Promise<RewardDto> {
  return withTransactionRetry(async () =>
    prisma.$transaction(async (tx) => {
      const existing = await lockRewardForUpdate(tx, merchantId, rewardId);
      if (!existing) {
        throw new HttpError(404, "REWARD_NOT_FOUND");
      }

      if (
        raw.patch.stockTotal !== undefined &&
        raw.patch.stockTotal !== null &&
        raw.patch.stockTotal < existing.issuedCount
      ) {
        throw new HttpError(409, "STOCK_BELOW_ISSUED_COUNT");
      }

      const effectiveType = raw.rawType ?? existing.type;
      const validated = validateRewardValueAndPosTerms({
        type: effectiveType,
        rawValue: raw.rawValue,
        resolvedValue: raw.rawValue === undefined ? dbDecimalToFixed(existing.value) : undefined,
        rawMinOrderAmount: raw.rawMinOrderAmount,
        resolvedMinOrderAmount:
          raw.rawMinOrderAmount === undefined && existing.minOrderAmount !== null
            ? dbDecimalToFixed(existing.minOrderAmount)
            : null,
        rawMaxDiscountAmount: raw.rawMaxDiscountAmount,
        resolvedMaxDiscountAmount:
          raw.rawMaxDiscountAmount === undefined && existing.maxDiscountAmount !== null
            ? dbDecimalToFixed(existing.maxDiscountAmount)
            : null,
      });

      const effectiveOfferId =
        raw.patch.externalOfferId !== undefined ? raw.patch.externalOfferId : existing.externalOfferId;
      if (existing.providerKey === PROVIDER_KEY_NATIVE && effectiveOfferId !== null) {
        throw new HttpError(400, "INVALID_INPUT");
      }
      if (existing.providerKey !== PROVIDER_KEY_NATIVE && effectiveOfferId === null) {
        throw new HttpError(400, "EXTERNAL_OFFER_ID_REQUIRED");
      }

      const updated = await tx.reward.update({
        where: { id: existing.id },
        data: {
          ...(raw.patch.status !== undefined ? { status: raw.patch.status } : {}),
          ...(raw.patch.name !== undefined ? { name: raw.patch.name } : {}),
          ...(raw.patch.description !== undefined ? { description: raw.patch.description } : {}),
          ...(raw.patch.pointCost !== undefined
            ? { pointCost: raw.patch.pointCost.toString() }
            : {}),
          type: effectiveType,
          value: validated.value.toString(),
          currency: validated.currency,
          minOrderAmount: validated.minOrderAmount ? validated.minOrderAmount.toString() : null,
          maxDiscountAmount: validated.maxDiscountAmount
            ? validated.maxDiscountAmount.toString()
            : null,
          ...(raw.patch.validityDays !== undefined ? { validityDays: raw.patch.validityDays } : {}),
          ...(raw.patch.stockTotal !== undefined ? { stockTotal: raw.patch.stockTotal } : {}),
          ...(raw.patch.externalOfferId !== undefined
            ? { externalOfferId: raw.patch.externalOfferId }
            : {}),
        },
      });
      return mapRewardToDto(updated);
    }),
  );
}

async function resolveCustomerId(
  merchantId: number,
  input: Pick<ExchangeRewardInput, "customerId" | "externalCustomerId">,
): Promise<number> {
  if (input.customerId !== undefined) {
    const row = await prisma.customer.findFirst({
      where: { id: input.customerId, merchantId },
      select: { id: true },
    });
    if (!row) throw new HttpError(404, "CUSTOMER_NOT_FOUND");
    return row.id;
  }

  const row = await prisma.customer.findUnique({
    where: {
      merchantId_externalCustomerId: {
        merchantId,
        externalCustomerId: input.externalCustomerId!,
      },
    },
    select: { id: true },
  });
  if (!row) throw new HttpError(404, "CUSTOMER_NOT_FOUND");
  return row.id;
}

async function createNativeVoucherWithRetry(
  tx: Prisma.TransactionClient,
  params: {
    redemptionId: number;
    merchantId: number;
    customerId: number;
    reward: Reward;
    issuedAt: Date;
    expiresAt: Date;
  },
) {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const code = generateNativeVoucherCode();
    try {
      return await tx.voucher.create({
        data: {
          redemptionId: params.redemptionId,
          merchantId: params.merchantId,
          customerId: params.customerId,
          providerKey: PROVIDER_KEY_NATIVE,
          providerVoucherId: code,
          code,
          state: "ISSUED",
          type: params.reward.type,
          value: params.reward.value,
          currency: params.reward.currency,
          minOrderAmount: params.reward.minOrderAmount,
          maxDiscountAmount: params.reward.maxDiscountAmount,
          issuedAt: params.issuedAt,
          expiresAt: params.expiresAt,
          acceptedMerchantScope: [params.merchantId],
        },
      });
    } catch (error) {
      const target = getUniqueConstraintTarget(error);
      const isCodeCollision =
        isUniqueError(error) &&
        (!target || target.includes("code") || target.includes("providerVoucherId"));
      if (!isCodeCollision || attempt >= 5) {
        throw error;
      }
    }
  }
  throw new HttpError(500, "VOUCHER_CODE_GENERATION_FAILED");
}

export async function finalizeRedemptionSuccessInTx(
  redemptionId: number,
  issued: {
    providerVoucherId: string;
    code: string;
    issuedAt: Date;
    expiresAt: Date;
  },
  now: Date,
): Promise<RewardRedemptionDto> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const locked = await lockRedemptionById(tx, redemptionId);
      if (!locked) {
        throw new HttpError(404, "REDEMPTION_NOT_FOUND");
      }
      if (locked.state === "COMPLETED") {
        const existingVoucher = await tx.voucher.findUnique({
          where: { redemptionId: locked.id },
        });
        return mapRedemptionToDto({ ...locked, voucher: existingVoucher });
      }
      if (locked.state === "FAILED") {
        return mapRedemptionToDto({ ...locked, voucher: null });
      }

      const voucher = await tx.voucher.create({
        data: {
          redemptionId: locked.id,
          merchantId: locked.merchantId,
          customerId: locked.customerId,
          providerKey: locked.providerKey,
          providerVoucherId: issued.providerVoucherId,
          code: issued.code,
          state: "ISSUED",
          type: locked.typeSnapshot,
          value: locked.valueSnapshot,
          currency: locked.currencySnapshot,
          minOrderAmount: locked.minOrderAmountSnapshot,
          maxDiscountAmount: locked.maxDiscountAmountSnapshot,
          issuedAt: issued.issuedAt,
          expiresAt: issued.expiresAt,
          acceptedMerchantScope: [locked.merchantId],
        },
      });

      const updated = await tx.rewardRedemption.update({
        where: { id: locked.id },
        data: {
          state: "COMPLETED",
          leaseUntil: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          completedAt: now,
        },
      });

      return mapRedemptionToDto({ ...updated, voucher });
    }),
  );
}

export async function finalizeRedemptionFailureInTx(
  redemptionId: number,
  errorCode: string,
  errorMessage: string,
  actor: PointActor,
  now: Date,
): Promise<RewardRedemptionDto> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const locked = await lockRedemptionById(tx, redemptionId);
      if (!locked) {
        throw new HttpError(404, "REDEMPTION_NOT_FOUND");
      }
      if (locked.state === "FAILED") {
        return mapRedemptionToDto({ ...locked, voucher: null });
      }
      if (locked.state === "COMPLETED") {
        const existingVoucher = await tx.voucher.findUnique({
          where: { redemptionId: locked.id },
        });
        return mapRedemptionToDto({ ...locked, voucher: existingVoucher });
      }

      const reward = await lockRewardForUpdate(tx, locked.merchantId, locked.rewardId);
      if (reward && reward.issuedCount > 0) {
        await tx.reward.update({
          where: { id: reward.id },
          data: { issuedCount: { decrement: 1 } },
        });
      }

      const reversal = await reversePointsInTx(
        tx,
        {
          merchantId: locked.merchantId,
          customerId: locked.customerId,
          originalLedgerId: locked.burnLedgerId,
          source: REWARD_ENGINE_SOURCE,
          referenceId: locked.externalOperationId,
          idempotencyKey: `reward:v1:issue-fail:${locked.externalOperationId}`,
          reason: `Provider issue failed: ${errorCode}`,
          actor,
        },
        { now: () => now },
      );

      const updated = await tx.rewardRedemption.update({
        where: { id: locked.id },
        data: {
          state: "FAILED",
          reverseLedgerId: reversal.ledgerId,
          leaseUntil: null,
          lastErrorCode: errorCode,
          lastErrorMessage: errorMessage.slice(0, 255),
          completedAt: now,
        },
      });

      return mapRedemptionToDto({ ...updated, voucher: null });
    }),
  );
}

export async function markRedemptionAmbiguous(
  redemptionId: number,
  errorCode: string,
  errorMessage: string,
): Promise<RewardRedemptionDto> {
  const current = await prisma.rewardRedemption.findUnique({
    where: { id: redemptionId },
    include: { voucher: true },
  });
  if (!current) {
    throw new HttpError(404, "REDEMPTION_NOT_FOUND");
  }
  if (current.state !== "PENDING") {
    return mapRedemptionToDto(current);
  }

  const nextState = current.attemptCount >= MAX_PROVIDER_ATTEMPTS ? "MANUAL_REVIEW" : "PENDING";
  const updated = await prisma.rewardRedemption.update({
    where: { id: redemptionId },
    data: {
      state: nextState,
      leaseUntil: null,
      lastErrorCode: errorCode,
      lastErrorMessage: errorMessage.slice(0, 255),
    },
    include: { voucher: true },
  });
  return mapRedemptionToDto(updated);
}

export async function exchangeReward(
  input: ExchangeRewardInput,
  hooks?: RewardEngineHooks,
): Promise<ExchangeRewardResult> {
  const customerId = await resolveCustomerId(input.merchantId, input);
  const requestHash = canonicalHash({
    operation: "REWARD_EXCHANGE",
    merchantId: input.merchantId,
    rewardId: input.rewardId,
    customerId,
  });

  const existingPrecheck = await prisma.rewardRedemption.findUnique({
    where: {
      merchantId_idempotencyKey: {
        merchantId: input.merchantId,
        idempotencyKey: input.idempotencyKey,
      },
    },
    include: { voucher: true },
  });
  if (existingPrecheck) {
    if (existingPrecheck.requestHash !== requestHash) {
      throw new HttpError(409, "IDEMPOTENCY_CONFLICT");
    }
    return { replayed: true, redemption: mapRedemptionToDto(existingPrecheck) };
  }

  const effectiveNow = hooks?.now ? hooks.now() : new Date();

  const txAResult = await withTransactionRetry(async () =>
    prisma.$transaction(async (tx) => {
      const existingInTx = await tx.rewardRedemption.findUnique({
        where: {
          merchantId_idempotencyKey: {
            merchantId: input.merchantId,
            idempotencyKey: input.idempotencyKey,
          },
        },
        include: { voucher: true },
      });
      if (existingInTx) {
        if (existingInTx.requestHash !== requestHash) {
          throw new HttpError(409, "IDEMPOTENCY_CONFLICT");
        }
        return { replayed: true as const, redemption: mapRedemptionToDto(existingInTx) };
      }

      const reward = await lockRewardForUpdate(tx, input.merchantId, input.rewardId);
      if (!reward) {
        throw new HttpError(404, "REWARD_NOT_FOUND");
      }
      if (reward.status !== "ACTIVE") {
        throw new HttpError(409, "REWARD_INACTIVE");
      }
      if (reward.stockTotal !== null && reward.issuedCount >= reward.stockTotal) {
        throw new HttpError(409, "REWARD_OUT_OF_STOCK");
      }

      const externalOperationId = randomUUID();
      const burnResult = await burnPointsInTx(
        tx,
        {
          merchantId: input.merchantId,
          customerId,
          amount: dbDecimalToFixed(reward.pointCost),
          source: REWARD_ENGINE_SOURCE,
          referenceId: externalOperationId,
          idempotencyKey: `reward:v1:burn:${externalOperationId}`,
          actor: input.actor,
          callerMetadata: {
            rewardId: reward.id,
            rewardName: reward.name,
            providerKey: reward.providerKey,
          },
        },
        { now: () => effectiveNow },
      );

      await tx.reward.update({
        where: { id: reward.id },
        data: { issuedCount: { increment: 1 } },
      });

      const isNative = reward.providerKey === PROVIDER_KEY_NATIVE;
      const redemptionRow = await tx.rewardRedemption.create({
        data: {
          merchantId: input.merchantId,
          customerId,
          rewardId: reward.id,
          idempotencyKey: input.idempotencyKey,
          requestHash,
          externalOperationId,
          state: isNative ? "COMPLETED" : "PENDING",
          providerKey: reward.providerKey,
          externalOfferId: reward.externalOfferId,
          pointCostSnapshot: reward.pointCost,
          typeSnapshot: reward.type,
          valueSnapshot: reward.value,
          currencySnapshot: reward.currency,
          minOrderAmountSnapshot: reward.minOrderAmount,
          maxDiscountAmountSnapshot: reward.maxDiscountAmount,
          validityDaysSnapshot: reward.validityDays,
          rewardNameSnapshot: reward.name,
          burnLedgerId: burnResult.ledgerId,
          completedAt: isNative ? effectiveNow : null,
        },
      });

      if (isNative) {
        const voucher = await createNativeVoucherWithRetry(tx, {
          redemptionId: redemptionRow.id,
          merchantId: input.merchantId,
          customerId,
          reward,
          issuedAt: effectiveNow,
          expiresAt: computeExpiresAt(effectiveNow, reward.validityDays),
        });
        return {
          replayed: false as const,
          redemption: mapRedemptionToDto({ ...redemptionRow, voucher }),
        };
      }

      return {
        replayed: false as const,
        redemption: mapRedemptionToDto({ ...redemptionRow, voucher: null }),
      };
    }),
  );

  if (txAResult.replayed || txAResult.redemption.providerKey === PROVIDER_KEY_NATIVE) {
    return txAResult;
  }

  // External provider synchronous attempt outside any DB transaction
  const redemption = txAResult.redemption;
  const provider = getVoucherProvider(redemption.providerKey);
  if (!provider) {
    const failed = await finalizeRedemptionFailureInTx(
      redemption.id,
      "PROVIDER_NOT_FOUND",
      `Unsupported provider: ${redemption.providerKey}`,
      input.actor,
      effectiveNow,
    );
    return { replayed: false, redemption: failed };
  }

  const leaseUntil = new Date(effectiveNow.getTime() + CLAIM_LEASE_MS);
  const claimed = await claimRedemptionAttempt(redemption.id, effectiveNow, leaseUntil);
  if (!claimed) {
    const latest = await prisma.rewardRedemption.findUnique({
      where: { id: redemption.id },
      include: { voucher: true },
    });
    return { replayed: false, redemption: mapRedemptionToDto(latest!) };
  }

  try {
    const issueResult = await provider.issue({
      operationId: redemption.externalOperationId,
      merchantId: redemption.merchantId,
      customerId: redemption.customerId,
      externalOfferId: redemption.externalOfferId ?? "",
      validityDays: redemption.validityDaysSnapshot,
      now: effectiveNow,
    });

    if (issueResult.outcome === "ISSUED") {
      const completed = await finalizeRedemptionSuccessInTx(redemption.id, issueResult, effectiveNow);
      return { replayed: false, redemption: completed };
    }

    if (issueResult.outcome === "CONFIRMED_FAILURE") {
      const failed = await finalizeRedemptionFailureInTx(
        redemption.id,
        issueResult.errorCode,
        issueResult.errorMessage,
        input.actor,
        effectiveNow,
      );
      return { replayed: false, redemption: failed };
    }

    const pending = await markRedemptionAmbiguous(
      redemption.id,
      issueResult.errorCode,
      issueResult.errorMessage,
    );
    return { replayed: false, redemption: pending };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Provider issue error";
    const pending = await markRedemptionAmbiguous(redemption.id, "PROVIDER_EXCEPTION", msg);
    return { replayed: false, redemption: pending };
  }
}

export async function getRedemptionById(
  merchantId: number,
  redemptionId: number,
): Promise<RewardRedemptionDto> {
  const row = await prisma.rewardRedemption.findFirst({
    where: { id: redemptionId, merchantId },
    include: { voucher: true },
  });
  if (!row) {
    throw new HttpError(404, "REDEMPTION_NOT_FOUND");
  }
  return mapRedemptionToDto(row);
}
