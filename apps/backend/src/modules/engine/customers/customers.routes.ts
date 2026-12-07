import { Router } from "express";
import { API_KEY_SCOPE } from "../../../lib/api-key-scopes.js";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import {
  getCustomerById,
  getCustomerMembership,
  getCustomerMembershipByExternalId,
  getCustomerPointBalanceByExternalId,
  identifyCustomer,
  listCustomers,
} from "./customers.controller.js";

export const engineCustomerRoutes = Router();
engineCustomerRoutes.post("/identify", authenticateApiKey, requireScope(API_KEY_SCOPE.CUSTOMERS_WRITE), identifyCustomer);
engineCustomerRoutes.get("/", authenticateApiKey, requireScope(API_KEY_SCOPE.CUSTOMERS_READ), listCustomers);
engineCustomerRoutes.get(
  "/by-external/:externalCustomerId/membership",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.CUSTOMERS_READ),
  getCustomerMembershipByExternalId,
);
engineCustomerRoutes.get(
  "/by-external/:externalCustomerId/points/balance",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.POINTS_READ),
  getCustomerPointBalanceByExternalId,
);
engineCustomerRoutes.get("/:id", authenticateApiKey, requireScope(API_KEY_SCOPE.CUSTOMERS_READ), getCustomerById);
engineCustomerRoutes.get(
  "/:id/membership",
  authenticateApiKey,
  requireScope(API_KEY_SCOPE.CUSTOMERS_READ),
  getCustomerMembership,
);
