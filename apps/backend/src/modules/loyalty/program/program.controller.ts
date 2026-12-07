import type { RequestHandler } from "express";
import { readRouteId } from "../../../lib/request-params.js";
import { loyaltyProgramService } from "./program.service.js";
import { parsePreviewInput, parseProgramConfig } from "./program.validation.js";

export const getProgram: RequestHandler = async (_request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const program = await loyaltyProgramService.getProgram(merchantId);
  response.json(program);
};

export const putProgram: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const config = parseProgramConfig(request.body);
  const result = await loyaltyProgramService.upsertProgram(merchantId, config);
  response.status(result.created ? 201 : 200).json(result.program);
};

export const deletePendingProgram: RequestHandler = async (_request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const program = await loyaltyProgramService.cancelPending(merchantId);
  response.json(program);
};

export const applyPendingProgram: RequestHandler = async (_request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const program = await loyaltyProgramService.applyPending(merchantId);
  response.json(program);
};

export const previewProgram: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const input = parsePreviewInput(request.body);
  const result = await loyaltyProgramService.preview(merchantId, input);
  response.json(result);
};

export const listProgramVersions: RequestHandler = async (_request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const versions = await loyaltyProgramService.listVersions(merchantId);
  response.json({ versions });
};

export const getProgramVersion: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const versionNumber = readRouteId(request.params.version);
  const version = await loyaltyProgramService.getVersion(merchantId, versionNumber);
  response.json(version);
};
