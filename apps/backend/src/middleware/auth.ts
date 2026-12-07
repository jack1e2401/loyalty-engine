import type { RequestHandler } from "express";
import { readAccessToken } from "../lib/access-token.js";
import { HttpError } from "../lib/http-error.js";
import { hasPermission, type Permission } from "../lib/permissions.js";
import { authRepository } from "../modules/platform/auth/auth.repository.js";
import type { AuthenticatedUser } from "../modules/platform/auth/auth.types.js";

declare global {
  namespace Express {
    interface Locals {
      user: AuthenticatedUser;
    }
  }
}

export const authenticate: RequestHandler = async (request, response, next) => {
  const authorization = request.header("authorization");
  if (!authorization?.startsWith("Bearer ")) throw new HttpError(401, "UNAUTHORIZED");
  let userId: number;
  try {
    userId = await readAccessToken(authorization.slice(7));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(401, "UNAUTHORIZED");
  }

  const user = await authRepository.findUser(userId);
  if (!user) throw new HttpError(401, "UNAUTHORIZED");
  if (user.accountStatus === "SUSPENDED" || !user.isActive) {
    throw new HttpError(403, "ACCOUNT_SUSPENDED");
  }
  if (user.merchantId !== null && user.merchantIsActive !== true) {
    throw new HttpError(403, "MERCHANT_NOT_ACTIVE");
  }
  response.locals.user = user;
  next();
};

export function requireMerchant(): RequestHandler {
  return (_request, response, next) => {
    const user = response.locals.user;
    if (!user || user.merchantId === null || user.merchantIsActive !== true) {
      throw new HttpError(403, "MERCHANT_REQUIRED");
    }
    next();
  };
}

export function requireOwner(): RequestHandler {
  return (_request, response, next) => {
    const user = response.locals.user;
    if (!user || user.isOwner !== true || user.merchantId === null || user.merchantIsActive !== true) {
      throw new HttpError(403, "OWNER_REQUIRED");
    }
    next();
  };
}

export function requirePermission(permission: Permission): RequestHandler {
  return (_request, response, next) => {
    const user = response.locals.user;
    if (!user || user.merchantId === null || user.merchantIsActive !== true) {
      throw new HttpError(403, "MERCHANT_REQUIRED");
    }
    if (!hasPermission(user, permission)) {
      throw new HttpError(403, "FORBIDDEN");
    }
    next();
  };
}
