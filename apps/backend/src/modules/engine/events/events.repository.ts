import type { LoyaltyEventStatus, LoyaltyEventType, Prisma } from "../../../generated/prisma/client.js";
import { buildPaginationMeta, type PaginationMeta, type PaginationParams } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import type {
  CanonicalEventPayload,
  EventResponseDto,
  EventResultPayload,
  LoyaltyEventDetailDto,
  LoyaltyEventItemDto,
  LoyaltyEventQueryFilter,
} from "./events.types.js";

type DbClient = Prisma.TransactionClient | typeof prisma;

export interface StoredLoyaltyEvent {
  id: number;
  merchantId: number;
  customerId: number;
  eventId: string;
  type: LoyaltyEventType;
  orderId: string | null;
  businessKey: string;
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
      businessKey: row.businessKey,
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
    businessKey: string,
  ): Promise<StoredLoyaltyEvent | null> {
    const row = await db.loyaltyEvent.findUnique({
      where: {
        merchantId_type_businessKey: {
          merchantId,
          type,
          businessKey,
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
      businessKey: row.businessKey,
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
      orderId: string | null;
      businessKey: string;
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
        businessKey: data.businessKey,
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
      businessKey: row.businessKey,
      payloadHash: row.payloadHash,
      payload: row.payload as unknown as CanonicalEventPayload,
      status: row.status,
      ledgerId: row.ledgerId,
      result: row.result as unknown as EventResultPayload,
    };
  },

  async findMany(
    merchantId: number,
    filter: LoyaltyEventQueryFilter,
    pagination: PaginationParams,
  ): Promise<{ events: LoyaltyEventItemDto[]; pagination: PaginationMeta }> {
    const where: Prisma.LoyaltyEventWhereInput = {
      merchantId,
      ...(filter.type ? { type: filter.type } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.orderId ? { orderId: filter.orderId } : {}),
      ...(filter.eventId ? { eventId: filter.eventId } : {}),
      ...(filter.customerId !== undefined ? { customerId: filter.customerId } : {}),
      ...(filter.from || filter.to
        ? {
            processedAt: {
              ...(filter.from ? { gte: filter.from } : {}),
              ...(filter.to ? { lte: filter.to } : {}),
            },
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      prisma.loyaltyEvent.count({ where }),
      prisma.loyaltyEvent.findMany({
        where,
        include: { customer: { select: { externalCustomerId: true } } },
        orderBy: [{ processedAt: "desc" }, { id: "desc" }],
        skip: pagination.skip,
        take: pagination.limit,
      }),
    ]);

    return {
      events: rows.map((row) => ({
        id: row.id,
        customerId: row.customerId,
        externalCustomerId: row.customer.externalCustomerId,
        eventId: row.eventId,
        type: row.type,
        orderId: row.orderId,
        businessKey: row.businessKey,
        status: row.status,
        ledgerId: row.ledgerId,
        result: row.result as unknown as EventResultPayload,
        occurredAt: row.occurredAt.toISOString(),
        receivedAt: row.receivedAt.toISOString(),
        processedAt: row.processedAt.toISOString(),
      })),
      pagination: buildPaginationMeta(pagination.page, pagination.limit, total),
    };
  },

  async findDetailByEventId(
    merchantId: number,
    eventId: string,
  ): Promise<LoyaltyEventDetailDto | null> {
    const row = await prisma.loyaltyEvent.findUnique({
      where: {
        merchantId_eventId: {
          merchantId,
          eventId,
        },
      },
      include: { customer: { select: { externalCustomerId: true } } },
    });
    if (!row) return null;
    return {
      id: row.id,
      merchantId: row.merchantId,
      customerId: row.customerId,
      externalCustomerId: row.customer.externalCustomerId,
      eventId: row.eventId,
      type: row.type,
      orderId: row.orderId,
      businessKey: row.businessKey,
      status: row.status,
      ledgerId: row.ledgerId,
      payload: row.payload as unknown as CanonicalEventPayload,
      result: row.result as unknown as EventResultPayload,
      occurredAt: row.occurredAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      processedAt: row.processedAt.toISOString(),
    };
  },
};
