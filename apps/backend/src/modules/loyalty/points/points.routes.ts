import { Router } from "express";
import { API_KEY_SCOPE } from "../../../lib/api-key-scopes.js";
import { PERMISSION } from "../../../lib/permissions.js";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import { authenticate, requirePermission } from "../../../middleware/auth.js";
import {
  engineBurnPoints,
  engineEarnPoints,
  engineGetBalance,
  engineGetLedger,
  engineGetLots,
  engineReversePoints,
  merchantAdjustPoints,
  merchantGetBalance,
  merchantGetLedger,
  merchantGetLots,
  merchantGetMerchantLedger,
  merchantGetMerchantSummary,
  merchantReversePoints,
} from "./points.controller.js";

export const enginePointsRoutes = Router({ mergeParams: true });

enginePointsRoutes.get(
  "/balance",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.POINTS_READ),
  engineGetBalance,
);
enginePointsRoutes.get(
  "/ledger",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.POINTS_READ),
  engineGetLedger,
);
enginePointsRoutes.get(
  "/lots",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.POINTS_READ),
  engineGetLots,
);
enginePointsRoutes.post(
  "/earn",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.POINTS_EARN),
  engineEarnPoints,
);
enginePointsRoutes.post(
  "/burn",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.POINTS_BURN),
  engineBurnPoints,
);
enginePointsRoutes.post(
  "/reverse",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.POINTS_REVERSE),
  engineReversePoints,
);

export const loyaltyPointsRoutes = Router({ mergeParams: true });

loyaltyPointsRoutes.get(
  "/balance",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_POINTS_READ),
  merchantGetBalance,
);
loyaltyPointsRoutes.get(
  "/ledger",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_POINTS_READ),
  merchantGetLedger,
);
loyaltyPointsRoutes.get(
  "/lots",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_POINTS_READ),
  merchantGetLots,
);
loyaltyPointsRoutes.post(
  "/adjust",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_POINTS_ADJUST),
  merchantAdjustPoints,
);
loyaltyPointsRoutes.post(
  "/reverse",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_POINTS_REVERSE),
  merchantReversePoints,
);

export const loyaltyMerchantPointsRoutes = Router();

loyaltyMerchantPointsRoutes.get(
  "/ledger",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_POINTS_READ),
  merchantGetMerchantLedger,
);
loyaltyMerchantPointsRoutes.get(
  "/summary",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_POINTS_READ),
  merchantGetMerchantSummary,
);
