import type { LoyaltyEventStatus, Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";
import { earnPointsInTx } from "../../loyalty/points/points.mutations.js";
import { resolveExpiryFromPolicyVersion } from "../../loyalty/points/points.policy-bridge.js";
import { reversePointsInTx } from "../../loyalty/points/points.reversal.js";
import { delayWithJitter, isRetryableDbConcurrencyError } from "../../loyalty/points/points.tx.js";
import { evaluateEarnPreview } from "../../loyalty/program/program.evaluator.js";
import { findActiveProgramPolicyInTx } from "../../loyalty/program/program.repository.js";
import { identifyCustomerInTx } from "../customers/customers.repository.js";
import { buildEventPointBusinessKey, computeEventPayloadHash, toCanonicalEventPayload } from "./events.hash.js";
import { engineEventsRepository, toEventResponseDto } from "./events.repository.js";
import type { PaginationParams } from "../../../lib/pagination.js";
import type {
  CanonicalOrderPaidPayload,
  EventEngineHooks,
  EventResponseDto,
  EventResultPayload,
  LoyaltyEventDetailDto,
  LoyaltyEventQueryFilter,
  OrderPaidEventInput,
  OrderRefundedEventInput,
  ProcessEventInput,
} from "./events.types.js";

const DEFAULT_MAX_RETRIES = 5;
const TX_MAX_WAIT_MS = 10_000;
const TX_TIMEOUT_MS = 15_000;
const EVENT_SOURCE = "EVENT_ENGINE";

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function mapPointConflictError(error: unknown): never {
  if (error instanceof HttpError) {
    if (error.statusCode === 409) {
      throw new HttpError(409, "POINT_OPERATION_CONFLICT", false);
    }
    throw error;
  }
  throw error;
}

async function handleOrderPaidInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  apiKeyId: number,
  input: OrderPaidEventInput,
  effectiveNow: Date,
): Promise<{ customerId: number; status: LoyaltyEventStatus; ledgerId: number | null; result: EventResultPayload }> {
  const policy = await findActiveProgramPolicyInTx(tx, merchantId);
  if (!policy) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const identified = await identifyCustomerInTx(tx, merchantId, {
    externalCustomerId: input.externalCustomerId,
  });
  const customerId = identified.customer.id;
  const tierCode =
    policy.config.qualification.mode === "NONE" ? null : (identified.membership?.tier?.code ?? null);

  const breakdown = evaluateEarnPreview(
    policy.config,
    {
      policySource: "ACTIVE",
      tierCode,
      transaction: {
        amount: input.data.amount.toString(),
        channel: null,
        externalBranchId: null,
      },
      evaluationAt: effectiveNow,
    },
    policy.version,
  );

  const totalPoints = FixedDecimal.parse(breakdown.totalPoints);
  if (totalPoints.isNegative()) {
    throw new HttpError(500, "INTERNAL_ERROR", true);
  }

  if (totalPoints.isZero()) {
    return {
      customerId,
      status: "NO_OP",
      ledgerId: null,
      result: {
        earnedPoints: "0",
        expiresAt: null,
        ledgerId: null,
        reason: "ZERO_POINTS",
      },
    };
  }

  const expiresAt = resolveExpiryFromPolicyVersion(
    { expirationMode: policy.expirationMode, expiryDays: policy.expiryDays },
    effectiveNow,
  );

  let earnResult;
  try {
    earnResult = await earnPointsInTx(
      tx,
      {
        merchantId,
        customerId,
        amount: totalPoints,
        expiresAt,
        source: EVENT_SOURCE,
        referenceId: input.data.orderId,
        idempotencyKey: buildEventPointBusinessKey("earn", input.data.orderId),
        actor: { type: "API_KEY", id: apiKeyId },
        callerMetadata: {
          eventId: input.eventId,
          eventType: input.type,
        },
      },
      { now: () => effectiveNow },
    );
  } catch (error) {
    mapPointConflictError(error);
  }

  return {
    customerId,
    status: "PROCESSED",
    ledgerId: earnResult.ledgerId,
    result: {
      earnedPoints: earnResult.amount,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
      ledgerId: String(earnResult.ledgerId),
    },
  };
}

async function handleOrderRefundedInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  apiKeyId: number,
  input: OrderRefundedEventInput,
  effectiveNow: Date,
): Promise<{ customerId: number; status: LoyaltyEventStatus; ledgerId: number | null; result: EventResultPayload }> {
  const paidEvent = await engineEventsRepository.findByBusinessKey(
    tx,
    merchantId,
    "ORDER_PAID",
    input.data.orderId,
  );
  if (!paidEvent) {
    throw new HttpError(409, "ORIGINAL_EVENT_NOT_FOUND", true);
  }

  const paidPayload = paidEvent.payload as CanonicalOrderPaidPayload;
  const paidAmount = FixedDecimal.parse(paidPayload.data.amount);
  if (
    paidPayload.externalCustomerId !== input.externalCustomerId ||
    paidPayload.data.currency !== input.data.currency ||
    !paidAmount.eq(input.data.refundAmount)
  ) {
    throw new HttpError(409, "REFUND_MISMATCH", false);
  }

  const customerId = paidEvent.customerId;
  if (paidEvent.status === "NO_OP") {
    return {
      customerId,
      status: "NO_OP",
      ledgerId: null,
      result: {
        reversedPoints: "0",
        ledgerId: null,
        originalLedgerId: null,
        reason: "ORIGINAL_PAID_NO_OP",
      },
    };
  }

  if (paidEvent.ledgerId === null) {
    throw new HttpError(500, "INTERNAL_ERROR", true);
  }

  const originalLedgerId = paidEvent.ledgerId;
  let reverseResult;
  try {
    reverseResult = await reversePointsInTx(
      tx,
      {
        merchantId,
        customerId,
        originalLedgerId,
        source: EVENT_SOURCE,
        referenceId: input.data.orderId,
        idempotencyKey: buildEventPointBusinessKey("reverse", input.data.orderId),
        reason: "ORDER_REFUNDED",
        actor: { type: "API_KEY", id: apiKeyId },
      },
      { now: () => effectiveNow },
    );
  } catch (error) {
    mapPointConflictError(error);
  }

  const reversedMagnitude = FixedDecimal.ZERO.sub(FixedDecimal.parse(reverseResult.amount)).toString();
  return {
    customerId,
    status: "PROCESSED",
    ledgerId: reverseResult.ledgerId,
    result: {
      reversedPoints: reversedMagnitude,
      ledgerId: String(reverseResult.ledgerId),
      originalLedgerId: String(originalLedgerId),
    },
  };
}

export const engineEventsService = {
  async processEvent(
    merchantId: number,
    apiKeyId: number,
    input: ProcessEventInput,
    hooks?: EventEngineHooks,
  ): Promise<EventResponseDto> {
    const canonicalPayload = toCanonicalEventPayload(input);
    const payloadHash = computeEventPayloadHash(canonicalPayload);

    for (let attempt = 1; attempt <= DEFAULT_MAX_RETRIES; attempt += 1) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            const existingByEventId = await engineEventsRepository.findByEventId(
              tx,
              merchantId,
              input.eventId,
            );
            if (existingByEventId) {
              if (existingByEventId.payloadHash === payloadHash) {
                return toEventResponseDto(existingByEventId);
              }
              throw new HttpError(409, "EVENT_ID_CONFLICT", false);
            }

            const existingByBusiness = await engineEventsRepository.findByBusinessKey(
              tx,
              merchantId,
              input.type,
              input.data.orderId,
            );
            if (existingByBusiness) {
              throw new HttpError(409, "DUPLICATE_BUSINESS_EVENT", false);
            }

            const receivedAt = hooks?.now ? hooks.now() : new Date();
            let outcome: {
              customerId: number;
              status: LoyaltyEventStatus;
              ledgerId: number | null;
              result: EventResultPayload;
            };

            switch (input.type) {
              case "ORDER_PAID":
                outcome = await handleOrderPaidInTx(tx, merchantId, apiKeyId, input, receivedAt);
                break;
              case "ORDER_REFUNDED":
                outcome = await handleOrderRefundedInTx(tx, merchantId, apiKeyId, input, receivedAt);
                break;
            }

            if (hooks?.afterPointMutationBeforeJournal) {
              await hooks.afterPointMutationBeforeJournal();
            }

            const processedAt = hooks?.now ? hooks.now() : new Date();
            const created = await engineEventsRepository.createInTx(tx, {
              merchantId,
              customerId: outcome.customerId,
              eventId: input.eventId,
              type: input.type,
              orderId: input.data.orderId,
              payloadHash,
              payload: canonicalPayload,
              status: outcome.status,
              ledgerId: outcome.ledgerId,
              result: outcome.result,
              occurredAt: input.occurredAt,
              receivedAt,
              processedAt,
            });

            return toEventResponseDto(created);
          },
          { maxWait: TX_MAX_WAIT_MS, timeout: TX_TIMEOUT_MS },
        );
      } catch (error) {
        if (error instanceof HttpError) {
          throw error;
        }

        if (isUniqueConstraintError(error)) {
          const winnerByEventId = await engineEventsRepository.findByEventId(
            prisma,
            merchantId,
            input.eventId,
          );
          if (winnerByEventId) {
            if (winnerByEventId.payloadHash === payloadHash) {
              return toEventResponseDto(winnerByEventId);
            }
            throw new HttpError(409, "EVENT_ID_CONFLICT", false);
          }

          const winnerByBusiness = await engineEventsRepository.findByBusinessKey(
            prisma,
            merchantId,
            input.type,
            input.data.orderId,
          );
          if (winnerByBusiness) {
            throw new HttpError(409, "DUPLICATE_BUSINESS_EVENT", false);
          }

          if (attempt < DEFAULT_MAX_RETRIES) {
            await delayWithJitter(attempt);
            continue;
          }
          throw new HttpError(503, "RETRYABLE_PROCESSING_ERROR", true);
        }

        if (isRetryableDbConcurrencyError(error)) {
          if (attempt < DEFAULT_MAX_RETRIES) {
            await delayWithJitter(attempt);
            continue;
          }
          throw new HttpError(503, "RETRYABLE_PROCESSING_ERROR", true);
        }

        throw error;
      }
    }

    throw new HttpError(503, "RETRYABLE_PROCESSING_ERROR", true);
  },

  async getEventStatus(merchantId: number, eventId: string): Promise<EventResponseDto> {
    const found = await engineEventsRepository.findByEventId(prisma, merchantId, eventId);
    if (!found) {
      throw new HttpError(404, "EVENT_NOT_FOUND", false);
    }
    return toEventResponseDto(found);
  },

  async listMerchantEvents(
    merchantId: number,
    filter: LoyaltyEventQueryFilter,
    pagination: PaginationParams,
  ) {
    return engineEventsRepository.findMany(merchantId, filter, pagination);
  },

  async getMerchantEventDetail(
    merchantId: number,
    eventId: string,
  ): Promise<LoyaltyEventDetailDto> {
    const detail = await engineEventsRepository.findDetailByEventId(merchantId, eventId);
    if (!detail) {
      throw new HttpError(404, "EVENT_NOT_FOUND");
    }
    return detail;
  },
};
