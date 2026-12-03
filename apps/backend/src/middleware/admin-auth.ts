import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { assertValidAdminKey } from "../lib/admin-key.js";

export const authenticateAdminKey: RequestHandler = (request, _response, next) => {
  assertValidAdminKey(request.header("x-admin-key"), env.adminApiKey);
  next();
};
