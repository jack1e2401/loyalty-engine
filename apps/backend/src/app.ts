import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { errorHandler } from "./middleware/error-handler.js";
import { adminMerchantRoutes } from "./modules/admin/merchants/admin-merchants.routes.js";
import { engineCustomerRoutes } from "./modules/engine/customers/customers.routes.js";
import { merchantApiKeyRoutes } from "./modules/merchants/api-keys/api-keys.routes.js";
import { merchantRoutes } from "./modules/merchants/profile/merchant.routes.js";
import { merchantUserRoutes } from "./modules/merchants/users/users.routes.js";
import { authRoutes } from "./modules/platform/auth/auth.routes.js";
import { healthRoutes } from "./modules/platform/health/health.routes.js";
import { swaggerRoutes } from "./swagger/index.js";

export const app = express();
app.use(cors({ origin: env.frontendOrigin, credentials: true }));
app.use(express.json());

app.use("/api", swaggerRoutes);
app.use("/api/health", healthRoutes);
app.use("/api/admin/merchants", adminMerchantRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/merchant", merchantRoutes);
app.use("/api/merchant/users", merchantUserRoutes);
app.use("/api/merchant/api-keys", merchantApiKeyRoutes);
app.use("/api/engine/v1/customers", engineCustomerRoutes);

app.use((_request, response) => {
  response.status(404).json({ error: "NOT_FOUND" });
});
app.use(errorHandler);
