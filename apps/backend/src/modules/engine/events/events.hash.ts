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

export function computeEventPayloadHash(canonicalPayload: CanonicalEventPayload): string {
  return createHash("sha256").update(stableStringify(canonicalPayload)).digest("hex");
}

export function buildEventPointBusinessKey(operation: "earn" | "reverse", orderId: string): string {
  return `event:v1:${operation}:${orderId}`;
}
