import type { Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { assertWithinDecimal38_12, dbDecimalToFixed } from "./points.decimal.js";
import { computePointRequestHash } from "./points.hash.js";
import { consumeLotsFifoInTx, parseServerAllocations } from "./points.lots.js";
import {
  findActualExpiredAmountForLot,
  findLedgerByIdLocked,
  findReversalOfLedgerLocked,
  lockActiveLotsFifo,
  lockLotByEarnLedgerId,
  lockLotsByIds,
  mapLedgerToMutationResult,
  type LockedLedgerRow,
  type LockedLot,
} from "./points.repository.js";
import { executeWalletMutationInTx, runWalletMutation, type WalletMutationContext } from "./points.tx.js";
import {
  RESERVED_DOMAIN_SOURCES,
  type PointAllocationItem,
  type PointDebtAllocationItem,
  type PointEngineHooks,
  type PointLedgerMetadata,
  type PointMutationResult,
  type ReversePointsInput,
} from "./points.types.js";

async function reverseEarnInTx(
  ctx: WalletMutationContext,
  input: ReversePointsInput,
  original: LockedLedgerRow,
  requestHash: string,
): Promise<PointMutationResult> {
  const { tx, wallet, effectiveNow } = ctx;
  const originalEarnAmount = original.amount;
  if (!originalEarnAmount.isPositive()) {
    throw new HttpError(500, "WALLET_LOT_INVARIANT_VIOLATION");
  }

  const originalLot = await lockLotByEarnLedgerId(tx, wallet.id, original.id);
  if (!originalLot) {
    throw new HttpError(500, "EARN_LOT_NOT_FOUND");
  }

  const actualExpired = await findActualExpiredAmountForLot(
    tx,
    input.merchantId,
    wallet.id,
    originalLot.id,
  );
  if (actualExpired.isNegative() || actualExpired.gt(originalEarnAmount)) {
    throw new HttpError(500, "WALLET_LOT_INVARIANT_VIOLATION");
  }

  const clawback = originalEarnAmount.sub(actualExpired);
  let remainingToClawback = clawback;
  const allocations: PointAllocationItem[] = [];

  if (remainingToClawback.isPositive() && originalLot.remainingAmount.isPositive()) {
    const takeFromOrigin = FixedDecimal.min(originalLot.remainingAmount, remainingToClawback);
    const nextOriginRemaining = originalLot.remainingAmount.sub(takeFromOrigin);
    await tx.pointLot.update({
      where: { id: originalLot.id },
      data: { remainingAmount: nextOriginRemaining.toString() },
    });
    allocations.push({ lotId: originalLot.id, amount: takeFromOrigin.toString() });
    remainingToClawback = remainingToClawback.sub(takeFromOrigin);
  }

  if (remainingToClawback.isPositive()) {
    const otherLots = (await lockActiveLotsFifo(tx, wallet.id, effectiveNow)).filter(
      (lot) => lot.id !== originalLot.id,
    );
    const { allocations: otherAllocs } = await consumeLotsFifoInTx(
      tx,
      otherLots,
      remainingToClawback,
    );
    allocations.push(...otherAllocs);
  }

  const delta = FixedDecimal.ZERO.sub(clawback);
  const debtBefore = FixedDecimal.max(FixedDecimal.ZERO.sub(wallet.balance), FixedDecimal.ZERO);
  const nextBalance = wallet.balance.add(delta);
  assertWithinDecimal38_12(nextBalance);
  const debtAfter = FixedDecimal.max(FixedDecimal.ZERO.sub(nextBalance), FixedDecimal.ZERO);
  const debtCreated = debtAfter.sub(debtBefore);

  await tx.pointWallet.update({
    where: { id: wallet.id },
    data: { balance: nextBalance.toString() },
  });

  const metadata: PointLedgerMetadata = {
    schemaVersion: 1,
    actor: input.actor,
    reason: input.reason,
    requestedAmount: originalEarnAmount.toString(),
    actualAmount: clawback.toString(),
    expiredExcluded: actualExpired.toString(),
    debtCreated: debtCreated.toString(),
    allocations,
  };

  const ledger = await tx.pointLedger.create({
    data: {
      merchantId: input.merchantId,
      walletId: wallet.id,
      type: "REVERSE",
      amount: delta.toString(),
      balanceAfter: nextBalance.toString(),
      source: input.source,
      referenceId: input.referenceId,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      reversalOfId: original.id,
      metadata: metadata as unknown as Prisma.InputJsonValue,
      createdAt: effectiveNow,
    },
  });

  return mapLedgerToMutationResult(
    {
      id: ledger.id,
      walletId: ledger.walletId,
      type: ledger.type,
      amount: ledger.amount,
      balanceAfter: ledger.balanceAfter,
      source: ledger.source,
      referenceId: ledger.referenceId,
      idempotencyKey: ledger.idempotencyKey,
      reversalOfId: ledger.reversalOfId,
      metadata,
      createdAt: ledger.createdAt,
    },
    input.customerId,
    false,
  );
}

async function reverseBurnInTx(
  ctx: WalletMutationContext,
  input: ReversePointsInput,
  original: LockedLedgerRow,
  requestHash: string,
): Promise<PointMutationResult> {
  const { tx, wallet, effectiveNow } = ctx;
  const requestedAmount = FixedDecimal.ZERO.sub(original.amount);
  if (!requestedAmount.isPositive()) {
    throw new HttpError(500, "WALLET_LOT_INVARIANT_VIOLATION");
  }

  const originalAllocations = parseServerAllocations(original.metadata);
  let allocSum = FixedDecimal.ZERO;
  for (const alloc of originalAllocations) {
    allocSum = allocSum.add(dbDecimalToFixed(alloc.amount));
  }
  if (!allocSum.eq(requestedAmount)) {
    throw new HttpError(500, "CORRUPT_LEDGER_ALLOCATIONS");
  }

  const lockedLotsById = await lockLotsByIds(
    tx,
    wallet.id,
    originalAllocations.map((a) => a.lotId),
  );

  let expiredExcluded = FixedDecimal.ZERO;
  let eligibleTotal = FixedDecimal.ZERO;
  const eligibleEntries: Array<{ lot: LockedLot; amount: FixedDecimal }> = [];

  for (const alloc of originalAllocations) {
    const allocAmount = dbDecimalToFixed(alloc.amount);
    const lot = lockedLotsById.get(alloc.lotId);
    if (!lot) {
      throw new HttpError(500, "ALLOCATION_LOT_NOT_FOUND");
    }

    const isExpired = lot.expiresAt !== null && lot.expiresAt <= effectiveNow;
    if (isExpired) {
      expiredExcluded = expiredExcluded.add(allocAmount);
      continue;
    }

    eligibleTotal = eligibleTotal.add(allocAmount);
    eligibleEntries.push({ lot, amount: allocAmount });
  }

  const debtBefore = FixedDecimal.max(FixedDecimal.ZERO.sub(wallet.balance), FixedDecimal.ZERO);
  let remainingDebt = debtBefore;
  let totalDebtApplied = FixedDecimal.ZERO;
  const restoredAllocations: PointAllocationItem[] = [];
  const debtRepaymentAllocations: PointDebtAllocationItem[] = [];

  for (const entry of eligibleEntries) {
    const payDebt = FixedDecimal.min(entry.amount, remainingDebt);
    const restoreAmount = entry.amount.sub(payDebt);
    remainingDebt = remainingDebt.sub(payDebt);
    totalDebtApplied = totalDebtApplied.add(payDebt);

    if (restoreAmount.isPositive()) {
      const nextRemaining = entry.lot.remainingAmount.add(restoreAmount);
      if (nextRemaining.gt(entry.lot.originalAmount)) {
        throw new HttpError(500, "LOT_RESTORE_EXCEEDS_ORIGINAL");
      }
      await tx.pointLot.update({
        where: { id: entry.lot.id },
        data: { remainingAmount: nextRemaining.toString() },
      });
      entry.lot.remainingAmount = nextRemaining;
      restoredAllocations.push({ lotId: entry.lot.id, amount: restoreAmount.toString() });
    }

    debtRepaymentAllocations.push({
      lotId: entry.lot.id,
      debtApplied: payDebt.toString(),
      restored: restoreAmount.toString(),
    });
  }

  const nextBalance = wallet.balance.add(eligibleTotal);
  assertWithinDecimal38_12(nextBalance);

  await tx.pointWallet.update({
    where: { id: wallet.id },
    data: { balance: nextBalance.toString() },
  });

  const metadata: PointLedgerMetadata = {
    schemaVersion: 1,
    actor: input.actor,
    reason: input.reason,
    requestedAmount: requestedAmount.toString(),
    actualAmount: eligibleTotal.toString(),
    expiredExcluded: expiredExcluded.toString(),
    debtApplied: totalDebtApplied.toString(),
    allocations: restoredAllocations,
    debtRepaymentAllocations,
  };

  const ledger = await tx.pointLedger.create({
    data: {
      merchantId: input.merchantId,
      walletId: wallet.id,
      type: "REVERSE",
      amount: eligibleTotal.toString(),
      balanceAfter: nextBalance.toString(),
      source: input.source,
      referenceId: input.referenceId,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      reversalOfId: original.id,
      metadata: metadata as unknown as Prisma.InputJsonValue,
      createdAt: effectiveNow,
    },
  });

  return mapLedgerToMutationResult(
    {
      id: ledger.id,
      walletId: ledger.walletId,
      type: ledger.type,
      amount: ledger.amount,
      balanceAfter: ledger.balanceAfter,
      source: ledger.source,
      referenceId: ledger.referenceId,
      idempotencyKey: ledger.idempotencyKey,
      reversalOfId: ledger.reversalOfId,
      metadata,
      createdAt: ledger.createdAt,
    },
    input.customerId,
    false,
  );
}

function buildReverseTxParams(
  input: ReversePointsInput,
  hooks?: PointEngineHooks,
  options?: { rejectDomainOwnedOriginal?: boolean },
) {
  const requestHash = computePointRequestHash({
    operation: "REVERSE",
    customerId: input.customerId,
    originalLedgerId: input.originalLedgerId,
    source: input.source,
    referenceId: input.referenceId,
    reason: input.reason,
  });

  return {
    merchantId: input.merchantId,
    customerId: input.customerId,
    idempotencyKey: input.idempotencyKey,
    requestHash,
    createWalletIfMissing: false,
    missingWalletError: new HttpError(404, "LEDGER_NOT_FOUND"),
    reversalOfId: input.originalLedgerId,
    hooks,
    execute: async (ctx: WalletMutationContext) => {
      const original = await findLedgerByIdLocked(
        ctx.tx,
        input.merchantId,
        ctx.wallet.id,
        input.originalLedgerId,
      );
      if (!original) {
        throw new HttpError(404, "LEDGER_NOT_FOUND");
      }

      if (
        options?.rejectDomainOwnedOriginal &&
        RESERVED_DOMAIN_SOURCES.has(original.source.trim().toUpperCase())
      ) {
        throw new HttpError(409, "DOMAIN_OWNED_LEDGER", false);
      }

      const existingReversal = await findReversalOfLedgerLocked(ctx.tx, original.id);
      if (existingReversal) {
        throw new HttpError(409, "ALREADY_REVERSED");
      }

      if (original.type === "EARN") {
        return reverseEarnInTx(ctx, input, original, requestHash);
      }
      if (original.type === "BURN") {
        return reverseBurnInTx(ctx, input, original, requestHash);
      }
      throw new HttpError(400, "REVERSAL_NOT_SUPPORTED");
    },
  };
}

export async function reversePointsInTx(
  tx: Prisma.TransactionClient,
  input: ReversePointsInput,
  hooks?: PointEngineHooks,
): Promise<PointMutationResult> {
  return executeWalletMutationInTx(tx, buildReverseTxParams(input, hooks, { rejectDomainOwnedOriginal: false }));
}

export const reversePointLedgerInTx = reversePointsInTx;

export async function reversePoints(
  input: ReversePointsInput,
  hooks?: PointEngineHooks,
): Promise<PointMutationResult> {
  return runWalletMutation(buildReverseTxParams(input, hooks, { rejectDomainOwnedOriginal: true }));
}
