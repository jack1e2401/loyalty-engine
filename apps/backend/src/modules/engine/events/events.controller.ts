import type { RequestHandler } from "express";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { engineEventsService } from "./events.service.js";
import { readEventIdParam, readEventQueryFilter, validateEventInput } from "./events.validation.js";

export const ingestEvent: RequestHandler = async (request, response) => {
  const apiKey = response.locals.apiKey!;
  const input = validateEventInput(request.body);
  const result = await engineEventsService.processEvent(apiKey.merchantId, apiKey.id, input);
  response.status(200).json(result);
};

export const engineGetEventStatus: RequestHandler = async (request, response) => {
  const apiKey = response.locals.apiKey!;
  const eventId = readEventIdParam(request.params.eventId);
  const result = await engineEventsService.getEventStatus(apiKey.merchantId, eventId);
  response.status(200).json(result);
};

export const merchantListEvents: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const query = request.query as Record<string, unknown>;
  const filter = readEventQueryFilter(query);
  const pagination = readPaginationQuery(query);
  const result = await engineEventsService.listMerchantEvents(merchantId, filter, pagination);
  response.json(result);
};

export const merchantGetEventDetail: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const eventId = readEventIdParam(request.params.eventId, true);
  const result = await engineEventsService.getMerchantEventDetail(merchantId, eventId);
  response.json(result);
};
