import type { RequestHandler } from "express";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { readRouteId } from "../../../lib/request-params.js";
import { adminMerchantsService } from "./admin-merchants.service.js";
import {
  readCreateMerchantInput,
  readMerchantStatusInput,
  readResetOwnerPasswordInput,
} from "./admin-merchants.validation.js";

export const listMerchants: RequestHandler = async (request, response) => {
  const pagination = readPaginationQuery(request.query as Record<string, unknown>);
  const result = await adminMerchantsService.listMerchants(pagination);
  response.json(result);
};

export const createMerchant: RequestHandler = async (request, response) => {
  const input = readCreateMerchantInput(request.body);
  const result = await adminMerchantsService.createMerchant(input);
  response.status(201).json(result);
};

export const updateMerchantStatus: RequestHandler = async (request, response) => {
  const merchantId = readRouteId(request.params.id);
  const { isActive } = readMerchantStatusInput(request.body);
  const merchant = await adminMerchantsService.setMerchantStatus(merchantId, isActive);
  response.json({ merchant });
};

export const getMerchantDetail: RequestHandler = async (request, response) => {
  const merchantId = readRouteId(request.params.id);
  const detail = await adminMerchantsService.getMerchantDetail(merchantId);
  response.json(detail);
};

export const resetOwnerPassword: RequestHandler = async (request, response) => {
  const merchantId = readRouteId(request.params.id);
  const { newPassword } = readResetOwnerPasswordInput(request.body);
  await adminMerchantsService.resetOwnerPassword(merchantId, newPassword);
  response.status(204).end();
};
