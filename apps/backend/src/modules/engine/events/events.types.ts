import type { LoyaltyEventStatus, LoyaltyEventType } from "../../../generated/prisma/client.js";
import type { FixedDecimal } from "../../../lib/decimal.js";
import type {
  MissionEventEffect,
  MissionRefundEffect,
} from "../../loyalty/missions/missions.types.js";
import type { QualificationEffectDto } from "../../loyalty/tiers/tiers.types.js";

export interface OrderPaidEventInput {
  eventId: string;
  type: "ORDER_PAID";
  externalCustomerId: string;
  occurredAt: Date;
  data: {
    orderId: string;
    amount: FixedDecimal;
    currency: string;
  };
}

export interface OrderRefundedEventInput {
  eventId: string;
  type: "ORDER_REFUNDED";
  externalCustomerId: string;
  occurredAt: Date;
  data: {
    orderId: string;
    refundType: "FULL";
    refundAmount: FixedDecimal;
    currency: string;
  };
}

export interface CheckinEventInput {
  eventId: string;
  type: "CHECKIN";
  externalCustomerId: string;
  occurredAt: Date;
  data: Record<string, never>;
}

export interface CustomEventInput {
  eventId: string;
  type: "CUSTOM_EVENT";
  externalCustomerId: string;
  occurredAt: Date;
  data: {
    eventName: string;
    actionId: string;
  };
}

export type ProcessEventInput =
  | OrderPaidEventInput
  | OrderRefundedEventInput
  | CheckinEventInput
  | CustomEventInput;

export interface CanonicalOrderPaidPayload {
  type: "ORDER_PAID";
  eventId: string;
  externalCustomerId: string;
  occurredAt: string;
  data: {
    orderId: string;
    amount: string;
    currency: string;
  };
}

export interface CanonicalOrderRefundedPayload {
  type: "ORDER_REFUNDED";
  eventId: string;
  externalCustomerId: string;
  occurredAt: string;
  data: {
    orderId: string;
    refundType: "FULL";
    refundAmount: string;
    currency: string;
  };
}

export interface CanonicalCheckinPayload {
  type: "CHECKIN";
  eventId: string;
  externalCustomerId: string;
  occurredAt: string;
  data: Record<string, never>;
}

export interface CanonicalCustomEventPayload {
  type: "CUSTOM_EVENT";
  eventId: string;
  externalCustomerId: string;
  occurredAt: string;
  data: {
    eventName: string;
    actionId: string;
  };
}

export type CanonicalEventPayload =
  | CanonicalOrderPaidPayload
  | CanonicalOrderRefundedPayload
  | CanonicalCheckinPayload
  | CanonicalCustomEventPayload;

export interface OrderPaidProcessedResult {
  earnedPoints: string;
  expiresAt: string | null;
  ledgerId: string;
  qualification?: QualificationEffectDto;
  missionEffects?: MissionEventEffect[];
}

export interface OrderPaidNoOpResult {
  earnedPoints: "0";
  expiresAt: null;
  ledgerId: null;
  reason: "ZERO_POINTS";
  qualification?: QualificationEffectDto;
  missionEffects?: MissionEventEffect[];
}

export interface OrderRefundedProcessedResult {
  reversedPoints: string;
  ledgerId: string;
  originalLedgerId: string;
  qualification?: QualificationEffectDto;
  missionEffects?: MissionRefundEffect[];
}

export interface OrderRefundedNoOpResult {
  reversedPoints: "0";
  ledgerId: null;
  originalLedgerId: null;
  reason: "ORIGINAL_PAID_NO_OP";
  qualification?: QualificationEffectDto;
  missionEffects?: MissionRefundEffect[];
}

export interface MissionOnlyEventResult {
  missionEffects: MissionEventEffect[];
}

export type EventResultPayload =
  | OrderPaidProcessedResult
  | OrderPaidNoOpResult
  | OrderRefundedProcessedResult
  | OrderRefundedNoOpResult
  | MissionOnlyEventResult;

export interface EventResponseDto {
  eventId: string;
  type: LoyaltyEventType;
  status: LoyaltyEventStatus;
  result: EventResultPayload;
}

export interface EventEngineHooks {
  now?: () => Date;
  afterPointMutationBeforeJournal?: () => Promise<void> | void;
}

export interface LoyaltyEventQueryFilter {
  type?: LoyaltyEventType;
  status?: LoyaltyEventStatus;
  orderId?: string;
  eventId?: string;
  customerId?: number;
  from?: Date;
  to?: Date;
}

export interface LoyaltyEventItemDto {
  id: number;
  customerId: number;
  externalCustomerId: string;
  eventId: string;
  type: LoyaltyEventType;
  orderId: string | null;
  businessKey: string;
  status: LoyaltyEventStatus;
  ledgerId: number | null;
  result: EventResultPayload;
  occurredAt: string;
  receivedAt: string;
  processedAt: string;
}

export interface LoyaltyEventDetailDto extends LoyaltyEventItemDto {
  merchantId: number;
  payload: CanonicalEventPayload;
}
