import { Router } from "express";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import { getCustomerById, identifyCustomer, listCustomers } from "./customers.controller.js";

export const engineCustomerRoutes = Router();
engineCustomerRoutes.post("/identify", authenticateApiKey, requireScope("customers:write"), identifyCustomer);
engineCustomerRoutes.get("/", authenticateApiKey, requireScope("customers:read"), listCustomers);
engineCustomerRoutes.get("/:id", authenticateApiKey, requireScope("customers:read"), getCustomerById);
