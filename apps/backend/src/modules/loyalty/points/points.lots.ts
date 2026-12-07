import { Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { assertWithinDecimal38_12, dbDecimalToFixed } from "./points.decimal.js";
import { computePointRequestHash } from "./points.hash.js";
import {
  lockExpiredLotsForWallet,
  type LockedLot,
  type LockedWallet,
} from "./points.repository.js";
import type { PointAllocationItem, PointLedgerMetadata } from "./points.types.js";

/**
 * Shared expiration guard: sweeps all expired nonzero lots for an already-locked wallet.
 * Updates `PointWallet.balance` once at the end if any lot was swept while recording exact
 * `balanceAfter` on each `EXPIRE` ledger row.
 */
export async function sweepExpiredLotsInTx(
  tx: Prisma.TransactionClient,
  wallet: LockedWallet,
  effectiveNow: Date,
): Promise<{ balance: FixedDecimal; sweptCount: number; sweptAmount: FixedDecimal }> {
  const expiredLots = await lockExpiredLotsForWallet(tx, wallet.id, effectiveNow);

  let currentBalance = wallet.balance;
  let sweptCount = 0;
  let sweptAmount = FixedDecimal.ZERO;

  for (const lot of expiredLots) {
    if (!lot.remainingAmount.isPositive()) continue;

    const delta = FixedDecimal.ZERO.sub(lot.remainingAmount);
    const nextBalance = currentBalance.add(delta);
    assertWithinDecimal38_12(nextBalance);

    const expireKey = `system:lot-${lot.id}:expire`;
    const requestHash = computePointRequestHash({
      operation: "EXPIRE",
      customerId: wallet.customerId,
      amount: delta.toString(),
      source: "system",
      referenceId: `lot-${lot.id}`,
      lotId: lot.id,
    });

    await tx.pointLot.update({
      where: { id: lot.id },
      data: { remainingAmount: "0" },
    });

    const metadata: PointLedgerMetadata = {
      schemaVersion: 1,
      actor: { type: "SYSTEM", id: null },
      expiredLotId: lot.id,
      expiredAmount: lot.remainingAmount.toString(),
    };

    await tx.pointLedger.create({
      data: {
        merchantId: wallet.merchantId,
        walletId: wallet.id,
        type: "EXPIRE",
        amount: delta.toString(),
        balanceAfter: nextBalance.toString(),
        source: "system",
        referenceId: `lot-${lot.id}`,
        idempotencyKey: expireKey,
        requestHash,
        reversalOfId: null,
        metadata: metadata as unknown as Prisma.InputJsonValue,
        createdAt: effectiveNow,
      },
    });

    currentBalance = nextBalance;
    sweptCount += 1;
    sweptAmount = sweptAmount.add(lot.remainingAmount);
  }

  if (sweptCount > 0) {
    await tx.pointWallet.update({
      where: { id: wallet.id },
      data: { balance: currentBalance.toString() },
    });
  }

  wallet.balance = currentBalance;
  return { balance: currentBalance, sweptCount, sweptAmount };
}

/**
 * Consumes `amountToConsume` from `lots` in strict FIFO order (`earnedAt ASC, id ASC`).
 */
export async function consumeLotsFifoInTx(
  tx: Prisma.TransactionClient,
  lots: LockedLot[],
  amountToConsume: FixedDecimal,
): Promise<{ allocations: PointAllocationItem[]; consumed: FixedDecimal }> {
  let remainingToTake = amountToConsume;
  const allocations: PointAllocationItem[] = [];
  let consumed = FixedDecimal.ZERO;

  for (const lot of lots) {
    if (!remainingToTake.isPositive()) break;
    if (!lot.remainingAmount.isPositive()) continue;

    const take = FixedDecimal.min(lot.remainingAmount, remainingToTake);
    const nextLotRemaining = lot.remainingAmount.sub(take);

    await tx.pointLot.update({
      where: { id: lot.id },
      data: { remainingAmount: nextLotRemaining.toString() },
    });

    lot.remainingAmount = nextLotRemaining;
    allocations.push({ lotId: lot.id, amount: take.toString() });
    consumed = consumed.add(take);
    remainingToTake = remainingToTake.sub(take);
  }

  return { allocations, consumed };
}

export function parseServerAllocations(metadata: PointLedgerMetadata): PointAllocationItem[] {
  const raw = metadata?.allocations;
  if (!Array.isArray(raw)) {
    throw new HttpError(500, "CORRUPT_LEDGER_ALLOCATIONS");
  }
  const result: PointAllocationItem[] = [];
  for (const item of raw) {
    if (
      typeof item !== "object" ||
      item === null ||
      typeof item.lotId !== "number" ||
      !Number.isSafeInteger(item.lotId) ||
      typeof item.amount !== "string"
    ) {
      throw new HttpError(500, "CORRUPT_LEDGER_ALLOCATIONS");
    }
    const amt = dbDecimalToFixed(item.amount);
    if (!amt.isPositive()) {
      throw new HttpError(500, "CORRUPT_LEDGER_ALLOCATIONS");
    }
    result.push({ lotId: item.lotId, amount: amt.toString() });
  }
  return result;
}
