import { Router } from "express";
import { authenticate, requireOwner } from "../../../middleware/auth.js";
import { createApiKey, listApiKeys, revokeApiKey, updateApiKey } from "./api-keys.controller.js";

export const merchantApiKeyRoutes = Router();
merchantApiKeyRoutes.get("/", authenticate, requireOwner(), listApiKeys);
merchantApiKeyRoutes.post("/", authenticate, requireOwner(), createApiKey);
merchantApiKeyRoutes.patch("/:id", authenticate, requireOwner(), updateApiKey);
merchantApiKeyRoutes.delete("/:id", authenticate, requireOwner(), revokeApiKey);
