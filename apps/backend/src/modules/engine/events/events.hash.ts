import { createHash } from "node:crypto";
import type { CanonicalEventPayload, ProcessEventInput } from "./events.types.js";

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function toCanonicalEventPayload(input: ProcessEventInput): CanonicalEventPayload {
  if (input.type === "ORDER_PAID") {
    return {
      type: "ORDER_PAID",
      eventId: input.eventId,
      externalCustomerId: input.externalCustomerId,
      occurredAt: input.occurredAt.toISOString(),
      data: {
        orderId: input.data.orderId,
        amount: input.data.amount.toString(),
        currency: input.data.currency,
      },
    };
  }

  if (input.type === "ORDER_REFUNDED") {
    return {
      type: "ORDER_REFUNDED",
      eventId: input.eventId,
      externalCustomerId: input.externalCustomerId,
      occurredAt: input.occurredAt.toISOString(),
      data: {
        orderId: input.data.orderId,
        refundType: input.data.refundType,
        refundAmount: input.data.refundAmount.toString(),
        currency: input.data.currency,
      },
    };
  }

  if (input.type === "CHECKIN") {
    return {
      type: "CHECKIN",
      eventId: input.eventId,
      externalCustomerId: input.externalCustomerId,
      occurredAt: input.occurredAt.toISOString(),
      data: {},
    };
  }

  return {
    type: "CUSTOM_EVENT",
    eventId: input.eventId,
    externalCustomerId: input.externalCustomerId,
    occurredAt: input.occurredAt.toISOString(),
    data: {
      eventName: input.data.eventName,
      actionId: input.data.actionId,
    },
  };
}

export function computeEventPayloadHash(canonicalPayload: CanonicalEventPayload): string {
  return createHash("sha256").update(stableStringify(canonicalPayload)).digest("hex");
}

export function buildEventPointBusinessKey(operation: "earn" | "reverse", orderId: string): string {
  return `event:v1:${operation}:${orderId}`;
}

export function buildEventBusinessKey(
  input: ProcessEventInput,
  customerId?: number,
  effectiveNow?: Date,
): string {
  if (input.type === "ORDER_PAID" || input.type === "ORDER_REFUNDED") {
    return input.data.orderId;
  }
  if (input.type === "CUSTOM_EVENT") {
    return `custom:${input.data.eventName}:${input.data.actionId}`;
  }
  if (customerId === undefined || effectiveNow === undefined) {
    throw new Error("CHECKIN businessKey requires customerId and effectiveNow");
  }
  const utcDate = effectiveNow.toISOString().slice(0, 10);
  return `checkin:${customerId}:${utcDate}`;
}
