import type { LoyaltyEventStatus, LoyaltyEventType, Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../../lib/prisma.js";
import type { CanonicalEventPayload, EventResponseDto, EventResultPayload } from "./events.types.js";

type DbClient = Prisma.TransactionClient | typeof prisma;

export interface StoredLoyaltyEvent {
  id: number;
  merchantId: number;
  customerId: number;
  eventId: string;
  type: LoyaltyEventType;
  orderId: string;
  payloadHash: string;
  payload: CanonicalEventPayload;
  status: LoyaltyEventStatus;
  ledgerId: number | null;
  result: EventResultPayload;
}

export function toEventResponseDto(event: {
  eventId: string;
  type: LoyaltyEventType;
  status: LoyaltyEventStatus;
  result: EventResultPayload;
}): EventResponseDto {
  return {
    eventId: event.eventId,
    type: event.type,
    status: event.status,
    result: event.result,
  };
}

export const engineEventsRepository = {
  async findByEventId(
    db: DbClient,
    merchantId: number,
    eventId: string,
  ): Promise<StoredLoyaltyEvent | null> {
    const row = await db.loyaltyEvent.findUnique({
      where: {
        merchantId_eventId: {
          merchantId,
          eventId,
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      merchantId: row.merchantId,
      customerId: row.customerId,
      eventId: row.eventId,
      type: row.type,
      orderId: row.orderId,
      payloadHash: row.payloadHash,
      payload: row.payload as unknown as CanonicalEventPayload,
      status: row.status,
      ledgerId: row.ledgerId,
      result: row.result as unknown as EventResultPayload,
    };
  },

  async findByBusinessKey(
    db: DbClient,
    merchantId: number,
    type: LoyaltyEventType,
    orderId: string,
  ): Promise<StoredLoyaltyEvent | null> {
    const row = await db.loyaltyEvent.findUnique({
      where: {
        merchantId_type_orderId: {
          merchantId,
          type,
          orderId,
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      merchantId: row.merchantId,
      customerId: row.customerId,
      eventId: row.eventId,
      type: row.type,
      orderId: row.orderId,
      payloadHash: row.payloadHash,
      payload: row.payload as unknown as CanonicalEventPayload,
      status: row.status,
      ledgerId: row.ledgerId,
      result: row.result as unknown as EventResultPayload,
    };
  },

  async createInTx(
    tx: Prisma.TransactionClient,
    data: {
      merchantId: number;
      customerId: number;
      eventId: string;
      type: LoyaltyEventType;
      orderId: string;
      payloadHash: string;
      payload: CanonicalEventPayload;
      status: LoyaltyEventStatus;
      ledgerId: number | null;
      result: EventResultPayload;
      occurredAt: Date;
      receivedAt: Date;
      processedAt: Date;
    },
  ): Promise<StoredLoyaltyEvent> {
    const row = await tx.loyaltyEvent.create({
      data: {
        merchantId: data.merchantId,
        customerId: data.customerId,
        eventId: data.eventId,
        type: data.type,
        orderId: data.orderId,
        payloadHash: data.payloadHash,
        payload: data.payload as unknown as Prisma.InputJsonValue,
        status: data.status,
        ledgerId: data.ledgerId,
        result: data.result as unknown as Prisma.InputJsonValue,
        occurredAt: data.occurredAt,
        receivedAt: data.receivedAt,
        processedAt: data.processedAt,
      },
    });
    return {
      id: row.id,
      merchantId: row.merchantId,
      customerId: row.customerId,
      eventId: row.eventId,
      type: row.type,
      orderId: row.orderId,
      payloadHash: row.payloadHash,
      payload: row.payload as unknown as CanonicalEventPayload,
      status: row.status,
      ledgerId: row.ledgerId,
      result: row.result as unknown as EventResultPayload,
    };
  },
};
