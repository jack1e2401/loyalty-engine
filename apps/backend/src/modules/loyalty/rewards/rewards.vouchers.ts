import { randomUUID } from "node:crypto";
import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";
import { withTransactionRetry } from "../../../lib/prisma-transaction.js";
import { reversePointsInTx } from "../points/points.reversal.js";
import type { PointActor } from "../points/points.types.js";
import { getVoucherProvider } from "./rewards.provider.js";
import {
  claimVoucherOpAttempt,
  lockRewardForUpdate,
  lockVoucherForUpdate,
  mapVoucherOpToDto,
  mapVoucherToDto,
} from "./rewards.repository.js";
import {
  CLAIM_LEASE_MS,
  MAX_PROVIDER_ATTEMPTS,
  PROVIDER_KEY_NATIVE,
  REWARD_ENGINE_SOURCE,
  type CancelVoucherInput,
  type CancelVoucherResult,
  type RedeemVoucherInput,
  type RedeemVoucherResult,
  type RewardEngineHooks,
  type ValidateVoucherInput,
  type ValidateVoucherResult,
} from "./rewards.types.js";
import { canonicalHash } from "./rewards.validation.js";

function isMerchantAccepted(scope: unknown, merchantId: number): boolean {
  if (scope === null || scope === undefined) return true;
  if (!Array.isArray(scope)) return false;
  return scope.includes(merchantId);
}

export async function validateVoucher(
  input: ValidateVoucherInput,
  hooks?: RewardEngineHooks,
): Promise<ValidateVoucherResult> {
  const voucher = await prisma.voucher.findFirst({
    where:
      input.voucherId !== undefined
        ? { id: input.voucherId, merchantId: input.merchantId }
        : { code: input.code!, merchantId: input.merchantId },
  });
  if (!voucher) {
    throw new HttpError(404, "VOUCHER_NOT_FOUND");
  }

  const effectiveNow = hooks?.now ? hooks.now() : new Date();
  const dto = mapVoucherToDto(voucher);

  if (!isMerchantAccepted(voucher.acceptedMerchantScope, input.merchantId)) {
    return { valid: false, reason: "VOUCHER_MERCHANT_NOT_ACCEPTED", voucher: dto };
  }
  if (voucher.state === "USED") {
    return { valid: false, reason: "VOUCHER_ALREADY_USED", voucher: dto };
  }
  if (voucher.state === "CANCELLED") {
    return { valid: false, reason: "VOUCHER_CANCELLED", voucher: dto };
  }
  if (voucher.state === "EXPIRED" || effectiveNow >= voucher.expiresAt) {
    return { valid: false, reason: "VOUCHER_EXPIRED", voucher: dto };
  }

  return { valid: true, reason: null, voucher: dto };
}

export async function finalizeVoucherRedeemSuccessInTx(
  opId: number,
  usedAt: Date,
): Promise<RedeemVoucherResult> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const opRef = await tx.voucherProviderOperation.findUnique({
        where: { id: opId },
        select: { merchantId: true, voucherId: true },
      });
      if (!opRef) throw new HttpError(404, "OPERATION_NOT_FOUND");

      const voucher = await lockVoucherForUpdate(tx, opRef.merchantId, {
        voucherId: opRef.voucherId,
      });
      if (!voucher) throw new HttpError(404, "VOUCHER_NOT_FOUND");

      const freshOp = await tx.voucherProviderOperation.findUnique({ where: { id: opId } });
      if (!freshOp) throw new HttpError(404, "OPERATION_NOT_FOUND");

      if (freshOp.state === "COMPLETED" || voucher.state === "USED") {
        return {
          replayed: false,
          pending: false,
          voucher: mapVoucherToDto(voucher),
          operation: mapVoucherOpToDto(freshOp),
        };
      }

      const updatedVoucher = await tx.voucher.update({
        where: { id: voucher.id },
        data: {
          state: "USED",
          usedAt,
          orderId: freshOp.orderId,
          redeemIdempotencyKey: freshOp.idempotencyKey,
          redeemRequestHash: freshOp.requestHash,
        },
      });

      const updatedOp = await tx.voucherProviderOperation.update({
        where: { id: freshOp.id },
        data: {
          state: "COMPLETED",
          leaseUntil: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          completedAt: usedAt,
        },
      });

      return {
        replayed: false,
        pending: false,
        voucher: mapVoucherToDto(updatedVoucher),
        operation: mapVoucherOpToDto(updatedOp),
      };
    }),
  );
}

export async function finalizeVoucherCancelSuccessInTx(
  opId: number,
  cancelledAt: Date,
  actor: PointActor,
): Promise<CancelVoucherResult> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const opRef = await tx.voucherProviderOperation.findUnique({
        where: { id: opId },
        select: { merchantId: true, voucherId: true },
      });
      if (!opRef) throw new HttpError(404, "OPERATION_NOT_FOUND");

      const voucher = await lockVoucherForUpdate(tx, opRef.merchantId, {
        voucherId: opRef.voucherId,
      });
      if (!voucher) throw new HttpError(404, "VOUCHER_NOT_FOUND");

      const freshOp = await tx.voucherProviderOperation.findUnique({ where: { id: opId } });
      if (!freshOp) throw new HttpError(404, "OPERATION_NOT_FOUND");

      if (freshOp.state === "COMPLETED" || voucher.state === "CANCELLED") {
        return {
          replayed: false,
          pending: false,
          voucher: mapVoucherToDto(voucher),
          operation: mapVoucherOpToDto(freshOp),
        };
      }

      const redemption = await tx.rewardRedemption.findUnique({
        where: { id: voucher.redemptionId },
      });
      if (!redemption) throw new HttpError(404, "REDEMPTION_NOT_FOUND");

      const reward = await lockRewardForUpdate(tx, voucher.merchantId, redemption.rewardId);
      if (reward && reward.issuedCount > 0) {
        await tx.reward.update({
          where: { id: reward.id },
          data: { issuedCount: { decrement: 1 } },
        });
      }

      const reversal = await reversePointsInTx(
        tx,
        {
          merchantId: voucher.merchantId,
          customerId: voucher.customerId,
          originalLedgerId: redemption.burnLedgerId,
          source: REWARD_ENGINE_SOURCE,
          referenceId: `voucher-cancel:${voucher.id}`,
          idempotencyKey: `reward:v1:cancel:${voucher.id}`,
          reason: freshOp.reason ?? "Admin voucher cancellation",
          actor,
        },
        { now: () => cancelledAt },
      );

      const updatedVoucher = await tx.voucher.update({
        where: { id: voucher.id },
        data: {
          state: "CANCELLED",
          cancelledAt,
          cancelReason: freshOp.reason,
          cancelReverseLedgerId: reversal.ledgerId,
        },
      });

      const updatedOp = await tx.voucherProviderOperation.update({
        where: { id: freshOp.id },
        data: {
          state: "COMPLETED",
          leaseUntil: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          completedAt: cancelledAt,
        },
      });

      return {
        replayed: false,
        pending: false,
        voucher: mapVoucherToDto(updatedVoucher),
        operation: mapVoucherOpToDto(updatedOp),
      };
    }),
  );
}

export async function finalizeVoucherOpFailure(
  opId: number,
  errorCode: string,
  errorMessage: string,
  now: Date,
) {
  return prisma.voucherProviderOperation.update({
    where: { id: opId },
    data: {
      state: "FAILED",
      leaseUntil: null,
      lastErrorCode: errorCode,
      lastErrorMessage: errorMessage.slice(0, 255),
      completedAt: now,
    },
  });
}

export async function markVoucherOpAmbiguous(
  opId: number,
  errorCode: string,
  errorMessage: string,
) {
  const current = await prisma.voucherProviderOperation.findUnique({ where: { id: opId } });
  if (!current || current.state !== "PENDING") return current;

  const nextState = current.attemptCount >= MAX_PROVIDER_ATTEMPTS ? "MANUAL_REVIEW" : "PENDING";
  return prisma.voucherProviderOperation.update({
    where: { id: opId },
    data: {
      state: nextState,
      leaseUntil: null,
      lastErrorCode: errorCode,
      lastErrorMessage: errorMessage.slice(0, 255),
    },
  });
}

export async function redeemVoucher(
  input: RedeemVoucherInput,
  hooks?: RewardEngineHooks,
): Promise<RedeemVoucherResult> {
  const effectiveNow = hooks?.now ? hooks.now() : new Date();
  const requestHash = canonicalHash({
    operation: "VOUCHER_REDEEM",
    merchantId: input.merchantId,
    orderId: input.orderId,
    code: input.code ?? null,
    voucherId: input.voucherId ?? null,
  });

  const txResult = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const voucher = await lockVoucherForUpdate(tx, input.merchantId, {
        code: input.code,
        voucherId: input.voucherId,
      });
      if (!voucher) {
        throw new HttpError(404, "VOUCHER_NOT_FOUND");
      }

      if (!isMerchantAccepted(voucher.acceptedMerchantScope, input.merchantId)) {
        throw new HttpError(403, "VOUCHER_MERCHANT_NOT_ACCEPTED");
      }

      if (voucher.providerKey !== PROVIDER_KEY_NATIVE) {
        const existingOp = await tx.voucherProviderOperation.findFirst({
          where: {
            merchantId: input.merchantId,
            voucherId: voucher.id,
            operationType: "REDEEM",
            idempotencyKey: input.idempotencyKey,
          },
        });
        if (existingOp) {
          if (existingOp.requestHash !== requestHash) {
            throw new HttpError(409, "IDEMPOTENCY_CONFLICT");
          }
          if (existingOp.state === "FAILED") {
            throw new HttpError(409, existingOp.lastErrorCode ?? "PROVIDER_OPERATION_FAILED");
          }
          return {
            done: true as const,
            result: {
              replayed: true,
              pending: existingOp.state === "PENDING" || existingOp.state === "MANUAL_REVIEW",
              voucher: mapVoucherToDto(voucher),
              operation: mapVoucherOpToDto(existingOp),
            },
          };
        }
      }

      if (voucher.state === "USED") {
        if (voucher.redeemIdempotencyKey === input.idempotencyKey) {
          if (voucher.redeemRequestHash === requestHash) {
            return {
              done: true as const,
              result: {
                replayed: true,
                pending: false,
                voucher: mapVoucherToDto(voucher),
                operation: null,
              },
            };
          }
          throw new HttpError(409, "IDEMPOTENCY_CONFLICT");
        }
        throw new HttpError(409, "VOUCHER_ALREADY_USED");
      }

      if (voucher.state === "CANCELLED") {
        throw new HttpError(409, "VOUCHER_CANCELLED");
      }
      if (voucher.state === "EXPIRED" || effectiveNow >= voucher.expiresAt) {
        throw new HttpError(409, "VOUCHER_EXPIRED");
      }

      if (voucher.providerKey === PROVIDER_KEY_NATIVE) {
        const updated = await tx.voucher.update({
          where: { id: voucher.id },
          data: {
            state: "USED",
            usedAt: effectiveNow,
            orderId: input.orderId,
            redeemIdempotencyKey: input.idempotencyKey,
            redeemRequestHash: requestHash,
          },
        });
        return {
          done: true as const,
          result: {
            replayed: false,
            pending: false,
            voucher: mapVoucherToDto(updated),
            operation: null,
          },
        };
      }

      const activeOtherOp = await tx.voucherProviderOperation.findFirst({
        where: {
          voucherId: voucher.id,
          state: { in: ["PENDING", "MANUAL_REVIEW"] },
        },
      });
      if (activeOtherOp) {
        throw new HttpError(409, "VOUCHER_OPERATION_IN_PROGRESS");
      }

      const op = await tx.voucherProviderOperation.create({
        data: {
          voucherId: voucher.id,
          merchantId: input.merchantId,
          operationType: "REDEEM",
          externalOperationId: randomUUID(),
          idempotencyKey: input.idempotencyKey,
          requestHash,
          orderId: input.orderId,
          state: "PENDING",
        },
      });

      return { done: false as const, voucher, op };
    }),
  );

  if (txResult.done) {
    return txResult.result;
  }

  const { voucher, op } = txResult;
  const provider = getVoucherProvider(voucher.providerKey);
  if (!provider) {
    const failedOp = await finalizeVoucherOpFailure(
      op.id,
      "PROVIDER_NOT_FOUND",
      `Unsupported provider: ${voucher.providerKey}`,
      effectiveNow,
    );
    return {
      replayed: false,
      pending: false,
      voucher: mapVoucherToDto(voucher),
      operation: mapVoucherOpToDto(failedOp),
    };
  }

  const claimed = await claimVoucherOpAttempt(
    op.id,
    effectiveNow,
    new Date(effectiveNow.getTime() + CLAIM_LEASE_MS),
  );
  if (!claimed) {
    const latestOp = await prisma.voucherProviderOperation.findUnique({ where: { id: op.id } });
    return {
      replayed: false,
      pending: true,
      voucher: mapVoucherToDto(voucher),
      operation: latestOp ? mapVoucherOpToDto(latestOp) : null,
    };
  }

  try {
    const res = await provider.redeem({
      operationId: op.externalOperationId,
      merchantId: input.merchantId,
      providerVoucherId: voucher.providerVoucherId,
      orderId: input.orderId,
      now: effectiveNow,
    });

    if (res.outcome === "REDEEMED") {
      return finalizeVoucherRedeemSuccessInTx(op.id, res.usedAt);
    }
    if (res.outcome === "CONFIRMED_FAILURE") {
      await finalizeVoucherOpFailure(op.id, res.errorCode, res.errorMessage, effectiveNow);
      throw new HttpError(409, res.errorCode);
    }

    const updatedOp = await markVoucherOpAmbiguous(op.id, res.errorCode, res.errorMessage);
    return {
      replayed: false,
      pending: true,
      voucher: mapVoucherToDto(voucher),
      operation: updatedOp ? mapVoucherOpToDto(updatedOp) : null,
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const msg = error instanceof Error ? error.message : "Provider redeem error";
    const updatedOp = await markVoucherOpAmbiguous(op.id, "PROVIDER_EXCEPTION", msg);
    return {
      replayed: false,
      pending: true,
      voucher: mapVoucherToDto(voucher),
      operation: updatedOp ? mapVoucherOpToDto(updatedOp) : null,
    };
  }
}

export async function cancelVoucher(
  input: CancelVoucherInput,
  hooks?: RewardEngineHooks,
): Promise<CancelVoucherResult> {
  const effectiveNow = hooks?.now ? hooks.now() : new Date();
  const requestHash = canonicalHash({
    operation: "VOUCHER_CANCEL",
    merchantId: input.merchantId,
    voucherId: input.voucherId,
    reason: input.reason,
  });

  const txResult = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const voucher = await lockVoucherForUpdate(tx, input.merchantId, {
        voucherId: input.voucherId,
      });
      if (!voucher) {
        throw new HttpError(404, "VOUCHER_NOT_FOUND");
      }

      if (input.idempotencyKey) {
        const existingOp = await tx.voucherProviderOperation.findFirst({
          where: {
            merchantId: input.merchantId,
            voucherId: voucher.id,
            operationType: "CANCEL",
            idempotencyKey: input.idempotencyKey,
          },
        });
        if (existingOp) {
          if (existingOp.requestHash !== requestHash) {
            throw new HttpError(409, "IDEMPOTENCY_CONFLICT");
          }
          if (existingOp.state === "FAILED") {
            throw new HttpError(409, existingOp.lastErrorCode ?? "PROVIDER_OPERATION_FAILED");
          }
          return {
            done: true as const,
            result: {
              replayed: true,
              pending: existingOp.state === "PENDING" || existingOp.state === "MANUAL_REVIEW",
              voucher: mapVoucherToDto(voucher),
              operation:
                voucher.providerKey === PROVIDER_KEY_NATIVE ? null : mapVoucherOpToDto(existingOp),
            },
          };
        }
      }

      if (voucher.state === "CANCELLED") {
        throw new HttpError(409, "VOUCHER_ALREADY_CANCELLED");
      }
      if (voucher.state === "USED") {
        throw new HttpError(409, "VOUCHER_ALREADY_USED");
      }
      if (voucher.state === "EXPIRED" || effectiveNow >= voucher.expiresAt) {
        throw new HttpError(409, "VOUCHER_EXPIRED");
      }

      if (voucher.providerKey === PROVIDER_KEY_NATIVE) {
        const redemption = await tx.rewardRedemption.findUnique({
          where: { id: voucher.redemptionId },
        });
        if (!redemption) throw new HttpError(404, "REDEMPTION_NOT_FOUND");

        const reward = await lockRewardForUpdate(tx, input.merchantId, redemption.rewardId);
        if (reward && reward.issuedCount > 0) {
          await tx.reward.update({
            where: { id: reward.id },
            data: { issuedCount: { decrement: 1 } },
          });
        }

        const reversal = await reversePointsInTx(
          tx,
          {
            merchantId: input.merchantId,
            customerId: voucher.customerId,
            originalLedgerId: redemption.burnLedgerId,
            source: REWARD_ENGINE_SOURCE,
            referenceId: `voucher-cancel:${voucher.id}`,
            idempotencyKey: `reward:v1:cancel:${voucher.id}`,
            reason: input.reason,
            actor: input.actor,
          },
          { now: () => effectiveNow },
        );

        const updatedVoucher = await tx.voucher.update({
          where: { id: voucher.id },
          data: {
            state: "CANCELLED",
            cancelledAt: effectiveNow,
            cancelReason: input.reason,
            cancelReverseLedgerId: reversal.ledgerId,
          },
        });

        if (input.idempotencyKey) {
          await tx.voucherProviderOperation.create({
            data: {
              voucherId: voucher.id,
              merchantId: input.merchantId,
              operationType: "CANCEL",
              externalOperationId: randomUUID(),
              idempotencyKey: input.idempotencyKey,
              requestHash,
              reason: input.reason,
              state: "COMPLETED",
              completedAt: effectiveNow,
            },
          });
        }

        return {
          done: true as const,
          result: {
            replayed: false,
            pending: false,
            voucher: mapVoucherToDto(updatedVoucher),
            operation: null,
          },
        };
      }

      const provider = getVoucherProvider(voucher.providerKey);
      if (!provider || !provider.supportsCancel) {
        throw new HttpError(409, "PROVIDER_CANCEL_UNSUPPORTED");
      }

      const activeOtherOp = await tx.voucherProviderOperation.findFirst({
        where: {
          voucherId: voucher.id,
          state: { in: ["PENDING", "MANUAL_REVIEW"] },
        },
      });
      if (activeOtherOp) {
        throw new HttpError(409, "VOUCHER_OPERATION_IN_PROGRESS");
      }

      const op = await tx.voucherProviderOperation.create({
        data: {
          voucherId: voucher.id,
          merchantId: input.merchantId,
          operationType: "CANCEL",
          externalOperationId: randomUUID(),
          idempotencyKey: input.idempotencyKey ?? null,
          requestHash,
          reason: input.reason,
          state: "PENDING",
        },
      });

      return { done: false as const, voucher, op };
    }),
  );

  if (txResult.done) {
    return txResult.result;
  }

  const { voucher, op } = txResult;
  const provider = getVoucherProvider(voucher.providerKey)!;
  const claimed = await claimVoucherOpAttempt(
    op.id,
    effectiveNow,
    new Date(effectiveNow.getTime() + CLAIM_LEASE_MS),
  );
  if (!claimed) {
    const latestOp = await prisma.voucherProviderOperation.findUnique({ where: { id: op.id } });
    return {
      replayed: false,
      pending: true,
      voucher: mapVoucherToDto(voucher),
      operation: latestOp ? mapVoucherOpToDto(latestOp) : null,
    };
  }

  try {
    const res = await provider.cancel({
      operationId: op.externalOperationId,
      merchantId: input.merchantId,
      providerVoucherId: voucher.providerVoucherId,
      reason: input.reason,
      now: effectiveNow,
    });

    if (res.outcome === "CANCELLED") {
      return finalizeVoucherCancelSuccessInTx(op.id, res.cancelledAt, input.actor);
    }
    if (res.outcome === "CONFIRMED_FAILURE") {
      await finalizeVoucherOpFailure(op.id, res.errorCode, res.errorMessage, effectiveNow);
      throw new HttpError(409, res.errorCode);
    }

    const updatedOp = await markVoucherOpAmbiguous(op.id, res.errorCode, res.errorMessage);
    return {
      replayed: false,
      pending: true,
      voucher: mapVoucherToDto(voucher),
      operation: updatedOp ? mapVoucherOpToDto(updatedOp) : null,
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const msg = error instanceof Error ? error.message : "Provider cancel error";
    const updatedOp = await markVoucherOpAmbiguous(op.id, "PROVIDER_EXCEPTION", msg);
    return {
      replayed: false,
      pending: true,
      voucher: mapVoucherToDto(voucher),
      operation: updatedOp ? mapVoucherOpToDto(updatedOp) : null,
    };
  }
}
