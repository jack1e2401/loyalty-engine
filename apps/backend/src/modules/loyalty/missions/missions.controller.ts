import type { RequestHandler } from "express";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { readRouteId } from "../../../lib/request-params.js";
import { missionsService } from "./missions.service.js";
import {
  readMissionListFilter,
  readMissionProgressFilter,
  validateCreateMissionInput,
  validateUpdateMissionInput,
} from "./missions.validation.js";

export const merchantListMissions: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const query = request.query as Record<string, unknown>;
  const filter = readMissionListFilter(query);
  const pagination = readPaginationQuery(query);
  const result = await missionsService.listMissions(merchantId, filter, pagination);
  response.json(result);
};

export const merchantCreateMission: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const input = validateCreateMissionInput(request.body);
  const created = await missionsService.createMission(merchantId, input);
  response.status(201).json(created);
};

export const merchantGetMission: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const missionId = readRouteId(request.params.missionId);
  const mission = await missionsService.getMission(merchantId, missionId);
  response.json(mission);
};

export const merchantUpdateMission: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const missionId = readRouteId(request.params.missionId);
  const input = validateUpdateMissionInput(request.body);
  const updated = await missionsService.updateMission(merchantId, missionId, input);
  response.json(updated);
};

export const merchantActivateMission: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const missionId = readRouteId(request.params.missionId);
  const activated = await missionsService.activateMission(merchantId, missionId);
  response.json(activated);
};

export const merchantPauseMission: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const missionId = readRouteId(request.params.missionId);
  const paused = await missionsService.pauseMission(merchantId, missionId);
  response.json(paused);
};

export const merchantListMissionProgress: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const missionId = readRouteId(request.params.missionId);
  const query = request.query as Record<string, unknown>;
  const filter = readMissionProgressFilter(query);
  const pagination = readPaginationQuery(query);
  const result = await missionsService.listMissionProgress(merchantId, missionId, filter, pagination);
  response.json(result);
};

export const merchantGetMissionsSummary: RequestHandler = async (_request, response) => {
  const merchantId = response.locals.user!.merchantId!;
  const summary = await missionsService.getSummary(merchantId);
  response.json(summary);
};

export const engineListCustomerMissions: RequestHandler = async (request, response) => {
  const merchantId = response.locals.apiKey!.merchantId;
  const customerId = readRouteId(request.params.customerId);
  const pagination = readPaginationQuery(request.query as Record<string, unknown>);
  const result = await missionsService.listCustomerMissions(merchantId, customerId, pagination);
  response.json(result);
};
