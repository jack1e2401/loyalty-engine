import { Router } from "express";
import { authenticateAdminKey } from "../../../middleware/admin-auth.js";
import {
  createMerchant,
  getMerchantDetail,
  listMerchants,
  resetOwnerPassword,
  updateMerchantStatus,
} from "./admin-merchants.controller.js";

export const adminMerchantRoutes = Router();
adminMerchantRoutes.use(authenticateAdminKey);
adminMerchantRoutes.get("/", listMerchants);
adminMerchantRoutes.get("/:id", getMerchantDetail);
adminMerchantRoutes.post("/", createMerchant);
adminMerchantRoutes.patch("/:id/status", updateMerchantStatus);
adminMerchantRoutes.post("/:id/reset-owner-password", resetOwnerPassword);
