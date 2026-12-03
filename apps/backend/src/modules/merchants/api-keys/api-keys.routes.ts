import { Router } from "express";
import { authenticate, requireMerchant, requireOwner } from "../../../middleware/auth.js";
import { createApiKey, listApiKeys, revokeApiKey } from "./api-keys.controller.js";

export const merchantApiKeyRoutes = Router();
merchantApiKeyRoutes.get("/", authenticate, requireMerchant(), listApiKeys);
merchantApiKeyRoutes.post("/", authenticate, requireOwner(), createApiKey);
merchantApiKeyRoutes.delete("/:id", authenticate, requireOwner(), revokeApiKey);
