import { Router } from "express";
import { authenticate } from "../../../middleware/auth.js";
import { getMe, login, logout, refresh } from "./auth.controller.js";

export const authRoutes = Router();
authRoutes.post("/login", login);
authRoutes.post("/refresh", refresh);
authRoutes.post("/logout", logout);
authRoutes.get("/me", authenticate, getMe);
