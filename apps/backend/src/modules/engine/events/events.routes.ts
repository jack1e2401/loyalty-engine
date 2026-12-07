import { Router } from "express";
import { API_KEY_SCOPE } from "../../../lib/api-key-scopes.js";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import { ingestEvent } from "./events.controller.js";

export const engineEventsRoutes = Router();

engineEventsRoutes.post(
  "/",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.EVENTS_WRITE),
  ingestEvent,
);
