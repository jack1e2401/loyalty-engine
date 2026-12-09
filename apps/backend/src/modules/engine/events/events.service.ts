import type { LoyaltyEventStatus, Prisma } from "../../../generated/prisma/client.js";
import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";
import { earnPointsInTx } from "../../loyalty/points/points.mutations.js";
import { resolveExpiryFromPolicyVersion } from "../../loyalty/points/points.policy-bridge.js";
import { lockWalletForUpdate } from "../../loyalty/points/points.repository.js";
import { reversePointsInTx } from "../../loyalty/points/points.reversal.js";
import { delayWithJitter, isRetryableDbConcurrencyError } from "../../loyalty/points/points.tx.js";
import { evaluateEarnPreview } from "../../loyalty/program/program.evaluator.js";
import { findActiveProgramPolicyInTx } from "../../loyalty/program/program.repository.js";
import {
  lockMembershipForUpdateByCustomerId,
  lockProgramForShareByMerchantId,
} from "../../loyalty/tiers/tiers.locks.js";
import { computeOrderPaidQualificationDelta } from "../../loyalty/tiers/tiers.math.js";
import {
  applyOrderPaidQualificationInTx,
  applyOrderRefundedQualificationInTx,
  ensureProgramSeasonCurrentInTx,
  insertTierHistoryInTx,
  type PendingTierHistoryInsert,
} from "../../loyalty/tiers/tiers.service.js";
import {
  evaluateMissionsForEventInTx,
  reverseMissionsForOrderRefundInTx,
} from "../../loyalty/missions/missions.engine.js";
import type {
  MissionEventEffect,
  MissionRefundEffect,
} from "../../loyalty/missions/missions.types.js";
import { identifyCustomerInTx } from "../customers/customers.repository.js";
import {
  buildEventBusinessKey,
  buildEventPointBusinessKey,
  computeEventPayloadHash,
  toCanonicalEventPayload,
} from "./events.hash.js";
import { engineEventsRepository, toEventResponseDto } from "./events.repository.js";
import type { PaginationParams } from "../../../lib/pagination.js";
import type {
  CanonicalOrderPaidPayload,
  CheckinEventInput,
  CustomEventInput,
  EventEngineHooks,
  EventResponseDto,
  EventResultPayload,
  LoyaltyEventDetailDto,
  LoyaltyEventQueryFilter,
  OrderPaidEventInput,
  OrderPaidNoOpResult,
  OrderPaidProcessedResult,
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

interface EventTxOutcome {
  customerId: number;
  businessKey: string;
  orderId: string | null;
  status: LoyaltyEventStatus;
  ledgerId: number | null;
  result: EventResultPayload;
  historyInsert: PendingTierHistoryInsert | null;
  replayedEventDto?: EventResponseDto;
}

async function checkCommittedEventInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  customerId: number,
  input: ProcessEventInput,
  businessKey: string,
): Promise<EventTxOutcome | null> {
  // Current read on LoyaltyEvent after acquiring PointWallet lock to prevent REPEATABLE READ stale replay/conflict.
  const committedByEventId = await tx.$queryRaw<
    Array<{
      id: number | bigint;
      eventId: string;
      type: ProcessEventInput["type"];
      payloadHash: string;
      status: LoyaltyEventStatus;
      ledgerId: number | bigint | null;
      result: unknown;
    }>
  >`
    SELECT id, eventId, type, payloadHash, status, ledgerId, result
    FROM LoyaltyEvent
    WHERE merchantId = ${merchantId} AND eventId = ${input.eventId}
    LIMIT 1
    FOR SHARE
  `;
  if (committedByEventId[0]) {
    const row = committedByEventId[0];
    if (row.payloadHash === computeEventPayloadHash(toCanonicalEventPayload(input))) {
      const parsedResult = (typeof row.result === "string" ? JSON.parse(row.result) : row.result) as EventResultPayload;
      return {
        customerId,
        businessKey,
        orderId: input.type === "ORDER_PAID" || input.type === "ORDER_REFUNDED" ? input.data.orderId : null,
        status: row.status,
        ledgerId: row.ledgerId === null ? null : Number(row.ledgerId),
        result: parsedResult,
        historyInsert: null,
        replayedEventDto: {
          eventId: row.eventId,
          type: row.type,
          status: row.status,
          result: parsedResult,
        },
      };
    }
    throw new HttpError(409, "EVENT_ID_CONFLICT", false);
  }
  const committedByBusiness = await tx.$queryRaw<Array<{ id: number | bigint }>>`
    SELECT id
    FROM LoyaltyEvent
    WHERE merchantId = ${merchantId} AND type = ${input.type} AND businessKey = ${businessKey}
    LIMIT 1
    FOR SHARE
  `;
  if (committedByBusiness[0]) {
    throw new HttpError(409, "DUPLICATE_BUSINESS_EVENT", false);
  }
  return null;
}

async function handleOrderPaidInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  apiKeyId: number,
  input: OrderPaidEventInput,
  effectiveNow: Date,
): Promise<EventTxOutcome> {
  const lockedProgram = await ensureProgramSeasonCurrentInTx(tx, merchantId, effectiveNow);
  if (!lockedProgram || lockedProgram.activeVersionId === null) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const policy = await findActiveProgramPolicyInTx(tx, merchantId, lockedProgram);
  if (!policy) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const identified = await identifyCustomerInTx(
    tx,
    merchantId,
    { externalCustomerId: input.externalCustomerId },
    effectiveNow,
  );
  const customerId = identified.customer.id;
  const businessKey = buildEventBusinessKey(input);
  // Enforce strict lock order: LoyaltyProgram -> PointWallet -> LoyaltyMembership -> Mission -> MissionProgress.
  await lockWalletForUpdate(tx, merchantId, customerId, false);
  const replayed = await checkCommittedEventInTx(tx, merchantId, customerId, input, businessKey);
  if (replayed) return replayed;

  const lockedMembership = await lockMembershipForUpdateByCustomerId(tx, policy.programId, customerId);
  if (!lockedMembership) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const currentTier =
    policy.config.qualification.mode === "NONE" || lockedMembership.tierId === null
      ? null
      : (policy.tiers.find((t) => t.id === lockedMembership.tierId) ?? null);
  const tierCode = currentTier?.code ?? null;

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

  const qualificationDelta = computeOrderPaidQualificationDelta({
    mode: policy.config.qualification.mode,
    sources: policy.config.qualification.sources,
    breakdown,
    paidAmount: input.data.amount,
    currency: input.data.currency,
  });

  const expiresAt = resolveExpiryFromPolicyVersion(
    { expirationMode: policy.expirationMode, expiryDays: policy.expiryDays },
    effectiveNow,
  );

  if (totalPoints.isZero()) {
    const tierOutcome = await applyOrderPaidQualificationInTx(tx, {
      membership: lockedMembership,
      mode: policy.config.qualification.mode,
      policyVersion: policy.version,
      tiers: policy.tiers,
      currentSeasonNumber: policy.currentSeasonNumber,
      delta: qualificationDelta,
      effectiveNow,
    });
    const missionEffects = await evaluateMissionsForEventInTx(tx, {
      merchantId,
      customerId,
      apiKeyId,
      eventId: input.eventId,
      eventType: "ORDER_PAID",
      orderAmount: input.data.amount,
      orderCurrency: input.data.currency,
      expiresAt,
      effectiveNow,
    });
    return {
      customerId,
      businessKey,
      orderId: input.data.orderId,
      status: "NO_OP",
      ledgerId: null,
      result: {
        earnedPoints: "0",
        expiresAt: null,
        ledgerId: null,
        reason: "ZERO_POINTS",
        qualification: tierOutcome.effect,
        ...(missionEffects.length > 0 ? { missionEffects } : {}),
      },
      historyInsert: tierOutcome.historyInsert,
    };
  }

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

  const tierOutcome = await applyOrderPaidQualificationInTx(tx, {
    membership: lockedMembership,
    mode: policy.config.qualification.mode,
    policyVersion: policy.version,
    tiers: policy.tiers,
    currentSeasonNumber: policy.currentSeasonNumber,
    delta: qualificationDelta,
    effectiveNow,
  });

  const missionEffects = await evaluateMissionsForEventInTx(tx, {
    merchantId,
    customerId,
    apiKeyId,
    eventId: input.eventId,
    eventType: "ORDER_PAID",
    orderAmount: input.data.amount,
    orderCurrency: input.data.currency,
    expiresAt,
    effectiveNow,
  });

  return {
    customerId,
    businessKey,
    orderId: input.data.orderId,
    status: "PROCESSED",
    ledgerId: earnResult.ledgerId,
    result: {
      earnedPoints: earnResult.amount,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
      ledgerId: String(earnResult.ledgerId),
      qualification: tierOutcome.effect,
      ...(missionEffects.length > 0 ? { missionEffects } : {}),
    },
    historyInsert: tierOutcome.historyInsert,
  };
}

async function handleOrderRefundedInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  apiKeyId: number,
  input: OrderRefundedEventInput,
  effectiveNow: Date,
): Promise<EventTxOutcome> {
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

  const lockedProgram = await ensureProgramSeasonCurrentInTx(tx, merchantId, effectiveNow);
  if (!lockedProgram || lockedProgram.activeVersionId === null) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const policy = await findActiveProgramPolicyInTx(tx, merchantId, lockedProgram);
  if (!policy) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const customerId = paidEvent.customerId;
  const businessKey = buildEventBusinessKey(input);
  // Enforce strict lock order: LoyaltyProgram -> PointWallet -> LoyaltyMembership -> Mission -> MissionProgress.
  await lockWalletForUpdate(tx, merchantId, customerId, false);
  const replayed = await checkCommittedEventInTx(tx, merchantId, customerId, input, businessKey);
  if (replayed) return replayed;

  const lockedMembership = await lockMembershipForUpdateByCustomerId(tx, policy.programId, customerId);
  if (!lockedMembership) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const paidResult = paidEvent.result as unknown as OrderPaidProcessedResult | OrderPaidNoOpResult;
  const paidMissionEffects: readonly MissionEventEffect[] = paidResult.missionEffects ?? [];

  if (paidEvent.status === "NO_OP") {
    const tierOutcome = await applyOrderRefundedQualificationInTx(tx, {
      membership: lockedMembership,
      mode: policy.config.qualification.mode,
      policyVersion: policy.version,
      tiers: policy.tiers,
      currentSeasonNumber: policy.currentSeasonNumber,
      paidQualification: paidResult.qualification,
      effectiveNow,
    });
    const missionEffects: MissionRefundEffect[] =
      paidMissionEffects.length > 0
        ? await reverseMissionsForOrderRefundInTx(tx, {
            merchantId,
            customerId,
            apiKeyId,
            refundEventId: input.eventId,
            paidMissionEffects,
            effectiveNow,
          })
        : [];
    return {
      customerId,
      businessKey,
      orderId: input.data.orderId,
      status: "NO_OP",
      ledgerId: null,
      result: {
        reversedPoints: "0",
        ledgerId: null,
        originalLedgerId: null,
        reason: "ORIGINAL_PAID_NO_OP",
        qualification: tierOutcome.effect,
        ...(missionEffects.length > 0 ? { missionEffects } : {}),
      },
      historyInsert: tierOutcome.historyInsert,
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

  const tierOutcome = await applyOrderRefundedQualificationInTx(tx, {
    membership: lockedMembership,
    mode: policy.config.qualification.mode,
    policyVersion: policy.version,
    tiers: policy.tiers,
    currentSeasonNumber: policy.currentSeasonNumber,
    paidQualification: paidResult.qualification,
    effectiveNow,
  });

  const missionEffects: MissionRefundEffect[] =
    paidMissionEffects.length > 0
      ? await reverseMissionsForOrderRefundInTx(tx, {
          merchantId,
          customerId,
          apiKeyId,
          refundEventId: input.eventId,
          paidMissionEffects,
          effectiveNow,
        })
      : [];

  const reversedMagnitude = FixedDecimal.ZERO.sub(FixedDecimal.parse(reverseResult.amount)).toString();
  return {
    customerId,
    businessKey,
    orderId: input.data.orderId,
    status: "PROCESSED",
    ledgerId: reverseResult.ledgerId,
    result: {
      reversedPoints: reversedMagnitude,
      ledgerId: String(reverseResult.ledgerId),
      originalLedgerId: String(originalLedgerId),
      qualification: tierOutcome.effect,
      ...(missionEffects.length > 0 ? { missionEffects } : {}),
    },
    historyInsert: tierOutcome.historyInsert,
  };
}

async function handleMissionOnlyEventInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  apiKeyId: number,
  input: CheckinEventInput | CustomEventInput,
  effectiveNow: Date,
): Promise<EventTxOutcome> {
  const lockedProgram = await ensureProgramSeasonCurrentInTx(tx, merchantId, effectiveNow);
  if (!lockedProgram || lockedProgram.activeVersionId === null) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const policy = await findActiveProgramPolicyInTx(tx, merchantId, lockedProgram);
  if (!policy) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED", false);
  }

  const customer = await tx.customer.findUnique({
    where: {
      merchantId_externalCustomerId: {
        merchantId,
        externalCustomerId: input.externalCustomerId,
      },
    },
    select: { id: true },
  });
  if (!customer) {
    throw new HttpError(404, "CUSTOMER_NOT_FOUND", false);
  }

  const customerId = customer.id;
  const businessKey = buildEventBusinessKey(input, customerId, effectiveNow);

  // Enforce strict lock order: LoyaltyProgram -> PointWallet -> Mission -> MissionProgress.
  await lockWalletForUpdate(tx, merchantId, customerId, false);
  const replayed = await checkCommittedEventInTx(tx, merchantId, customerId, input, businessKey);
  if (replayed) return replayed;

  const expiresAt = resolveExpiryFromPolicyVersion(
    { expirationMode: policy.expirationMode, expiryDays: policy.expiryDays },
    effectiveNow,
  );

  const missionEffects = await evaluateMissionsForEventInTx(tx, {
    merchantId,
    customerId,
    apiKeyId,
    eventId: input.eventId,
    eventType: input.type,
    customEventName: input.type === "CUSTOM_EVENT" ? input.data.eventName : undefined,
    expiresAt,
    effectiveNow,
  });

  return {
    customerId,
    businessKey,
    orderId: null,
    status: "PROCESSED",
    ledgerId: null,
    result: { missionEffects },
    historyInsert: null,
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

    let lastReceivedAt: Date | null = null;

    for (let attempt = 1; attempt <= DEFAULT_MAX_RETRIES; attempt += 1) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            const receivedAt = hooks?.now ? hooks.now() : new Date();
            lastReceivedAt = receivedAt;
            // Acquire LoyaltyProgram FOR SHARE BEFORE any snapshot read so REPEATABLE READ
            // never straddles a concurrent policy activation or reset (without resetting on replay).
            await lockProgramForShareByMerchantId(tx, merchantId);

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

            if (input.type !== "CHECKIN") {
              const existingByBusiness = await engineEventsRepository.findByBusinessKey(
                tx,
                merchantId,
                input.type,
                buildEventBusinessKey(input),
              );
              if (existingByBusiness) {
                throw new HttpError(409, "DUPLICATE_BUSINESS_EVENT", false);
              }
            }

            let outcome: EventTxOutcome;

            switch (input.type) {
              case "ORDER_PAID":
                outcome = await handleOrderPaidInTx(tx, merchantId, apiKeyId, input, receivedAt);
                break;
              case "ORDER_REFUNDED":
                outcome = await handleOrderRefundedInTx(tx, merchantId, apiKeyId, input, receivedAt);
                break;
              case "CHECKIN":
              case "CUSTOM_EVENT":
                outcome = await handleMissionOnlyEventInTx(tx, merchantId, apiKeyId, input, receivedAt);
                break;
            }

            if (outcome.replayedEventDto) {
              return outcome.replayedEventDto;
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
              orderId: outcome.orderId,
              businessKey: outcome.businessKey,
              payloadHash,
              payload: canonicalPayload,
              status: outcome.status,
              ledgerId: outcome.ledgerId,
              result: outcome.result,
              occurredAt: input.occurredAt,
              receivedAt,
              processedAt,
            });

            if (outcome.historyInsert) {
              await insertTierHistoryInTx(tx, outcome.historyInsert, created.id);
            }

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

          let lookupBusinessKey: string | null = null;
          if (input.type !== "CHECKIN") {
            lookupBusinessKey = buildEventBusinessKey(input);
          } else if (lastReceivedAt !== null) {
            const customer = await prisma.customer.findUnique({
              where: {
                merchantId_externalCustomerId: {
                  merchantId,
                  externalCustomerId: input.externalCustomerId,
                },
              },
              select: { id: true },
            });
            if (customer) {
              lookupBusinessKey = buildEventBusinessKey(input, customer.id, lastReceivedAt);
            }
          }

          if (lookupBusinessKey !== null) {
            const winnerByBusiness = await engineEventsRepository.findByBusinessKey(
              prisma,
              merchantId,
              input.type,
              lookupBusinessKey,
            );
            if (winnerByBusiness) {
              throw new HttpError(409, "DUPLICATE_BUSINESS_EVENT", false);
            }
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
