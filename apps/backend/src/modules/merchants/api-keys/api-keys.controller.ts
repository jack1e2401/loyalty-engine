import type { RequestHandler } from "express";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { readRouteId } from "../../../lib/request-params.js";
import { apiKeysService } from "./api-keys.service.js";
import { readCreateApiKeyInput, readUpdateApiKeyInput } from "./api-keys.validation.js";

export const listApiKeys: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const pagination = readPaginationQuery(request.query as Record<string, unknown>);
  const result = await apiKeysService.listKeys(merchantId, pagination);
  response.json(result);
};

export const createApiKey: RequestHandler = async (request, response) => {
  const user = response.locals.user;
  const input = readCreateApiKeyInput(request.body);
  const result = await apiKeysService.createKey(user.merchantId!, user.id, input);
  response.status(201).json(result);
};

export const revokeApiKey: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const keyId = readRouteId(request.params.id);
  const apiKey = await apiKeysService.revokeKey(merchantId, keyId);
  response.json({ apiKey });
};

export const updateApiKey: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const keyId = readRouteId(request.params.id);
  const input = readUpdateApiKeyInput(request.body);
  const apiKey = await apiKeysService.updateKey(merchantId, keyId, input);
  response.json({ apiKey });
};
