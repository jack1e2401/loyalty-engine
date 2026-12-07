import type { RequestHandler } from "express";
import { HttpError } from "../../../lib/http-error.js";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { hasControlCharacters, readRouteId } from "../../../lib/request-params.js";
import { pointEngineService } from "../../loyalty/points/points.service.js";
import { engineCustomersRepository } from "./customers.repository.js";
import { engineCustomersService } from "./customers.service.js";
import { readCustomerLookupQuery, readIdentifyCustomerInput } from "./customers.validation.js";

export const identifyCustomer: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const input = readIdentifyCustomerInput(request.body);
  const result = await engineCustomersService.identifyCustomer(merchantId, input);
  response.status(result.created ? 201 : 200).json(result);
};

export const listCustomers: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const query = request.query as Record<string, unknown>;
  const filter = readCustomerLookupQuery(query);
  const pagination = readPaginationQuery(query);
  const result = await engineCustomersService.listCustomers(merchantId, filter, pagination);
  response.json(result);
};

export const getCustomerById: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const customerId = readRouteId(request.params.id);
  const customer = await engineCustomersService.getCustomerById(merchantId, customerId);
  response.json({ customer });
};

export const getCustomerMembership: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const customerId = readRouteId(request.params.id);
  const result = await engineCustomersService.getCustomerMembership(merchantId, customerId);
  response.json(result);
};

export const getCustomerMembershipByExternalId: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const rawExternalId = request.params.externalCustomerId;
  const externalCustomerId = typeof rawExternalId === "string" ? rawExternalId.trim() : "";
  if (externalCustomerId.length < 1 || externalCustomerId.length > 191 || hasControlCharacters(externalCustomerId)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const result = await engineCustomersService.getCustomerMembershipByExternalId(merchantId, externalCustomerId);
  response.json(result);
};

export const getCustomerPointBalanceByExternalId: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const rawExternalId = request.params.externalCustomerId;
  const externalCustomerId = typeof rawExternalId === "string" ? rawExternalId.trim() : "";
  if (externalCustomerId.length < 1 || externalCustomerId.length > 191 || hasControlCharacters(externalCustomerId)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const found = await engineCustomersRepository.findByExternalId(merchantId, externalCustomerId);
  if (!found) throw new HttpError(404, "CUSTOMER_NOT_FOUND");
  const balance = await pointEngineService.getBalance(merchantId, found.id);
  response.json(balance);
};
