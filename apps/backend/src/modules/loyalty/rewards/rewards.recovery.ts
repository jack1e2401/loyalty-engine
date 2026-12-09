import { prisma } from "../../../lib/prisma.js";
import type { PointActor } from "../points/points.types.js";
import {
  finalizeRedemptionFailureInTx,
  finalizeRedemptionSuccessInTx,
  markRedemptionAmbiguous,
} from "./rewards.exchange.js";
import { getVoucherProvider } from "./rewards.provider.js";
import { claimRedemptionAttempt, claimVoucherOpAttempt } from "./rewards.repository.js";
import {
  CLAIM_LEASE_MS,
  MAX_PROVIDER_ATTEMPTS,
  type RecoveryBatchResult,
  type RewardEngineHooks,
} from "./rewards.types.js";
import {
  finalizeVoucherCancelSuccessInTx,
  finalizeVoucherOpFailure,
  finalizeVoucherRedeemSuccessInTx,
  markVoucherOpAmbiguous,
} from "./rewards.vouchers.js";

const SYSTEM_RECOVERY_ACTOR: PointActor = {
  type: "SYSTEM",
  id: null,
  label: "provider-recovery-worker",
};

export async function recoverPendingProviderOperationsBatch(
  batchSize = 50,
  hooks?: RewardEngineHooks,
  merchantIdFilter?: number,
): Promise<RecoveryBatchResult> {
  const now = hooks?.now ? hooks.now() : new Date();
  const leaseUntil = new Date(now.getTime() + CLAIM_LEASE_MS);

  const summary: RecoveryBatchResult = {
    redemptionsScanned: 0,
    redemptionsResolved: 0,
    redemptionsManualReview: 0,
    voucherOpsScanned: 0,
    voucherOpsResolved: 0,
    voucherOpsManualReview: 0,
  };

  const pendingRedemptions = await prisma.rewardRedemption.findMany({
    where: {
      state: "PENDING",
      ...(merchantIdFilter !== undefined ? { merchantId: merchantIdFilter } : {}),
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: batchSize,
  });

  for (const item of pendingRedemptions) {
    summary.redemptionsScanned += 1;

    if (item.attemptCount >= MAX_PROVIDER_ATTEMPTS) {
      await prisma.rewardRedemption.updateMany({
        where: { id: item.id, state: "PENDING" },
        data: { state: "MANUAL_REVIEW", leaseUntil: null },
      });
      summary.redemptionsManualReview += 1;
      continue;
    }

    const claimed = await claimRedemptionAttempt(item.id, now, leaseUntil);
    if (!claimed) continue;

    const provider = getVoucherProvider(item.providerKey);
    if (!provider) {
      await finalizeRedemptionFailureInTx(
        item.id,
        "PROVIDER_NOT_FOUND",
        `Unsupported provider: ${item.providerKey}`,
        SYSTEM_RECOVERY_ACTOR,
        now,
      );
      summary.redemptionsResolved += 1;
      continue;
    }

    try {
      const status = await provider.getIssueStatus(item.externalOperationId);
      if (status.status === "ISSUED") {
        await finalizeRedemptionSuccessInTx(item.id, status, now);
        summary.redemptionsResolved += 1;
      } else if (status.status === "FAILED") {
        await finalizeRedemptionFailureInTx(
          item.id,
          status.errorCode,
          status.errorMessage,
          SYSTEM_RECOVERY_ACTOR,
          now,
        );
        summary.redemptionsResolved += 1;
      } else if (status.status === "NOT_FOUND") {
        const retryRes = await provider.issue({
          operationId: item.externalOperationId,
          merchantId: item.merchantId,
          customerId: item.customerId,
          externalOfferId: item.externalOfferId ?? "",
          validityDays: item.validityDaysSnapshot,
          now,
        });
        if (retryRes.outcome === "ISSUED") {
          await finalizeRedemptionSuccessInTx(item.id, retryRes, now);
          summary.redemptionsResolved += 1;
        } else if (retryRes.outcome === "CONFIRMED_FAILURE") {
          await finalizeRedemptionFailureInTx(
            item.id,
            retryRes.errorCode,
            retryRes.errorMessage,
            SYSTEM_RECOVERY_ACTOR,
            now,
          );
          summary.redemptionsResolved += 1;
        } else {
          const updated = await markRedemptionAmbiguous(
            item.id,
            retryRes.errorCode,
            retryRes.errorMessage,
          );
          if (updated.state === "MANUAL_REVIEW") {
            summary.redemptionsManualReview += 1;
          }
        }
      } else {
        const updated = await markRedemptionAmbiguous(item.id, status.errorCode, status.errorMessage);
        if (updated.state === "MANUAL_REVIEW") {
          summary.redemptionsManualReview += 1;
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Provider recovery error";
      const updated = await markRedemptionAmbiguous(item.id, "PROVIDER_EXCEPTION", msg);
      if (updated.state === "MANUAL_REVIEW") {
        summary.redemptionsManualReview += 1;
      }
    }
  }

  const pendingOps = await prisma.voucherProviderOperation.findMany({
    where: {
      state: "PENDING",
      ...(merchantIdFilter !== undefined ? { merchantId: merchantIdFilter } : {}),
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    include: { voucher: true },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: batchSize,
  });

  for (const op of pendingOps) {
    summary.voucherOpsScanned += 1;

    if (op.attemptCount >= MAX_PROVIDER_ATTEMPTS) {
      await prisma.voucherProviderOperation.updateMany({
        where: { id: op.id, state: "PENDING" },
        data: { state: "MANUAL_REVIEW", leaseUntil: null },
      });
      summary.voucherOpsManualReview += 1;
      continue;
    }

    const claimed = await claimVoucherOpAttempt(op.id, now, leaseUntil);
    if (!claimed) continue;

    const provider = getVoucherProvider(op.voucher.providerKey);
    if (!provider) {
      await finalizeVoucherOpFailure(
        op.id,
        "PROVIDER_NOT_FOUND",
        `Unsupported provider: ${op.voucher.providerKey}`,
        now,
      );
      summary.voucherOpsResolved += 1;
      continue;
    }

    try {
      if (op.operationType === "REDEEM") {
        const status = await provider.getRedeemStatus(op.externalOperationId);
        if (status.status === "REDEEMED") {
          await finalizeVoucherRedeemSuccessInTx(op.id, status.usedAt);
          summary.voucherOpsResolved += 1;
        } else if (status.status === "FAILED") {
          await finalizeVoucherOpFailure(op.id, status.errorCode, status.errorMessage, now);
          summary.voucherOpsResolved += 1;
        } else if (status.status === "NOT_FOUND") {
          const retryRes = await provider.redeem({
            operationId: op.externalOperationId,
            merchantId: op.merchantId,
            providerVoucherId: op.voucher.providerVoucherId,
            orderId: op.orderId ?? "",
            now,
          });
          if (retryRes.outcome === "REDEEMED") {
            await finalizeVoucherRedeemSuccessInTx(op.id, retryRes.usedAt);
            summary.voucherOpsResolved += 1;
          } else if (retryRes.outcome === "CONFIRMED_FAILURE") {
            await finalizeVoucherOpFailure(op.id, retryRes.errorCode, retryRes.errorMessage, now);
            summary.voucherOpsResolved += 1;
          } else {
            const updated = await markVoucherOpAmbiguous(
              op.id,
              retryRes.errorCode,
              retryRes.errorMessage,
            );
            if (updated?.state === "MANUAL_REVIEW") summary.voucherOpsManualReview += 1;
          }
        } else {
          const updated = await markVoucherOpAmbiguous(op.id, status.errorCode, status.errorMessage);
          if (updated?.state === "MANUAL_REVIEW") summary.voucherOpsManualReview += 1;
        }
      } else {
        const status = await provider.getCancelStatus(op.externalOperationId);
        if (status.status === "CANCELLED") {
          await finalizeVoucherCancelSuccessInTx(op.id, status.cancelledAt, SYSTEM_RECOVERY_ACTOR);
          summary.voucherOpsResolved += 1;
        } else if (status.status === "FAILED") {
          await finalizeVoucherOpFailure(op.id, status.errorCode, status.errorMessage, now);
          summary.voucherOpsResolved += 1;
        } else if (status.status === "NOT_FOUND") {
          const retryRes = await provider.cancel({
            operationId: op.externalOperationId,
            merchantId: op.merchantId,
            providerVoucherId: op.voucher.providerVoucherId,
            reason: op.reason ?? "Recovery cancel",
            now,
          });
          if (retryRes.outcome === "CANCELLED") {
            await finalizeVoucherCancelSuccessInTx(op.id, retryRes.cancelledAt, SYSTEM_RECOVERY_ACTOR);
            summary.voucherOpsResolved += 1;
          } else if (retryRes.outcome === "CONFIRMED_FAILURE") {
            await finalizeVoucherOpFailure(op.id, retryRes.errorCode, retryRes.errorMessage, now);
            summary.voucherOpsResolved += 1;
          } else {
            const updated = await markVoucherOpAmbiguous(
              op.id,
              retryRes.errorCode,
              retryRes.errorMessage,
            );
            if (updated?.state === "MANUAL_REVIEW") summary.voucherOpsManualReview += 1;
          }
        } else {
          const updated = await markVoucherOpAmbiguous(op.id, status.errorCode, status.errorMessage);
          if (updated?.state === "MANUAL_REVIEW") summary.voucherOpsManualReview += 1;
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Provider recovery error";
      const updated = await markVoucherOpAmbiguous(op.id, "PROVIDER_EXCEPTION", msg);
      if (updated?.state === "MANUAL_REVIEW") summary.voucherOpsManualReview += 1;
    }
  }

  return summary;
}
