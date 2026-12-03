import { Router } from "express";
import swaggerUi from "swagger-ui-express";
import { swaggerComponents } from "./components.js";
import { adminMerchantPaths } from "./paths/admin-merchants.js";
import { authPaths } from "./paths/auth.js";
import { engineCustomerPaths } from "./paths/engine-customers.js";
import { healthPaths } from "./paths/health.js";
import { merchantApiKeyPaths } from "./paths/merchant-api-keys.js";
import { merchantProfilePaths } from "./paths/merchant-profile.js";
import { merchantUserPaths } from "./paths/merchant-users.js";

export const openApiDocument = {
  openapi: "3.0.3",
  info: {
    title: "Loyalty & Engagement Engine API",
    version: "0.1.0",
    description: "Headless multi-tenant loyalty & engagement engine (Phase 1: Foundation, Auth, API Keys & Customers).",
  },
  servers: [
    { url: "/", description: "Current server" },
  ],
  tags: [
    { name: "Health", description: "Service liveness and database readiness" },
    { name: "Admin", description: "Platform admin merchant provisioning (X-Admin-Key)" },
    { name: "Auth", description: "Portal JWT authentication" },
    { name: "Merchant Profile", description: "Authenticated merchant tenant info" },
    { name: "Merchant Users", description: "Merchant staff account management" },
    { name: "Merchant API Keys", description: "S2S API key management (Owner only)" },
    { name: "Engine Customers", description: "Headless customer identity API (X-Api-Key / Bearer)" },
  ],
  components: swaggerComponents,
  paths: {
    ...healthPaths,
    ...adminMerchantPaths,
    ...authPaths,
    ...merchantProfilePaths,
    ...merchantUserPaths,
    ...merchantApiKeyPaths,
    ...engineCustomerPaths,
  },
} as const;

export const swaggerRoutes = Router();
swaggerRoutes.get("/docs.json", (_request, response) => {
  response.json(openApiDocument);
});
swaggerRoutes.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));
