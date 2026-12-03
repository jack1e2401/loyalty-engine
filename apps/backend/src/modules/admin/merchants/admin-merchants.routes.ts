import { Router } from "express";
import { authenticateAdminKey } from "../../../middleware/admin-auth.js";
import { createMerchant, listMerchants, updateMerchantStatus } from "./admin-merchants.controller.js";

export const adminMerchantRoutes = Router();
adminMerchantRoutes.use(authenticateAdminKey);
adminMerchantRoutes.get("/", listMerchants);
adminMerchantRoutes.post("/", createMerchant);
adminMerchantRoutes.patch("/:id/status", updateMerchantStatus);
