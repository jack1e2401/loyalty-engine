import { Router } from "express";
import { API_KEY_SCOPE } from "../../../lib/api-key-scopes.js";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import { loyaltyProgramService } from "../../loyalty/program/program.service.js";

export const engineProgramRoutes = Router();

engineProgramRoutes.get(
  "/",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.PROGRAMS_READ),
  async (_request, response) => {
    const merchantId = response.locals.apiKey!.merchantId;
    const program = await loyaltyProgramService.getProgram(merchantId);
    // Engine Plane exposes only active policy configuration, never pendingConfig.
    response.json({
      programId: program.programId,
      activePolicy: program.activePolicy,
      activationMode: program.activationMode,
      currentSeasonNumber: program.currentSeasonNumber,
      seasonStartedAt: program.seasonStartedAt,
      nextResetAt: program.nextResetAt,
    });
  },
);
