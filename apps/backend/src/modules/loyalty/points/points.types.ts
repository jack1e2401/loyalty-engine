import type { PointLedgerType } from "../../../generated/prisma/client.js";
import type { FixedDecimal } from "../../../lib/decimal.js";
import type { PaginationMeta } from "../../../lib/pagination.js";

export type PointOperation = "EARN" | "BURN" | "REVERSE" | "ADJUST" | "EXPIRE";

export const RESERVED_DOMAIN_SOURCES: ReadonlySet<string> = new Set([
  "EVENT_ENGINE",
  "REWARD_ENGINE",
  "MISSION_ENGINE",
]);

export interface PointActor {
  type: "API_KEY" | "MERCHANT_USER" | "SYSTEM";
  id: number | null;
  label?: string;
}

export interface PointAllocationItem {
  lotId: number;
  amount: string;
}

export interface PointDebtAllocationItem {
  lotId: number;
  debtApplied: string;
  restored: string;
}

export interface PointLedgerMetadata {
  schemaVersion: 1;
  actor: PointActor;
  reason?: string | null;
  expiresAt?: string | null;
  debtApplied?: string;
  debtCreated?: string;
  allocations?: PointAllocationItem[];
  requestedAmount?: string;
  actualAmount?: string;
  expiredExcluded?: string;
  debtRepaymentAllocations?: PointDebtAllocationItem[];
  expiredLotId?: number;
  expiredAmount?: string;
  callerMetadata?: Record<string, unknown> | null;
}

export interface PointMutationResult {
  replayed: boolean;
  ledgerId: number;
  walletId: number;
  customerId: number;
  type: PointLedgerType;
  amount: string;
  balanceAfter: string;
  source: string;
  referenceId: string;
  idempotencyKey: string;
  reversalOfId: number | null;
  createdAt: string;
  metadata: PointLedgerMetadata;
}

export interface EarnPointsInput {
  merchantId: number;
  customerId: number;
  amount: FixedDecimal;
  expiresAt: Date | null;
  source: string;
  referenceId: string;
  idempotencyKey: string;
  actor: PointActor;
  callerMetadata?: Record<string, unknown> | null;
}

export interface BurnPointsInput {
  merchantId: number;
  customerId: number;
  amount: FixedDecimal;
  source: string;
  referenceId: string;
  idempotencyKey: string;
  actor: PointActor;
  callerMetadata?: Record<string, unknown> | null;
}

export interface ReversePointsInput {
  merchantId: number;
  customerId: number;
  originalLedgerId: number;
  source: string;
  referenceId: string;
  idempotencyKey: string;
  reason: string | null;
  actor: PointActor;
}

export interface AdjustPointsInput {
  merchantId: number;
  customerId: number;
  amount: FixedDecimal;
  /**
   * Resolved expiry for positive adjustments (`Date | null`).
   * Core Point Engine does not depend on Policy Engine; Control Plane resolves policy fallback beforehand.
   */
  expiresAt: Date | null;
  expiresAtSource: "EXPLICIT" | "POLICY_DEFAULT" | "NONE";
  source: string;
  referenceId: string;
  idempotencyKey: string;
  reason: string;
  actor: PointActor;
}

export interface PointBalanceDto {
  customerId: number;
  walletId: number | null;
  netBalance: string;
  availableBalance: string;
  debtAmount: string;
  rawBalance: string;
  expiredUnsweptAmount: string;
  asOf: string;
}

export interface PointLedgerItemDto {
  id: number;
  walletId: number;
  type: PointLedgerType;
  amount: string;
  balanceAfter: string;
  source: string;
  referenceId: string;
  idempotencyKey: string;
  reversalOfId: number | null;
  metadata: PointLedgerMetadata;
  createdAt: string;
}

export interface PointLedgerListDto {
  customerId: number;
  entries: PointLedgerItemDto[];
  pagination: PaginationMeta;
}

export type PointLotStatus = "ACTIVE" | "DEPLETED" | "EXPIRED";

export interface PointLotItemDto {
  id: number;
  walletId: number;
  earnLedgerId: number;
  originalAmount: string;
  remainingAmount: string;
  spendableAmount: string;
  status: PointLotStatus;
  earnedAt: string;
  expiresAt: string | null;
}

export interface PointLotListDto {
  customerId: number;
  asOf: string;
  lots: PointLotItemDto[];
  pagination: PaginationMeta;
}

export interface PointLedgerQueryFilter {
  type?: PointLedgerType;
  source?: string;
  referenceId?: string;
  customerId?: number;
  from?: Date;
  to?: Date;
}

export interface MerchantPointLedgerItemDto extends PointLedgerItemDto {
  customerId: number;
  externalCustomerId: string;
}

export interface MerchantPointLedgerListDto {
  entries: MerchantPointLedgerItemDto[];
  pagination: PaginationMeta;
}

export interface MerchantPointSummaryDto {
  asOf: string;
  totalRawBalance: string;
  totalDebt: string;
  totalExpiredUnswept: string;
  expiringIn7Days: string;
  expiringIn30Days: string;
  period: {
    from: string | null;
    to: string | null;
    totalEarned: string;
    totalBurned: string;
    totalReversed: string;
    totalAdjusted: string;
    totalExpired: string;
  };
}

export interface PointLotQueryFilter {
  status?: PointLotStatus;
}

export interface PointEngineHooks {
  now?: () => Date;
  afterMutationWrites?: () => Promise<void> | void;
}
