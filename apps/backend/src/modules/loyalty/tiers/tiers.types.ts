import type { QualificationMode, TierChangeReason } from "../../../generated/prisma/client.js";

export type QualificationEffectReason = "OLD_SEASON" | "LEGACY_EVENT_NO_QUALIFICATION";

export interface QualificationEffectDto {
  mode: QualificationMode;
  delta: string;
  valueAfter: string;
  seasonNumber: number | null;
  tierBefore: string | null;
  tierAfter: string | null;
  policyVersion: number;
  reason?: QualificationEffectReason;
}

export interface MembershipQualificationProgressDto {
  mode: QualificationMode;
  value: string;
  unit: "POINTS" | "VND" | null;
  seasonNumber: number | null;
  nextResetAt: string | null;
  nextTier: {
    code: string;
    threshold: string;
  } | null;
  remaining: string | null;
}

export interface TierHistoryEntryDto {
  id: number;
  membershipId: number;
  previousTierId: number | null;
  previousTierCode: string | null;
  newTierId: number | null;
  newTierCode: string | null;
  qualificationBefore: string;
  qualificationAfter: string;
  seasonNumber: number | null;
  previousSeasonNumber: number | null;
  reason: TierChangeReason;
  eventId: string | null;
  createdAt: string;
}

export interface MerchantTierHistoryItemDto extends TierHistoryEntryDto {
  customerId: number;
  externalCustomerId: string;
}

export interface TierHistoryQueryFilter {
  reason?: TierChangeReason;
  seasonNumber?: number;
  customerId?: number;
  from?: Date;
  to?: Date;
}

export interface MerchantCustomerMembershipDto {
  id: number;
  programId: number;
  customerId: number;
  joinedAt: string;
  tierChangedAt: string | null;
  customer: {
    id: number;
    externalCustomerId: string;
    email: string | null;
    phone: string | null;
    displayName: string | null;
  };
  tier: {
    id: number;
    code: string;
    name: string;
    threshold: string;
    multiplier: string;
    color: string | null;
    icon: string | null;
  } | null;
  qualification: MembershipQualificationProgressDto;
}

export interface SeasonResetBatchResult {
  programsChecked: number;
  programsReset: number;
  membershipsUpdated: number;
}
