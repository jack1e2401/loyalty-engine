import { Router } from "express";
import { authenticate, requireMerchant, requireOwner } from "../../../middleware/auth.js";
import {
  createMerchantUser,
  listMerchantUsers,
  resetMerchantUserPassword,
  updateMerchantUserStatus,
} from "./users.controller.js";

export const merchantUserRoutes = Router();
merchantUserRoutes.get("/", authenticate, requireMerchant(), listMerchantUsers);
merchantUserRoutes.post("/", authenticate, requireOwner(), createMerchantUser);
merchantUserRoutes.patch("/:id/status", authenticate, requireOwner(), updateMerchantUserStatus);
merchantUserRoutes.post("/:id/reset-password", authenticate, requireOwner(), resetMerchantUserPassword);
