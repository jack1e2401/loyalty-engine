import type { Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { buildPaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import { dbDecimalToFixed, formatPointDecimal } from "./points.decimal.js";
import { assertCustomerInMerchant } from "./points.tx.js";
import type {
  PointBalanceDto,
  PointEngineHooks,
  PointLedgerItemDto,
  PointLedgerListDto,
  PointLedgerMetadata,
  PointLedgerQueryFilter,
  PointLotItemDto,
  PointLotListDto,
  PointLotQueryFilter,
  PointLotStatus,
} from "./points.types.js";

export async function getPointBalance(
  merchantId: number,
  customerId: number,
  hooks?: PointEngineHooks,
): Promise<PointBalanceDto> {
  await assertCustomerInMerchant(merchantId, customerId);
  const asOf = hooks?.now ? hooks.now() : new Date();

  const snapshot = await prisma.$transaction(async (tx) => {
    const wallet = await tx.pointWallet.findUnique({
      where: { merchantId_customerId: { merchantId, customerId } },
      select: { id: true, balance: true },
    });
    if (!wallet) return null;

    const expiredAgg = await tx.pointLot.aggregate({
      where: {
        walletId: wallet.id,
        remainingAmount: { gt: 0 },
        expiresAt: { not: null, lte: asOf },
      },
      _sum: { remainingAmount: true },
    });

    return {
      walletId: wallet.id,
      rawBalance: dbDecimalToFixed(wallet.balance),
      expiredUnswept: expiredAgg._sum.remainingAmount
        ? dbDecimalToFixed(expiredAgg._sum.remainingAmount)
        : FixedDecimal.ZERO,
    };
  });

  if (!snapshot) {
    return {
      customerId,
      walletId: null,
      netBalance: "0",
      availableBalance: "0",
      debtAmount: "0",
      rawBalance: "0",
      expiredUnsweptAmount: "0",
      asOf: asOf.toISOString(),
    };
  }

  const effectiveNet = snapshot.rawBalance.sub(snapshot.expiredUnswept);
  return {
    customerId,
    walletId: snapshot.walletId,
    netBalance: effectiveNet.toString(),
    availableBalance: FixedDecimal.max(effectiveNet, FixedDecimal.ZERO).toString(),
    debtAmount: FixedDecimal.max(FixedDecimal.ZERO.sub(effectiveNet), FixedDecimal.ZERO).toString(),
    rawBalance: snapshot.rawBalance.toString(),
    expiredUnsweptAmount: snapshot.expiredUnswept.toString(),
    asOf: asOf.toISOString(),
  };
}

export async function getPointLedger(
  merchantId: number,
  customerId: number,
  filter: PointLedgerQueryFilter,
  pagination: PaginationParams,
): Promise<PointLedgerListDto> {
  await assertCustomerInMerchant(merchantId, customerId);

  const snapshot = await prisma.$transaction(async (tx) => {
    const wallet = await tx.pointWallet.findUnique({
      where: { merchantId_customerId: { merchantId, customerId } },
      select: { id: true },
    });
    if (!wallet) return null;

    const where: Prisma.PointLedgerWhereInput = {
      merchantId,
      walletId: wallet.id,
      ...(filter.type ? { type: filter.type } : {}),
      ...(filter.from || filter.to
        ? {
            createdAt: {
              ...(filter.from ? { gte: filter.from } : {}),
              ...(filter.to ? { lte: filter.to } : {}),
            },
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      tx.pointLedger.count({ where }),
      tx.pointLedger.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: pagination.skip,
        take: pagination.limit,
      }),
    ]);

    return { total, rows };
  });

  if (!snapshot) {
    return {
      customerId,
      entries: [],
      pagination: buildPaginationMeta(pagination.page, pagination.limit, 0),
    };
  }

  const entries: PointLedgerItemDto[] = snapshot.rows.map((row) => ({
    id: row.id,
    walletId: row.walletId,
    type: row.type,
    amount: formatPointDecimal(row.amount),
    balanceAfter: formatPointDecimal(row.balanceAfter),
    source: row.source,
    referenceId: row.referenceId,
    idempotencyKey: row.idempotencyKey,
    reversalOfId: row.reversalOfId,
    metadata: row.metadata as unknown as PointLedgerMetadata,
    createdAt: row.createdAt.toISOString(),
  }));

  return {
    customerId,
    entries,
    pagination: buildPaginationMeta(pagination.page, pagination.limit, snapshot.total),
  };
}

export async function getPointLots(
  merchantId: number,
  customerId: number,
  filter: PointLotQueryFilter,
  pagination: PaginationParams,
  hooks?: PointEngineHooks,
): Promise<PointLotListDto> {
  await assertCustomerInMerchant(merchantId, customerId);
  const asOf = hooks?.now ? hooks.now() : new Date();

  const snapshot = await prisma.$transaction(async (tx) => {
    const wallet = await tx.pointWallet.findUnique({
      where: { merchantId_customerId: { merchantId, customerId } },
      select: { id: true },
    });
    if (!wallet) return null;

    let statusWhere: Prisma.PointLotWhereInput = {};
    if (filter.status === "ACTIVE") {
      statusWhere = {
        remainingAmount: { gt: 0 },
        OR: [{ expiresAt: null }, { expiresAt: { gt: asOf } }],
      };
    } else if (filter.status === "EXPIRED") {
      statusWhere = {
        expiresAt: { not: null, lte: asOf },
      };
    } else if (filter.status === "DEPLETED") {
      statusWhere = {
        remainingAmount: { lte: 0 },
        OR: [{ expiresAt: null }, { expiresAt: { gt: asOf } }],
      };
    }

    const where: Prisma.PointLotWhereInput = {
      walletId: wallet.id,
      ...statusWhere,
    };

    const [total, rows] = await Promise.all([
      tx.pointLot.count({ where }),
      tx.pointLot.findMany({
        where,
        orderBy: [{ earnedAt: "asc" }, { id: "asc" }],
        skip: pagination.skip,
        take: pagination.limit,
      }),
    ]);

    return { total, rows };
  });

  if (!snapshot) {
    return {
      customerId,
      asOf: asOf.toISOString(),
      lots: [],
      pagination: buildPaginationMeta(pagination.page, pagination.limit, 0),
    };
  }

  const lots: PointLotItemDto[] = snapshot.rows.map((row) => {
    const remaining = dbDecimalToFixed(row.remainingAmount);
    const isExpired = row.expiresAt !== null && row.expiresAt <= asOf;
    const status: PointLotStatus = isExpired
      ? "EXPIRED"
      : remaining.isPositive()
        ? "ACTIVE"
        : "DEPLETED";

    return {
      id: row.id,
      walletId: row.walletId,
      earnLedgerId: row.earnLedgerId,
      originalAmount: formatPointDecimal(row.originalAmount),
      remainingAmount: remaining.toString(),
      spendableAmount: status === "ACTIVE" ? remaining.toString() : "0",
      status,
      earnedAt: row.earnedAt.toISOString(),
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    };
  });

  return {
    customerId,
    asOf: asOf.toISOString(),
    lots,
    pagination: buildPaginationMeta(pagination.page, pagination.limit, snapshot.total),
  };
}
