import type { RequestHandler } from "express";
import { readRouteId } from "../../../lib/request-params.js";
import { adminMerchantsService } from "./admin-merchants.service.js";
import { readCreateMerchantInput, readMerchantStatusInput } from "./admin-merchants.validation.js";

export const listMerchants: RequestHandler = async (_request, response) => {
  const merchants = await adminMerchantsService.listMerchants();
  response.json({ merchants });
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
