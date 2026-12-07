import { Router } from "express";
import { API_KEY_SCOPE } from "../../../lib/api-key-scopes.js";
import { PERMISSION } from "../../../lib/permissions.js";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import { authenticate, requirePermission } from "../../../middleware/auth.js";
import {
  engineGetEventStatus,
  ingestEvent,
  merchantGetEventDetail,
  merchantListEvents,
} from "./events.controller.js";

export const engineEventsRoutes = Router();

engineEventsRoutes.post(
  "/",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.EVENTS_WRITE),
  ingestEvent,
);

engineEventsRoutes.get(
  "/:eventId",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.EVENTS_READ),
  engineGetEventStatus,
);

export const loyaltyEventsRoutes = Router();

loyaltyEventsRoutes.get(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_EVENTS_READ),
  merchantListEvents,
);

loyaltyEventsRoutes.get(
  "/:eventId",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_EVENTS_READ),
  merchantGetEventDetail,
);
