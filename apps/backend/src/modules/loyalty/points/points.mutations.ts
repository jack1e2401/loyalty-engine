import type { Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { assertWithinDecimal38_12 } from "./points.decimal.js";
import { computePointRequestHash } from "./points.hash.js";
import { consumeLotsFifoInTx } from "./points.lots.js";
import { lockActiveLotsFifo, mapLedgerToMutationResult } from "./points.repository.js";
import { executeWalletMutationInTx, runWalletMutation, type WalletMutationContext } from "./points.tx.js";
import type {
  AdjustPointsInput,
  BurnPointsInput,
  EarnPointsInput,
  PointActor,
  PointEngineHooks,
  PointLedgerMetadata,
  PointMutationResult,
} from "./points.types.js";

/**
 * Shared credit helper for positive point issuance (`EARN` and positive `ADJUST`).
 * Repays any existing wallet debt first and creates a `PointLot` with `remainingAmount = amount - debtApplied`.
 */
async function creditWalletWithNewLotInTx(
  ctx: WalletMutationContext,
  params: {
    merchantId: number;
    customerId: number;
    type: "EARN" | "ADJUST";
    amount: FixedDecimal;
    expiresAt: Date | null;
    source: string;
    referenceId: string;
    idempotencyKey: string;
    requestHash: string;
    actor: PointActor;
    reason?: string;
    callerMetadata?: Record<string, unknown> | null;
  },
): Promise<PointMutationResult> {
  const { tx, wallet, effectiveNow } = ctx;
  if (params.expiresAt !== null && params.expiresAt <= effectiveNow) {
    throw new HttpError(400, "INVALID_EXPIRY");
  }

  const debtBefore = FixedDecimal.max(FixedDecimal.ZERO.sub(wallet.balance), FixedDecimal.ZERO);
  const debtApplied = FixedDecimal.min(params.amount, debtBefore);
  const lotRemaining = params.amount.sub(debtApplied);
  const nextBalance = wallet.balance.add(params.amount);
  assertWithinDecimal38_12(nextBalance);

  await tx.pointWallet.update({
    where: { id: wallet.id },
    data: { balance: nextBalance.toString() },
  });

  const metadata: PointLedgerMetadata = {
    schemaVersion: 1,
    actor: params.actor,
    ...(params.reason !== undefined ? { reason: params.reason } : {}),
    expiresAt: params.expiresAt ? params.expiresAt.toISOString() : null,
    debtApplied: debtApplied.toString(),
    ...(params.callerMetadata ? { callerMetadata: params.callerMetadata } : {}),
  };

  const ledger = await tx.pointLedger.create({
    data: {
      merchantId: params.merchantId,
      walletId: wallet.id,
      type: params.type,
      amount: params.amount.toString(),
      balanceAfter: nextBalance.toString(),
      source: params.source,
      referenceId: params.referenceId,
      idempotencyKey: params.idempotencyKey,
      requestHash: params.requestHash,
      reversalOfId: null,
      metadata: metadata as unknown as Prisma.InputJsonValue,
      createdAt: effectiveNow,
    },
  });

  await tx.pointLot.create({
    data: {
      walletId: wallet.id,
      earnLedgerId: ledger.id,
      originalAmount: params.amount.toString(),
      remainingAmount: lotRemaining.toString(),
      earnedAt: effectiveNow,
      expiresAt: params.expiresAt,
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
    params.customerId,
    false,
  );
}

/**
 * Shared FIFO debit helper for `BURN` and negative `ADJUST`.
 * Rejects if wallet has insufficient available balance (never creates or increases debt).
 */
async function debitWalletFifoInTx(
  ctx: WalletMutationContext,
  params: {
    merchantId: number;
    customerId: number;
    type: "BURN" | "ADJUST";
    debitMagnitude: FixedDecimal;
    source: string;
    referenceId: string;
    idempotencyKey: string;
    requestHash: string;
    actor: PointActor;
    reason?: string;
    callerMetadata?: Record<string, unknown> | null;
  },
): Promise<PointMutationResult> {
  const { tx, wallet, effectiveNow } = ctx;
  const available = FixedDecimal.max(wallet.balance, FixedDecimal.ZERO);
  if (!available.isPositive() || params.debitMagnitude.gt(available)) {
    throw new HttpError(409, "INSUFFICIENT_POINTS");
  }

  const activeLots = await lockActiveLotsFifo(tx, wallet.id, effectiveNow);
  const { allocations, consumed } = await consumeLotsFifoInTx(tx, activeLots, params.debitMagnitude);
  if (!consumed.eq(params.debitMagnitude)) {
    throw new HttpError(500, "WALLET_LOT_INVARIANT_VIOLATION");
  }

  const delta = FixedDecimal.ZERO.sub(params.debitMagnitude);
  const nextBalance = wallet.balance.add(delta);
  assertWithinDecimal38_12(nextBalance);

  await tx.pointWallet.update({
    where: { id: wallet.id },
    data: { balance: nextBalance.toString() },
  });

  const metadata: PointLedgerMetadata = {
    schemaVersion: 1,
    actor: params.actor,
    ...(params.reason !== undefined ? { reason: params.reason } : {}),
    allocations,
    ...(params.callerMetadata ? { callerMetadata: params.callerMetadata } : {}),
  };

  const ledger = await tx.pointLedger.create({
    data: {
      merchantId: params.merchantId,
      walletId: wallet.id,
      type: params.type,
      amount: delta.toString(),
      balanceAfter: nextBalance.toString(),
      source: params.source,
      referenceId: params.referenceId,
      idempotencyKey: params.idempotencyKey,
      requestHash: params.requestHash,
      reversalOfId: null,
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
    params.customerId,
    false,
  );
}

function buildEarnTxParams(input: EarnPointsInput, hooks?: PointEngineHooks) {
  if (!input.amount.isPositive()) {
    throw new HttpError(400, "INVALID_POINT_AMOUNT");
  }

  const requestHash = computePointRequestHash({
    operation: "EARN",
    customerId: input.customerId,
    amount: input.amount.toString(),
    expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
    source: input.source,
    referenceId: input.referenceId,
  });

  return {
    merchantId: input.merchantId,
    customerId: input.customerId,
    idempotencyKey: input.idempotencyKey,
    requestHash,
    createWalletIfMissing: true,
    hooks,
    execute: (ctx: WalletMutationContext) =>
      creditWalletWithNewLotInTx(ctx, {
        merchantId: input.merchantId,
        customerId: input.customerId,
        type: "EARN",
        amount: input.amount,
        expiresAt: input.expiresAt,
        source: input.source,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        requestHash,
        actor: input.actor,
        callerMetadata: input.callerMetadata,
      }),
  };
}

export async function earnPointsInTx(
  tx: Prisma.TransactionClient,
  input: EarnPointsInput,
  hooks?: PointEngineHooks,
): Promise<PointMutationResult> {
  return executeWalletMutationInTx(tx, buildEarnTxParams(input, hooks));
}

export async function earnPoints(
  input: EarnPointsInput,
  hooks?: PointEngineHooks,
): Promise<PointMutationResult> {
  return runWalletMutation(buildEarnTxParams(input, hooks));
}

function buildBurnTxParams(input: BurnPointsInput, hooks?: PointEngineHooks) {
  if (!input.amount.isPositive()) {
    throw new HttpError(400, "INVALID_POINT_AMOUNT");
  }

  const requestHash = computePointRequestHash({
    operation: "BURN",
    customerId: input.customerId,
    amount: input.amount.toString(),
    source: input.source,
    referenceId: input.referenceId,
  });

  return {
    merchantId: input.merchantId,
    customerId: input.customerId,
    idempotencyKey: input.idempotencyKey,
    requestHash,
    createWalletIfMissing: false,
    missingWalletError: new HttpError(409, "INSUFFICIENT_POINTS"),
    hooks,
    execute: (ctx: WalletMutationContext) =>
      debitWalletFifoInTx(ctx, {
        merchantId: input.merchantId,
        customerId: input.customerId,
        type: "BURN",
        debitMagnitude: input.amount,
        source: input.source,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        requestHash,
        actor: input.actor,
        callerMetadata: input.callerMetadata,
      }),
  };
}

export async function burnPointsInTx(
  tx: Prisma.TransactionClient,
  input: BurnPointsInput,
  hooks?: PointEngineHooks,
): Promise<PointMutationResult> {
  return executeWalletMutationInTx(tx, buildBurnTxParams(input, hooks));
}

export async function burnPoints(
  input: BurnPointsInput,
  hooks?: PointEngineHooks,
): Promise<PointMutationResult> {
  return runWalletMutation(buildBurnTxParams(input, hooks));
}

export async function adjustPoints(
  input: AdjustPointsInput,
  hooks?: PointEngineHooks,
): Promise<PointMutationResult> {
  if (input.amount.isZero()) {
    throw new HttpError(400, "INVALID_POINT_AMOUNT");
  }

  const isPositive = input.amount.isPositive();
  const requestHash = computePointRequestHash({
    operation: "ADJUST",
    customerId: input.customerId,
    amount: input.amount.toString(),
    expiresAt:
      input.expiresAtSource === "EXPLICIT"
        ? input.expiresAt
          ? input.expiresAt.toISOString()
          : null
        : null,
    expiresAtSource: input.expiresAtSource,
    source: input.source,
    referenceId: input.referenceId,
    reason: input.reason,
    actor: { type: input.actor.type, id: input.actor.id },
  });

  return runWalletMutation({
    merchantId: input.merchantId,
    customerId: input.customerId,
    idempotencyKey: input.idempotencyKey,
    requestHash,
    createWalletIfMissing: isPositive,
    missingWalletError: new HttpError(409, "INSUFFICIENT_POINTS"),
    hooks,
    execute: (ctx) => {
      if (isPositive) {
        return creditWalletWithNewLotInTx(ctx, {
          merchantId: input.merchantId,
          customerId: input.customerId,
          type: "ADJUST",
          amount: input.amount,
          expiresAt: input.expiresAt,
          source: input.source,
          referenceId: input.referenceId,
          idempotencyKey: input.idempotencyKey,
          requestHash,
          actor: input.actor,
          reason: input.reason,
        });
      }
      return debitWalletFifoInTx(ctx, {
        merchantId: input.merchantId,
        customerId: input.customerId,
        type: "ADJUST",
        debitMagnitude: FixedDecimal.ZERO.sub(input.amount),
        source: input.source,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        requestHash,
        actor: input.actor,
        reason: input.reason,
      });
    },
  });
}
