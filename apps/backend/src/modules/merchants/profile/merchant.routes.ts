import { Router } from "express";
import { authenticate, requireMerchant } from "../../../middleware/auth.js";
import { getOwnMerchant } from "./merchant.controller.js";

export const merchantRoutes = Router();
merchantRoutes.get("/me", authenticate, requireMerchant(), getOwnMerchant);
