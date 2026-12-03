import type { RequestHandler } from "express";
import { readRouteId } from "../../../lib/request-params.js";
import { merchantUsersService } from "./users.service.js";
import { readCreateMerchantUserInput, readMerchantUserStatusInput } from "./users.validation.js";

export const listMerchantUsers: RequestHandler = async (_request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const users = await merchantUsersService.listUsers(merchantId);
  response.json({ users });
};

export const createMerchantUser: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const input = readCreateMerchantUserInput(request.body);
  const user = await merchantUsersService.createUser(merchantId, input);
  response.status(201).json({ user });
};

export const updateMerchantUserStatus: RequestHandler = async (request, response) => {
  const actor = response.locals.user;
  const targetUserId = readRouteId(request.params.id);
  const { accountStatus } = readMerchantUserStatusInput(request.body);
  const user = await merchantUsersService.updateUserStatus(
    actor.merchantId!,
    actor.id,
    targetUserId,
    accountStatus,
  );
  response.json({ user });
};
