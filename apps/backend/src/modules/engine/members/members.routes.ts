import { Router } from "express";
import { authenticateApiKey, requireScope } from "../../../middleware/api-key-auth.js";
import { getMemberById, identifyMember, listMembers } from "./members.controller.js";

export const engineMemberRoutes = Router();
engineMemberRoutes.post("/identify", authenticateApiKey, requireScope("members:write"), identifyMember);
engineMemberRoutes.get("/", authenticateApiKey, requireScope("members:read"), listMembers);
engineMemberRoutes.get("/:id", authenticateApiKey, requireScope("members:read"), getMemberById);
