import { Router } from "express";
import { PERMISSION } from "../../../lib/permissions.js";
import { authenticate, requirePermission } from "../../../middleware/auth.js";
import {
  applyPendingProgram,
  deletePendingProgram,
  getProgram,
  getProgramVersion,
  listProgramVersions,
  previewProgram,
  putProgram,
} from "./program.controller.js";

export const loyaltyProgramRoutes = Router();

loyaltyProgramRoutes.get("/", authenticate, requirePermission(PERMISSION.LOYALTY_PROGRAM_READ), getProgram);
loyaltyProgramRoutes.put("/", authenticate, requirePermission(PERMISSION.LOYALTY_PROGRAM_WRITE), putProgram);
loyaltyProgramRoutes.delete(
  "/pending",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_WRITE),
  deletePendingProgram,
);
loyaltyProgramRoutes.post(
  "/apply",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_APPLY),
  applyPendingProgram,
);
loyaltyProgramRoutes.post(
  "/preview",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_PREVIEW),
  previewProgram,
);
loyaltyProgramRoutes.get(
  "/versions",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_HISTORY),
  listProgramVersions,
);
loyaltyProgramRoutes.get(
  "/versions/:version",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_PROGRAM_HISTORY),
  getProgramVersion,
);
