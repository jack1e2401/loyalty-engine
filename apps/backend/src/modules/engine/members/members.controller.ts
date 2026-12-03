import type { RequestHandler } from "express";
import { readRouteId } from "../../../lib/request-params.js";
import { engineMembersService } from "./members.service.js";
import { readIdentifyMemberInput, readMemberLookupQuery } from "./members.validation.js";

export const identifyMember: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const input = readIdentifyMemberInput(request.body);
  const result = await engineMembersService.identifyMember(merchantId, input);
  response.status(result.created ? 201 : 200).json(result);
};

export const listMembers: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const filter = readMemberLookupQuery(request.query as Record<string, unknown>);
  const members = await engineMembersService.listMembers(merchantId, filter);
  response.json({ members });
};

export const getMemberById: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const memberId = readRouteId(request.params.id);
  const member = await engineMembersService.getMemberById(merchantId, memberId);
  response.json({ member });
};
