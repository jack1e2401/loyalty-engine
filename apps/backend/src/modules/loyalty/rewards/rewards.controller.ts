import type { RequestHandler } from "express";
import { HttpError } from "../../../lib/http-error.js";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { prisma } from "../../../lib/prisma.js";
import { readRouteId } from "../../../lib/request-params.js";
import {
  createReward,
  exchangeReward,
  getRedemptionById,
  getRewardById,
  updateReward,
} from "./rewards.exchange.js";
import { recoverPendingProviderOperationsBatch } from "./rewards.recovery.js";
import { listRedemptions, listRewards, listVouchers, mapVoucherToDto } from "./rewards.repository.js";
import {
  readCancelVoucherPayload,
  readCreateRewardPayload,
  readExchangePayload,
  readIdempotencyKey,
  readOptionalIdempotencyKey,
  readRedeemVoucherPayload,
  readRedemptionListFilter,
  readRewardListFilter,
  readUpdateRewardPayload,
  readValidateVoucherPayload,
  readVoucherListFilter,
} from "./rewards.validation.js";
import { cancelVoucher, redeemVoucher, validateVoucher } from "./rewards.vouchers.js";

// ── Merchant Control Plane (JWT) ─────────────────────────────────────────────

export const merchantListRewards: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const query = request.query as Record<string, unknown>;
  const filter = readRewardListFilter(query);
  const pagination = readPaginationQuery(query);
  const result = await listRewards(merchantId, filter, pagination);
  response.json(result);
};

export const merchantCreateReward: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const input = readCreateRewardPayload(merchantId, request.body);
  const created = await createReward(input);
  response.status(201).json(created);
};

export const merchantGetReward: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const rewardId = readRouteId(request.params.rewardId);
  const reward = await getRewardById(merchantId, rewardId);
  response.json(reward);
};

export const merchantUpdateReward: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const rewardId = readRouteId(request.params.rewardId);
  const raw = readUpdateRewardPayload(request.body);
  const updated = await updateReward(merchantId, rewardId, raw);
  response.json(updated);
};

export const merchantListRedemptions: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const query = request.query as Record<string, unknown>;
  const filter = readRedemptionListFilter(query);
  const pagination = readPaginationQuery(query);
  const result = await listRedemptions(merchantId, filter, pagination);
  response.json(result);
};

export const merchantGetRedemption: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const redemptionId = readRouteId(request.params.redemptionId);
  const redemption = await getRedemptionById(merchantId, redemptionId);
  response.json(redemption);
};

export const merchantRunRecovery: RequestHandler = async (_request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const result = await recoverPendingProviderOperationsBatch(50, undefined, merchantId);
  response.json(result);
};

export const merchantListVouchers: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const query = request.query as Record<string, unknown>;
  const filter = readVoucherListFilter(query);
  const pagination = readPaginationQuery(query);
  const result = await listVouchers(merchantId, filter, pagination);
  response.json(result);
};

export const merchantGetVoucher: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const voucherId = readRouteId(request.params.voucherId);
  const row = await prisma.voucher.findFirst({
    where: { id: voucherId, merchantId },
  });
  if (!row) {
    throw new HttpError(404, "VOUCHER_NOT_FOUND");
  }
  response.json(mapVoucherToDto(row));
};

export const merchantCancelVoucher: RequestHandler = async (request, response) => {
  const user = response.locals.user;
  const merchantId = user.merchantId!;
  const voucherId = readRouteId(request.params.voucherId);
  const idempotencyKey = readOptionalIdempotencyKey(request.header("idempotency-key"));
  const payload = readCancelVoucherPayload(request.body);

  const result = await cancelVoucher({
    merchantId,
    voucherId,
    reason: payload.reason,
    idempotencyKey,
    actor: { type: "MERCHANT_USER", id: user.id, label: user.email },
  });

  if (result.replayed) {
    response.setHeader("Idempotency-Replayed", "true");
    response.status(200).json(result);
    return;
  }
  if (result.pending) {
    response.status(202).json(result);
    return;
  }
  response.status(200).json(result);
};

// ── Trusted Engine API (API Key) ─────────────────────────────────────────────

export const engineListRewards: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const query = request.query as Record<string, unknown>;
  const filter = readRewardListFilter(query);
  if (filter.status === undefined) {
    filter.status = "ACTIVE";
  }
  const pagination = readPaginationQuery(query);
  const result = await listRewards(merchantId, filter, pagination);
  response.json(result);
};

export const engineExchangeReward: RequestHandler = async (request, response) => {
  const apiKey = response.locals.apiKey!;
  const rewardId = readRouteId(request.params.rewardId);
  const idempotencyKey = readIdempotencyKey(request.header("idempotency-key"));
  const payload = readExchangePayload(request.body);

  const result = await exchangeReward({
    merchantId: apiKey.merchantId,
    rewardId,
    customerId: payload.customerId,
    externalCustomerId: payload.externalCustomerId,
    idempotencyKey,
    actor: { type: "API_KEY", id: apiKey.id, label: apiKey.keyPrefix },
  });

  if (result.replayed) {
    response.setHeader("Idempotency-Replayed", "true");
    response.status(200).json(result);
    return;
  }
  if (result.redemption.state === "PENDING" || result.redemption.state === "MANUAL_REVIEW") {
    response.status(202).json(result);
    return;
  }
  if (result.redemption.state === "FAILED") {
    response.status(422).json({
      error: result.redemption.lastErrorCode ?? "PROVIDER_ISSUE_FAILED",
      redemption: result.redemption,
    });
    return;
  }
  response.status(201).json(result);
};

export const engineGetRedemption: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const redemptionId = readRouteId(request.params.redemptionId);
  const redemption = await getRedemptionById(merchantId, redemptionId);
  response.json(redemption);
};

export const engineListCustomerVouchers: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const customerId = readRouteId(request.params.customerId);
  const customer = await prisma.customer.findFirst({
    where: { id: customerId, merchantId },
    select: { id: true },
  });
  if (!customer) {
    throw new HttpError(404, "CUSTOMER_NOT_FOUND");
  }

  const query = request.query as Record<string, unknown>;
  const filter = readVoucherListFilter(query);
  filter.customerId = customerId;
  const pagination = readPaginationQuery(query);
  const result = await listVouchers(merchantId, filter, pagination);
  response.json(result);
};

export const engineValidateVoucher: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const payload = readValidateVoucherPayload(request.body);
  const result = await validateVoucher({
    merchantId,
    code: payload.code,
    voucherId: payload.voucherId,
  });
  response.json(result);
};

export const engineRedeemVoucher: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const idempotencyKey = readIdempotencyKey(request.header("idempotency-key"));
  const payload = readRedeemVoucherPayload(request.body);
  const result = await redeemVoucher({
    merchantId,
    code: payload.code,
    voucherId: payload.voucherId,
    orderId: payload.orderId,
    idempotencyKey,
  });

  if (result.replayed) {
    response.setHeader("Idempotency-Replayed", "true");
    response.status(200).json(result);
    return;
  }
  if (result.pending) {
    response.status(202).json(result);
    return;
  }
  response.status(200).json(result);
};
