import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { errorHandler } from "./middleware/error-handler.js";
import { adminMerchantRoutes } from "./modules/admin/merchants/admin-merchants.routes.js";
import { engineCustomerRoutes } from "./modules/engine/customers/customers.routes.js";
import { engineEventsRoutes, loyaltyEventsRoutes } from "./modules/engine/events/events.routes.js";
import { engineProgramRoutes } from "./modules/engine/program/program.routes.js";
import {
  loyaltyCustomerMembershipRoutes,
  loyaltyMembershipRoutes,
  loyaltyTierHistoryRoutes,
} from "./modules/loyalty/memberships/memberships.routes.js";
import {
  enginePointsRoutes,
  loyaltyMerchantPointsRoutes,
  loyaltyPointsRoutes,
} from "./modules/loyalty/points/points.routes.js";
import {
  engineCustomerMissionsRoutes,
  loyaltyMissionsRoutes,
} from "./modules/loyalty/missions/missions.routes.js";
import { loyaltyProgramRoutes } from "./modules/loyalty/program/program.routes.js";
import {
  engineCustomerVouchersRoutes,
  engineRedemptionsRoutes,
  engineRewardsRoutes,
  engineVouchersRoutes,
  loyaltyRedemptionsRoutes,
  loyaltyRewardsRoutes,
  loyaltyVouchersRoutes,
} from "./modules/loyalty/rewards/rewards.routes.js";
import { merchantApiKeyRoutes } from "./modules/merchants/api-keys/api-keys.routes.js";
import { merchantRoutes } from "./modules/merchants/profile/merchant.routes.js";
import { merchantUserRoutes } from "./modules/merchants/users/users.routes.js";
import { authRoutes } from "./modules/platform/auth/auth.routes.js";
import { healthRoutes } from "./modules/platform/health/health.routes.js";

export const app = express();
app.use(cors({ origin: env.frontendOrigin, credentials: true }));
app.use("/api/engine/v1/events", express.json({ limit: "16kb" }), engineEventsRoutes);
app.use(express.json());

app.use("/api/health", healthRoutes);
app.use("/api/admin/merchants", adminMerchantRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/merchant", merchantRoutes);
app.use("/api/merchant/users", merchantUserRoutes);
app.use("/api/merchant/api-keys", merchantApiKeyRoutes);
app.use("/api/merchant/loyalty/program", loyaltyProgramRoutes);
app.use("/api/merchant/loyalty/memberships", loyaltyMembershipRoutes);
app.use("/api/merchant/loyalty/tier-history", loyaltyTierHistoryRoutes);
app.use("/api/merchant/loyalty/events", loyaltyEventsRoutes);
app.use("/api/merchant/loyalty/points", loyaltyMerchantPointsRoutes);
app.use("/api/merchant/loyalty/rewards", loyaltyRewardsRoutes);
app.use("/api/merchant/loyalty/redemptions", loyaltyRedemptionsRoutes);
app.use("/api/merchant/loyalty/vouchers", loyaltyVouchersRoutes);
app.use("/api/merchant/loyalty/missions", loyaltyMissionsRoutes);
app.use("/api/merchant/loyalty/customers/:customerId/membership", loyaltyCustomerMembershipRoutes);
app.use("/api/merchant/loyalty/customers/:customerId/points", loyaltyPointsRoutes);
app.use("/api/engine/v1/customers/:customerId/points", enginePointsRoutes);
app.use("/api/engine/v1/customers/:customerId/vouchers", engineCustomerVouchersRoutes);
app.use("/api/engine/v1/customers/:customerId/missions", engineCustomerMissionsRoutes);
app.use("/api/engine/v1/customers", engineCustomerRoutes);
app.use("/api/engine/v1/loyalty/program", engineProgramRoutes);
app.use("/api/engine/v1/rewards", engineRewardsRoutes);
app.use("/api/engine/v1/redemptions", engineRedemptionsRoutes);
app.use("/api/engine/v1/vouchers", engineVouchersRoutes);

app.use((_request, response) => {
  response.status(404).json({ error: "NOT_FOUND" });
});
app.use(errorHandler);
