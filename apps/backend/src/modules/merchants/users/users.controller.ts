import type { RequestHandler } from "express";
import { readPaginationQuery } from "../../../lib/pagination.js";
import { readRouteId } from "../../../lib/request-params.js";
import { merchantUsersService } from "./users.service.js";
import {
  readCreateMerchantUserInput,
  readMerchantUserStatusInput,
  readResetUserPasswordInput,
} from "./users.validation.js";

export const listMerchantUsers: RequestHandler = async (request, response) => {
  const merchantId = response.locals.user.merchantId!;
  const pagination = readPaginationQuery(request.query as Record<string, unknown>);
  const result = await merchantUsersService.listUsers(merchantId, pagination);
  response.json(result);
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

export const resetMerchantUserPassword: RequestHandler = async (request, response) => {
  const actor = response.locals.user;
  const targetUserId = readRouteId(request.params.id);
  const { newPassword } = readResetUserPasswordInput(request.body);
  await merchantUsersService.resetUserPassword(actor.merchantId!, actor.id, targetUserId, newPassword);
  response.status(204).end();
};
