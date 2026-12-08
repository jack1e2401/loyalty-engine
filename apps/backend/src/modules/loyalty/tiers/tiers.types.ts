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

export interface SeasonResetBatchResult {
  programsChecked: number;
  programsReset: number;
  membershipsUpdated: number;
}
