import { Router } from "express";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { buildPaginationMeta, readPaginationQuery, type PaginationMeta } from "../../../lib/pagination.js";
import { PERMISSION } from "../../../lib/permissions.js";
import { prisma } from "../../../lib/prisma.js";
import { readRouteId } from "../../../lib/request-params.js";
import { authenticate, requirePermission } from "../../../middleware/auth.js";
import { buildQualificationProgress } from "../tiers/tiers.math.js";
import {
  getCustomerMembership,
  getMembershipTierHistory,
  listMerchantTierHistory,
  readTierHistoryQueryFilter,
} from "../tiers/tiers.service.js";
import type { MerchantCustomerMembershipDto } from "../tiers/tiers.types.js";

export type MerchantMembershipListItemDto = MerchantCustomerMembershipDto;

function readMembershipFilters(query: Record<string, unknown>): {
  tierCode?: string;
  search?: string;
} {
  let tierCode: string | undefined;
  if (query.tierCode !== undefined) {
    if (typeof query.tierCode !== "string") throw new HttpError(400, "INVALID_INPUT");
    const trimmed = query.tierCode.trim().toUpperCase();
    if (trimmed.length > 0) {
      if (!/^[A-Z0-9_-]{1,64}$/.test(trimmed)) throw new HttpError(400, "INVALID_INPUT");
      tierCode = trimmed;
    }
  }

  let search: string | undefined;
  if (query.search !== undefined) {
    if (typeof query.search !== "string") throw new HttpError(400, "INVALID_INPUT");
    const trimmed = query.search.trim();
    if (trimmed.length > 191) throw new HttpError(400, "INVALID_INPUT");
    if (trimmed.length > 0) search = trimmed;
  }

  return {
    ...(tierCode ? { tierCode } : {}),
    ...(search ? { search } : {}),
  };
}

export const loyaltyMembershipRoutes = Router();

loyaltyMembershipRoutes.get(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_READ),
  async (request, response) => {
    const merchantId = response.locals.user.merchantId!;
    const query = request.query as Record<string, unknown>;
    const pagination = readPaginationQuery(query);
    const filters = readMembershipFilters(query);

    const program = await prisma.loyaltyProgram.findUnique({
      where: { merchantId },
      select: {
        id: true,
        currentSeasonNumber: true,
        nextResetAt: true,
        activeVersion: {
          select: {
            qualificationMode: true,
            tiers: {
              orderBy: { sortOrder: "asc" },
              select: { code: true, threshold: true },
            },
          },
        },
      },
    });
    if (!program || !program.activeVersion) {
      throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
    }

    const where = {
      programId: program.id,
      customer: {
        merchantId,
        ...(filters.search
          ? {
              OR: [
                { externalCustomerId: { contains: filters.search } },
                { email: { contains: filters.search } },
                { phone: { contains: filters.search } },
                { displayName: { contains: filters.search } },
              ],
            }
          : {}),
      },
      ...(filters.tierCode ? { tier: { is: { code: filters.tierCode } } } : {}),
    };

    const [total, rows] = await Promise.all([
      prisma.loyaltyMembership.count({ where }),
      prisma.loyaltyMembership.findMany({
        where,
        orderBy: { id: "desc" },
        skip: pagination.skip,
        take: pagination.limit,
        include: {
          customer: {
            select: {
              id: true,
              externalCustomerId: true,
              email: true,
              phone: true,
              displayName: true,
            },
          },
          tier: {
            select: {
              id: true,
              code: true,
              name: true,
              threshold: true,
              multiplier: true,
              color: true,
              icon: true,
            },
          },
        },
      }),
    ]);

    const memberships: MerchantMembershipListItemDto[] = rows.map((row) => ({
      id: row.id,
      programId: row.programId,
      customerId: row.customerId,
      joinedAt: row.joinedAt.toISOString(),
      tierChangedAt: row.tierChangedAt ? row.tierChangedAt.toISOString() : null,
      customer: row.customer,
      tier: row.tier
        ? {
            id: row.tier.id,
            code: row.tier.code,
            name: row.tier.name,
            threshold: FixedDecimal.parse(row.tier.threshold.toString()).toString(),
            multiplier: FixedDecimal.parse(row.tier.multiplier.toString()).toString(),
            color: row.tier.color,
            icon: row.tier.icon,
          }
        : null,
      qualification: buildQualificationProgress({
        mode: program.activeVersion!.qualificationMode,
        qualificationValue: FixedDecimal.parse(row.qualificationValue.toString()),
        tiers: program.activeVersion!.tiers,
        seasonNumber: program.currentSeasonNumber,
        nextResetAt: program.nextResetAt,
      }),
    }));

    const paginationMeta: PaginationMeta = buildPaginationMeta(pagination.page, pagination.limit, total);
    response.json({ memberships, pagination: paginationMeta });
  },
);

loyaltyMembershipRoutes.get(
  "/:membershipId/tier-history",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_READ),
  async (request, response) => {
    const merchantId = response.locals.user.merchantId!;
    const membershipId = readRouteId(request.params.membershipId);
    const pagination = readPaginationQuery(request.query as Record<string, unknown>);
    const result = await getMembershipTierHistory(merchantId, membershipId, pagination);
    response.json(result);
  },
);

export const loyaltyCustomerMembershipRoutes = Router({ mergeParams: true });

loyaltyCustomerMembershipRoutes.get(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_READ),
  async (request, response) => {
    const merchantId = response.locals.user.merchantId!;
    const customerId = readRouteId(request.params.customerId);
    const result = await getCustomerMembership(merchantId, customerId);
    response.json(result);
  },
);

export const loyaltyTierHistoryRoutes = Router();

loyaltyTierHistoryRoutes.get(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_READ),
  async (request, response) => {
    const merchantId = response.locals.user.merchantId!;
    const query = request.query as Record<string, unknown>;
    const pagination = readPaginationQuery(query);
    const filter = readTierHistoryQueryFilter(query);
    const result = await listMerchantTierHistory(merchantId, filter, pagination);
    response.json(result);
  },
);
