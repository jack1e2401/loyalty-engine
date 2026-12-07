import type { Prisma } from "../../../generated/prisma/client.js";
import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";
import { getUniqueConstraintTarget } from "../../../lib/request-params.js";
import { sweepExpiredLotsInTx } from "./points.lots.js";
import {
  findLedgerByIdempotencyKeyLocked,
  lockWalletForUpdate,
  mapLedgerToMutationResult,
  type LockedWallet,
} from "./points.repository.js";
import type {
  PointEngineHooks,
  PointLedgerMetadata,
  PointMutationResult,
} from "./points.types.js";

const DEFAULT_MAX_RETRIES = 5;
const TX_MAX_WAIT_MS = 10_000;
const TX_TIMEOUT_MS = 15_000;

export interface WalletMutationContext {
  tx: Prisma.TransactionClient;
  wallet: LockedWallet;
  effectiveNow: Date;
}

export function isRetryableDbConcurrencyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const err = error as Record<string, unknown>;
  if (err.code === "P2034") return true;
  if (err.errno === 1213 || err.errno === 1205) return true;

  const meta = typeof err.meta === "object" && err.meta !== null ? (err.meta as Record<string, unknown>) : null;
  const adapterError =
    meta && typeof meta.driverAdapterError === "object" && meta.driverAdapterError !== null
      ? (meta.driverAdapterError as Record<string, unknown>)
      : null;
  const cause =
    adapterError && typeof adapterError.cause === "object" && adapterError.cause !== null
      ? (adapterError.cause as Record<string, unknown>)
      : null;

  if (cause?.errno === 1213 || cause?.errno === 1205 || cause?.sqlState === "40001") {
    return true;
  }
  const msg = typeof err.message === "string" ? err.message : "";
  return msg.includes("Deadlock found") || msg.includes("Lock wait timeout exceeded");
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export async function assertCustomerInMerchant(merchantId: number, customerId: number): Promise<void> {
  const customer = await prisma.customer.findFirst({
    where: { id: customerId, merchantId },
    select: { id: true },
  });
  if (!customer) {
    throw new HttpError(404, "CUSTOMER_NOT_FOUND");
  }
}

export function delayWithJitter(attempt: number): Promise<void> {
  const ms = attempt * 15 + Math.floor(Math.random() * 15);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface WalletMutationTxParams {
  merchantId: number;
  customerId: number;
  idempotencyKey: string;
  requestHash: string;
  createWalletIfMissing: boolean;
  missingWalletError?: HttpError;
  hooks?: PointEngineHooks;
  execute: (ctx: WalletMutationContext) => Promise<PointMutationResult>;
}

/**
 * Executes a single wallet mutation inside an already-open Prisma transaction.
 * Does not catch concurrency/unique errors so an outer transaction can roll back and retry.
 */
export async function executeWalletMutationInTx(
  tx: Prisma.TransactionClient,
  params: WalletMutationTxParams,
): Promise<PointMutationResult> {
  const wallet = await lockWalletForUpdate(
    tx,
    params.merchantId,
    params.customerId,
    params.createWalletIfMissing,
  );

  const existing = await findLedgerByIdempotencyKeyLocked(
    tx,
    params.merchantId,
    params.idempotencyKey,
  );
  if (existing) {
    const sameWallet = wallet !== null && existing.walletId === wallet.id;
    if (existing.requestHash === params.requestHash && sameWallet) {
      return mapLedgerToMutationResult(existing, params.customerId, true);
    }
    throw new HttpError(409, "IDEMPOTENCY_CONFLICT");
  }

  if (!wallet) {
    throw params.missingWalletError ?? new HttpError(409, "INSUFFICIENT_POINTS");
  }

  const effectiveNow = params.hooks?.now ? params.hooks.now() : new Date();
  await sweepExpiredLotsInTx(tx, wallet, effectiveNow);

  const mutationResult = await params.execute({ tx, wallet, effectiveNow });

  if (params.hooks?.afterMutationWrites) {
    await params.hooks.afterMutationWrites();
  }
  return mutationResult;
}

/**
 * Shared mutation runner with:
 * - Pre-transaction customer ownership check (avoiding premature REPEATABLE READ snapshot)
 * - Bounded deadlock / lock-wait retry
 * - Safe first-wallet creation race handling
 * - Post-rollback idempotency / reversal uniqueness conflict resolution via DB verification
 */
export async function runWalletMutation(params: {
  merchantId: number;
  customerId: number;
  idempotencyKey: string;
  requestHash: string;
  createWalletIfMissing: boolean;
  missingWalletError?: HttpError;
  reversalOfId?: number;
  maxAttempts?: number;
  hooks?: PointEngineHooks;
  execute: (ctx: WalletMutationContext) => Promise<PointMutationResult>;
}): Promise<PointMutationResult> {
  const maxAttempts = params.maxAttempts ?? DEFAULT_MAX_RETRIES;
  await assertCustomerInMerchant(params.merchantId, params.customerId);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await prisma.$transaction(
        (tx) => executeWalletMutationInTx(tx, params),
        { maxWait: TX_MAX_WAIT_MS, timeout: TX_TIMEOUT_MS },
      );
    } catch (error) {
      if (error instanceof HttpError) throw error;

      if (isUniqueConstraintError(error)) {
        // 1. Check committed winner on (merchantId, idempotencyKey).
        const winner = await prisma.pointLedger.findUnique({
          where: {
            merchantId_idempotencyKey: {
              merchantId: params.merchantId,
              idempotencyKey: params.idempotencyKey,
            },
          },
          include: { wallet: { select: { customerId: true } } },
        });
        if (winner) {
          if (
            winner.requestHash === params.requestHash &&
            winner.wallet.customerId === params.customerId
          ) {
            return mapLedgerToMutationResult(
              {
                id: winner.id,
                walletId: winner.walletId,
                type: winner.type,
                amount: winner.amount,
                balanceAfter: winner.balanceAfter,
                source: winner.source,
                referenceId: winner.referenceId,
                idempotencyKey: winner.idempotencyKey,
                reversalOfId: winner.reversalOfId,
                metadata: winner.metadata as unknown as PointLedgerMetadata,
                createdAt: winner.createdAt,
              },
              params.customerId,
              true,
            );
          }
          throw new HttpError(409, "IDEMPOTENCY_CONFLICT");
        }

        // 2. Fallback DB check for concurrent reversal collision (not reliant on adapter target string).
        const target = (getUniqueConstraintTarget(error) ?? "").toLowerCase();
        if (params.reversalOfId !== undefined) {
          const existingReversal = await prisma.pointLedger.findUnique({
            where: { reversalOfId: params.reversalOfId },
            select: { id: true },
          });
          if (existingReversal || target.includes("reversalofid")) {
            throw new HttpError(409, "ALREADY_REVERSED");
          }
        }

        // 3. Fallback DB check for concurrent first-wallet creation race.
        if (params.createWalletIfMissing) {
          const existingWallet = await prisma.pointWallet.findUnique({
            where: { merchantId_customerId: { merchantId: params.merchantId, customerId: params.customerId } },
            select: { id: true },
          });
          if (existingWallet || target.includes("customerid") || target.includes("pointwallet")) {
            if (attempt < maxAttempts) {
              await delayWithJitter(attempt);
              continue;
            }
            throw new HttpError(503, "CONCURRENCY_CONFLICT_RETRYABLE");
          }
        }

        throw error;
      }

      if (isRetryableDbConcurrencyError(error)) {
        if (attempt < maxAttempts) {
          await delayWithJitter(attempt);
          continue;
        }
        throw new HttpError(503, "CONCURRENCY_CONFLICT_RETRYABLE");
      }

      throw error;
    }
  }

  throw new HttpError(503, "CONCURRENCY_CONFLICT_RETRYABLE");
}
