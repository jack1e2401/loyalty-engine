import { Router } from "express";
import { API_KEY_SCOPE } from "../../../lib/api-key-scopes.js";
import { PERMISSION } from "../../../lib/permissions.js";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import { authenticate, requirePermission } from "../../../middleware/auth.js";
import {
  engineListCustomerMissions,
  merchantActivateMission,
  merchantCreateMission,
  merchantGetMission,
  merchantGetMissionsSummary,
  merchantListMissionProgress,
  merchantListMissions,
  merchantPauseMission,
  merchantUpdateMission,
} from "./missions.controller.js";

export const loyaltyMissionsRoutes = Router();

loyaltyMissionsRoutes.get(
  "/summary",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_MISSIONS_READ),
  merchantGetMissionsSummary,
);

loyaltyMissionsRoutes.get(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_MISSIONS_READ),
  merchantListMissions,
);

loyaltyMissionsRoutes.post(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_MISSIONS_WRITE),
  merchantCreateMission,
);

loyaltyMissionsRoutes.get(
  "/:missionId",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_MISSIONS_READ),
  merchantGetMission,
);

loyaltyMissionsRoutes.patch(
  "/:missionId",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_MISSIONS_WRITE),
  merchantUpdateMission,
);

loyaltyMissionsRoutes.post(
  "/:missionId/activate",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_MISSIONS_WRITE),
  merchantActivateMission,
);

loyaltyMissionsRoutes.post(
  "/:missionId/pause",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_MISSIONS_WRITE),
  merchantPauseMission,
);

loyaltyMissionsRoutes.get(
  "/:missionId/progress",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_MISSIONS_READ),
  merchantListMissionProgress,
);

export const engineCustomerMissionsRoutes = Router({ mergeParams: true });

engineCustomerMissionsRoutes.get(
  "/",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.MISSIONS_READ),
  engineListCustomerMissions,
);
