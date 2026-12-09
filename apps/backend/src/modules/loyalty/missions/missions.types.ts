import type {
  MissionProgressStatus,
  MissionStatus,
  MissionType,
} from "../../../generated/prisma/client.js";
import type { FixedDecimal } from "../../../lib/decimal.js";
import type { PaginationMeta } from "../../../lib/pagination.js";

export const MISSION_ENGINE_SOURCE = "MISSION_ENGINE";
export const MAX_ACTIVE_MISSIONS_PER_MERCHANT = 50;
export const CUSTOM_EVENT_NAME_REGEX = /^[a-z0-9][a-z0-9._-]{1,63}$/;
export const RESERVED_EVENT_NAMES: ReadonlySet<string> = new Set([
  "ORDER_PAID",
  "ORDER_REFUNDED",
  "CHECKIN",
]);

export interface MissionDto {
  id: number;
  merchantId: number;
  status: MissionStatus;
  name: string;
  description: string | null;
  type: MissionType;
  customEventName: string | null;
  target: string;
  rewardPoints: string;
  budgetTotal: string;
  budgetUsed: string;
  budgetRemaining: string;
  startsAt: string;
  endsAt: string;
  terms: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MissionListDto {
  missions: MissionDto[];
  pagination: PaginationMeta;
}

export interface MissionProgressItemDto {
  id: number;
  missionId: number;
  customerId: number;
  externalCustomerId: string;
  displayName: string | null;
  progressValue: string;
  status: MissionProgressStatus;
  activeGrantLedgerId: number | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MissionProgressListDto {
  missionId: number;
  entries: MissionProgressItemDto[];
  pagination: PaginationMeta;
}

export interface CustomerMissionItemDto {
  missionId: number;
  name: string;
  description: string | null;
  type: MissionType;
  customEventName: string | null;
  missionStatus: MissionStatus;
  startsAt: string;
  endsAt: string;
  target: string;
  rewardPoints: string;
  progressValue: string;
  progressStatus: MissionProgressStatus;
  waitingBudget: boolean;
  earnedPoints: string;
  activeGrantLedgerId: number | null;
  completedAt: string | null;
  terms: string | null;
}

export interface CustomerMissionsListDto {
  customerId: number;
  missions: CustomerMissionItemDto[];
  pagination: PaginationMeta;
}

export interface MissionsSummaryDto {
  counts: {
    draft: number;
    active: number;
    paused: number;
    total: number;
  };
  budget: {
    totalAllocated: string;
    totalUsed: string;
    totalRemaining: string;
  };
}

export interface CreateMissionInput {
  name: string;
  description: string | null;
  type: MissionType;
  customEventName: string | null;
  target: FixedDecimal;
  rewardPoints: FixedDecimal;
  budgetTotal: FixedDecimal;
  startsAt: Date;
  endsAt: Date;
  terms: string | null;
}

export interface UpdateMissionInput {
  name?: string;
  description?: string | null;
  type?: MissionType;
  customEventName?: string | null;
  target?: FixedDecimal;
  rewardPoints?: FixedDecimal;
  budgetTotal?: FixedDecimal;
  startsAt?: Date;
  endsAt?: Date;
  terms?: string | null;
}

export interface MissionListFilter {
  status?: MissionStatus;
  type?: MissionType;
}

export interface MissionProgressFilter {
  status?: MissionProgressStatus;
  customerId?: number;
}

export interface MissionEventEffect {
  missionId: number;
  missionType: MissionType;
  contribution: string;
  progressBefore: string;
  progressAfter: string;
  statusAfter: MissionProgressStatus;
  grantedPoints: string;
  grantLedgerId: string | null;
  waitingBudget: boolean;
}

export interface MissionRefundEffect {
  missionId: number;
  missionType: MissionType;
  reversedContribution: string;
  progressBefore: string;
  progressAfter: string;
  statusAfter: MissionProgressStatus;
  reversedPoints: string;
  reversalLedgerId: string | null;
  originalGrantLedgerId: string | null;
}
