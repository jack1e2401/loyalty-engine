import { createHash } from "node:crypto";
import type { PointActor, PointOperation } from "./points.types.js";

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

export interface SemanticRequestHashInput {
  operation: PointOperation;
  customerId: number;
  amount?: string;
  expiresAt?: string | null;
  expiresAtSource?: "EXPLICIT" | "POLICY_DEFAULT" | "NONE";
  source: string;
  referenceId: string;
  originalLedgerId?: number;
  reason?: string | null;
  actor?: Pick<PointActor, "type" | "id">;
  lotId?: number;
}

export function computePointRequestHash(input: SemanticRequestHashInput): string {
  const canonical = stableStringify({
    operation: input.operation,
    customerId: input.customerId,
    amount: input.amount ?? null,
    expiresAt: input.expiresAt ?? null,
    expiresAtSource: input.expiresAtSource ?? null,
    source: input.source,
    referenceId: input.referenceId,
    originalLedgerId: input.originalLedgerId ?? null,
    reason: input.reason ?? null,
    actor: input.actor ? { type: input.actor.type, id: input.actor.id } : null,
    lotId: input.lotId ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}
