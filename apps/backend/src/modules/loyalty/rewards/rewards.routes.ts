import { Router } from "express";
import { API_KEY_SCOPE } from "../../../lib/api-key-scopes.js";
import { PERMISSION } from "../../../lib/permissions.js";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import { authenticate, requirePermission } from "../../../middleware/auth.js";
import {
  engineExchangeReward,
  engineGetRedemption,
  engineListCustomerVouchers,
  engineListRewards,
  engineRedeemVoucher,
  engineValidateVoucher,
  merchantCancelVoucher,
  merchantCreateReward,
  merchantGetRedemption,
  merchantGetReward,
  merchantGetVoucher,
  merchantListRedemptions,
  merchantListRewards,
  merchantListVouchers,
  merchantRunRecovery,
  merchantUpdateReward,
} from "./rewards.controller.js";

export const loyaltyRewardsRoutes = Router();
loyaltyRewardsRoutes.get(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_REWARDS_READ),
  merchantListRewards,
);
loyaltyRewardsRoutes.post(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_REWARDS_WRITE),
  merchantCreateReward,
);
loyaltyRewardsRoutes.get(
  "/:rewardId",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_REWARDS_READ),
  merchantGetReward,
);
loyaltyRewardsRoutes.patch(
  "/:rewardId",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_REWARDS_WRITE),
  merchantUpdateReward,
);

export const loyaltyRedemptionsRoutes = Router();
loyaltyRedemptionsRoutes.get(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_VOUCHERS_READ),
  merchantListRedemptions,
);
loyaltyRedemptionsRoutes.post(
  "/recovery/run",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_REWARDS_WRITE),
  merchantRunRecovery,
);
loyaltyRedemptionsRoutes.get(
  "/:redemptionId",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_VOUCHERS_READ),
  merchantGetRedemption,
);

export const loyaltyVouchersRoutes = Router();
loyaltyVouchersRoutes.get(
  "/",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_VOUCHERS_READ),
  merchantListVouchers,
);
loyaltyVouchersRoutes.get(
  "/:voucherId",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_VOUCHERS_READ),
  merchantGetVoucher,
);
loyaltyVouchersRoutes.post(
  "/:voucherId/cancel",
  authenticate,
  requirePermission(PERMISSION.LOYALTY_VOUCHERS_CANCEL),
  merchantCancelVoucher,
);

export const engineRewardsRoutes = Router();
engineRewardsRoutes.get(
  "/",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.REWARDS_READ),
  engineListRewards,
);
engineRewardsRoutes.post(
  "/:rewardId/redeem",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.VOUCHERS_WRITE),
  engineExchangeReward,
);

export const engineRedemptionsRoutes = Router();
engineRedemptionsRoutes.get(
  "/:redemptionId",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.VOUCHERS_READ),
  engineGetRedemption,
);

export const engineCustomerVouchersRoutes = Router({ mergeParams: true });
engineCustomerVouchersRoutes.get(
  "/",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.VOUCHERS_READ),
  engineListCustomerVouchers,
);

export const engineVouchersRoutes = Router();
engineVouchersRoutes.post(
  "/validate",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.VOUCHERS_READ),
  engineValidateVoucher,
);
engineVouchersRoutes.post(
  "/redeem",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.VOUCHERS_CONSUME),
  engineRedeemVoucher,
);
