import type {
  RewardDiscountType,
  RewardRedemptionState,
  RewardStatus,
  VoucherProviderOpState,
  VoucherProviderOpType,
  VoucherState,
} from "../../../generated/prisma/client.js";
import type { FixedDecimal } from "../../../lib/decimal.js";
import type { PointActor } from "../points/points.types.js";

export const REWARD_ENGINE_SOURCE = "REWARD_ENGINE";
export const PROVIDER_KEY_NATIVE = "NATIVE";
export const PROVIDER_KEY_MOCK_EXTERNAL = "MOCK_EXTERNAL";
export const SUPPORTED_PROVIDER_KEYS = new Set<string>([
  PROVIDER_KEY_NATIVE,
  PROVIDER_KEY_MOCK_EXTERNAL,
]);

export const MAX_PROVIDER_ATTEMPTS = 3;
export const CLAIM_LEASE_MS = 30_000;

export interface RewardDto {
  id: number;
  merchantId: number;
  status: RewardStatus;
  name: string;
  description: string | null;
  pointCost: string;
  type: RewardDiscountType;
  value: string;
  currency: string | null;
  minOrderAmount: string | null;
  maxDiscountAmount: string | null;
  validityDays: number;
  stockTotal: number | null;
  issuedCount: number;
  providerKey: string;
  externalOfferId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VoucherDto {
  id: number;
  redemptionId: number;
  merchantId: number;
  customerId: number;
  providerKey: string;
  providerVoucherId: string;
  code: string;
  state: VoucherState;
  type: RewardDiscountType;
  value: string;
  currency: string | null;
  minOrderAmount: string | null;
  maxDiscountAmount: string | null;
  issuedAt: string;
  expiresAt: string;
  usedAt: string | null;
  orderId: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  cancelReverseLedgerId: number | null;
  acceptedMerchantScope: number[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface RewardRedemptionDto {
  id: number;
  merchantId: number;
  customerId: number;
  rewardId: number;
  idempotencyKey: string;
  externalOperationId: string;
  state: RewardRedemptionState;
  providerKey: string;
  externalOfferId: string | null;
  pointCostSnapshot: string;
  typeSnapshot: RewardDiscountType;
  valueSnapshot: string;
  currencySnapshot: string | null;
  minOrderAmountSnapshot: string | null;
  maxDiscountAmountSnapshot: string | null;
  validityDaysSnapshot: number;
  rewardNameSnapshot: string;
  burnLedgerId: number;
  reverseLedgerId: number | null;
  attemptCount: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  voucher: VoucherDto | null;
}

export interface VoucherProviderOperationDto {
  id: number;
  voucherId: number;
  merchantId: number;
  operationType: VoucherProviderOpType;
  externalOperationId: string;
  state: VoucherProviderOpState;
  attemptCount: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateRewardInput {
  merchantId: number;
  status: RewardStatus;
  name: string;
  description: string | null;
  pointCost: FixedDecimal;
  type: RewardDiscountType;
  value: FixedDecimal;
  currency: string | null;
  minOrderAmount: FixedDecimal | null;
  maxDiscountAmount: FixedDecimal | null;
  validityDays: number;
  stockTotal: number | null;
  providerKey: string;
  externalOfferId: string | null;
}

export interface UpdateRewardInput {
  status?: RewardStatus;
  name?: string;
  description?: string | null;
  pointCost?: FixedDecimal;
  type?: RewardDiscountType;
  value?: FixedDecimal;
  minOrderAmount?: FixedDecimal | null;
  maxDiscountAmount?: FixedDecimal | null;
  validityDays?: number;
  stockTotal?: number | null;
  externalOfferId?: string | null;
}

export interface RewardListFilter {
  status?: RewardStatus;
  providerKey?: string;
}

export interface RedemptionListFilter {
  state?: RewardRedemptionState;
  customerId?: number;
  rewardId?: number;
  providerKey?: string;
}

export interface VoucherListFilter {
  state?: VoucherState;
  customerId?: number;
  providerKey?: string;
}

export interface ExchangeRewardInput {
  merchantId: number;
  rewardId: number;
  customerId?: number;
  externalCustomerId?: string;
  idempotencyKey: string;
  actor: PointActor;
}

export interface ExchangeRewardResult {
  replayed: boolean;
  redemption: RewardRedemptionDto;
}

export interface ValidateVoucherInput {
  merchantId: number;
  code?: string;
  voucherId?: number;
}

export interface ValidateVoucherResult {
  valid: boolean;
  reason: string | null;
  voucher: VoucherDto;
}

export interface RedeemVoucherInput {
  merchantId: number;
  code?: string;
  voucherId?: number;
  orderId: string;
  idempotencyKey: string;
}

export interface RedeemVoucherResult {
  replayed: boolean;
  pending: boolean;
  voucher: VoucherDto;
  operation: VoucherProviderOperationDto | null;
}

export interface CancelVoucherInput {
  merchantId: number;
  voucherId: number;
  reason: string;
  idempotencyKey?: string;
  actor: PointActor;
}

export interface CancelVoucherResult {
  replayed: boolean;
  pending: boolean;
  voucher: VoucherDto;
  operation: VoucherProviderOperationDto | null;
}

export interface RecoveryBatchResult {
  redemptionsScanned: number;
  redemptionsResolved: number;
  redemptionsManualReview: number;
  voucherOpsScanned: number;
  voucherOpsResolved: number;
  voucherOpsManualReview: number;
}

export interface RewardEngineHooks {
  now?: () => Date;
}
