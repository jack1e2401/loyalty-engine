import type { RequestHandler } from "express";
import { HttpError } from "../../../lib/http-error.js";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { readRouteId } from "../../../lib/request-params.js";
import {
  pointEngineService,
  resolvePositiveAdjustExpiryFromPolicy,
} from "./points.service.js";
import { RESERVED_DOMAIN_SOURCES, type PointMutationResult } from "./points.types.js";
import {
  readAdjustPayload,
  readBurnPayload,
  readBusinessKey,
  readEarnPayload,
  readLedgerQueryFilter,
  readLotQueryFilter,
  readReversePayload,
  readSummaryQueryFilter,
} from "./points.validation.js";

function sendMutationResponse(
  response: Parameters<RequestHandler>[1],
  result: PointMutationResult,
): void {
  if (result.replayed) {
    response.setHeader("Idempotency-Replayed", "true");
    response.status(200).json(result);
    return;
  }
  response.status(201).json(result);
}

// ── Engine Plane (API Key) ──────────────────────────────────────────────────

export const engineGetBalance: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const customerId = readRouteId(request.params.customerId);
  const balance = await pointEngineService.getBalance(merchantId, customerId);
  response.json(balance);
};

export const engineGetLedger: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const customerId = readRouteId(request.params.customerId);
  const query = request.query as Record<string, unknown>;
  const filter = readLedgerQueryFilter(query);
  const pagination = readPaginationQuery(query);
  const ledger = await pointEngineService.getLedger(merchantId, customerId, filter, pagination);
  response.json(ledger);
};

export const engineGetLots: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const customerId = readRouteId(request.params.customerId);
  const query = request.query as Record<string, unknown>;
  const filter = readLotQueryFilter(query);
  const pagination = readPaginationQuery(query);
  const lots = await pointEngineService.getLots(merchantId, customerId, filter, pagination);
  response.json(lots);
};

function assertNotReservedDomainSource(source: string): void {
  if (RESERVED_DOMAIN_SOURCES.has(source.trim().toUpperCase())) {
    throw new HttpError(409, "DOMAIN_OWNED_LEDGER", false);
  }
}

export const engineEarnPoints: RequestHandler = async (request, response) => {
  const apiKey = response.locals.apiKey!;
  const customerId = readRouteId(request.params.customerId);
  const idempotencyKey = readBusinessKey(request.header("idempotency-key"));
  const payload = readEarnPayload(request.body);
  assertNotReservedDomainSource(payload.source);

  const result = await pointEngineService.earn({
    merchantId: apiKey.merchantId,
    customerId,
    amount: payload.amount,
    expiresAt: payload.expiresAt,
    source: payload.source,
    referenceId: payload.referenceId,
    idempotencyKey,
    actor: { type: "API_KEY", id: apiKey.id, label: apiKey.keyPrefix },
    callerMetadata: payload.callerMetadata,
  });

  sendMutationResponse(response, result);
};

export const engineBurnPoints: RequestHandler = async (request, response) => {
  const apiKey = response.locals.apiKey!;
  const customerId = readRouteId(request.params.customerId);
  const idempotencyKey = readBusinessKey(request.header("idempotency-key"));
  const payload = readBurnPayload(request.body);
  assertNotReservedDomainSource(payload.source);

  const result = await pointEngineService.burn({
    merchantId: apiKey.merchantId,
    customerId,
    amount: payload.amount,
    source: payload.source,
    referenceId: payload.referenceId,
    idempotencyKey,
    actor: { type: "API_KEY", id: apiKey.id, label: apiKey.keyPrefix },
    callerMetadata: payload.callerMetadata,
  });

  sendMutationResponse(response, result);
};

export const engineReversePoints: RequestHandler = async (request, response) => {
  const apiKey = response.locals.apiKey!;
  const customerId = readRouteId(request.params.customerId);
  const idempotencyKey = readBusinessKey(request.header("idempotency-key"));
  const payload = readReversePayload(request.body);
  assertNotReservedDomainSource(payload.source);

  const result = await pointEngineService.reverse({
    merchantId: apiKey.merchantId,
    customerId,
    originalLedgerId: payload.originalLedgerId,
    source: payload.source,
    referenceId: payload.referenceId,
    idempotencyKey,
    reason: payload.reason,
    actor: { type: "API_KEY", id: apiKey.id, label: apiKey.keyPrefix },
  });

  sendMutationResponse(response, result);
};

// ── Control Plane (Merchant JWT) ────────────────────────────────────────────

export const merchantGetBalance: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const customerId = readRouteId(request.params.customerId);
  const balance = await pointEngineService.getBalance(merchantId, customerId);
  response.json(balance);
};

export const merchantGetLedger: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const customerId = readRouteId(request.params.customerId);
  const query = request.query as Record<string, unknown>;
  const filter = readLedgerQueryFilter(query);
  const pagination = readPaginationQuery(query);
  const ledger = await pointEngineService.getLedger(merchantId, customerId, filter, pagination);
  response.json(ledger);
};

export const merchantGetLots: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const customerId = readRouteId(request.params.customerId);
  const query = request.query as Record<string, unknown>;
  const filter = readLotQueryFilter(query);
  const pagination = readPaginationQuery(query);
  const lots = await pointEngineService.getLots(merchantId, customerId, filter, pagination);
  response.json(lots);
};

export const merchantAdjustPoints: RequestHandler = async (request, response) => {
  const user = response.locals.user;
  const merchantId = user.merchantId!;
  const customerId = readRouteId(request.params.customerId);
  const idempotencyKey = readBusinessKey(request.header("idempotency-key"));
  const payload = readAdjustPayload(request.body);
  assertNotReservedDomainSource(payload.source);

  let resolvedExpiresAt: Date | null = null;
  let expiresAtSource: "EXPLICIT" | "POLICY_DEFAULT" | "NONE" = "NONE";

  if (payload.amount.isPositive()) {
    if (payload.expiresAt !== undefined) {
      resolvedExpiresAt = payload.expiresAt;
      expiresAtSource = "EXPLICIT";
    } else {
      // Control Plane resolves policy fallback BEFORE entering the Point Engine lock/transaction.
      resolvedExpiresAt = await resolvePositiveAdjustExpiryFromPolicy(merchantId);
      expiresAtSource = "POLICY_DEFAULT";
    }
  }

  const result = await pointEngineService.adjust({
    merchantId,
    customerId,
    amount: payload.amount,
    expiresAt: resolvedExpiresAt,
    expiresAtSource,
    source: payload.source,
    referenceId: payload.referenceId,
    idempotencyKey,
    reason: payload.reason,
    actor: { type: "MERCHANT_USER", id: user.id, label: user.email },
  });

  sendMutationResponse(response, result);
};

export const merchantReversePoints: RequestHandler = async (request, response) => {
  const user = response.locals.user;
  const merchantId = user.merchantId!;
  const customerId = readRouteId(request.params.customerId);
  const idempotencyKey = readBusinessKey(request.header("idempotency-key"));
  const payload = readReversePayload(request.body);
  assertNotReservedDomainSource(payload.source);

  const result = await pointEngineService.reverse({
    merchantId,
    customerId,
    originalLedgerId: payload.originalLedgerId,
    source: payload.source,
    referenceId: payload.referenceId,
    idempotencyKey,
    reason: payload.reason,
    actor: { type: "MERCHANT_USER", id: user.id, label: user.email },
  });

  sendMutationResponse(response, result);
};

export const merchantGetMerchantLedger: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const query = request.query as Record<string, unknown>;
  const filter = readLedgerQueryFilter(query);
  const pagination = readPaginationQuery(query);
  const ledger = await pointEngineService.getMerchantLedger(merchantId, filter, pagination);
  response.json(ledger);
};

export const merchantGetMerchantSummary: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const query = request.query as Record<string, unknown>;
  const filter = readSummaryQueryFilter(query);
  const summary = await pointEngineService.getMerchantSummary(merchantId, filter);
  response.json(summary);
};
