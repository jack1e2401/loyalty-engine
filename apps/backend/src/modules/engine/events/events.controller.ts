import type { RequestHandler } from "express";
import { engineEventsService } from "./events.service.js";
import { validateEventInput } from "./events.validation.js";

export const ingestEvent: RequestHandler = async (request, response) => {
  const apiKey = response.locals.apiKey!;
  const input = validateEventInput(request.body);
  const result = await engineEventsService.processEvent(apiKey.merchantId, apiKey.id, input);
  response.status(200).json(result);
};
