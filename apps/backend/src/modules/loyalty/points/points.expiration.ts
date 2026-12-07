import { Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { prisma } from "../../../lib/prisma.js";
import { sweepExpiredLotsInTx } from "./points.lots.js";
import { lockWalletByIdForUpdate, toMySqlUtcDateTime } from "./points.repository.js";
import { delayWithJitter, isRetryableDbConcurrencyError } from "./points.tx.js";
import type { PointEngineHooks } from "./points.types.js";

/**
 * Bounded background expiration routine:
 * Scans due lots, then locks and sweeps each distinct wallet using the exact same shared guard.
 */
export async function expireDueLotsBatch(
  batchSize: number,
  hooks?: PointEngineHooks,
): Promise<{ walletsProcessed: number; lotsExpired: number; totalExpiredAmount: string }> {
  const scanNow = hooks?.now ? hooks.now() : new Date();
  const scanNowStr = toMySqlUtcDateTime(scanNow);

  const candidateRows = await prisma.$queryRaw<Array<{ walletId: number | bigint }>>(
    Prisma.sql`SELECT DISTINCT walletId FROM PointLot WHERE remainingAmount > 0 AND expiresAt IS NOT NULL AND expiresAt <= ${scanNowStr} ORDER BY walletId ASC LIMIT ${batchSize}`,
  );

  let walletsProcessed = 0;
  let lotsExpired = 0;
  let totalExpired = FixedDecimal.ZERO;

  for (const row of candidateRows) {
    const walletId = Number(row.walletId);
    let attempt = 0;
    const maxAttempts = 5;

    while (attempt < maxAttempts) {
      attempt += 1;
      try {
        const swept = await prisma.$transaction(async (tx) => {
          const wallet = await lockWalletByIdForUpdate(tx, walletId);
          if (!wallet) {
            return { sweptCount: 0, sweptAmount: FixedDecimal.ZERO };
          }
          const effectiveNow = hooks?.now ? hooks.now() : new Date();
          return sweepExpiredLotsInTx(tx, wallet, effectiveNow);
        });

        walletsProcessed += 1;
        lotsExpired += swept.sweptCount;
        totalExpired = totalExpired.add(swept.sweptAmount);
        break;
      } catch (error) {
        if (isRetryableDbConcurrencyError(error) && attempt < maxAttempts) {
          await delayWithJitter(attempt);
          continue;
        }
        // Concurrent scheduler instance may hit P2002 on system:lot-<id>:expire; safe to skip if already swept.
        if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
          break;
        }
        throw error;
      }
    }
  }

  return {
    walletsProcessed,
    lotsExpired,
    totalExpiredAmount: totalExpired.toString(),
  };
}
