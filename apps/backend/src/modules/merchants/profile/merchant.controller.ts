import type { RequestHandler } from "express";
import { merchantService } from "./merchant.service.js";

export const getOwnMerchant: RequestHandler = async (_request, response) => {
  const merchant = await merchantService.getOwnMerchant(response.locals.user.id);
  response.json({ merchant });
};
