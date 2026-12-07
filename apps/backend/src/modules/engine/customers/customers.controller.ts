import type { RequestHandler } from "express";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { readRouteId } from "../../../lib/request-params.js";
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
