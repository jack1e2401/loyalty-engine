import type { Request, RequestHandler, Response } from "express";
import { env } from "../../../config/env.js";
import { HttpError } from "../../../lib/http-error.js";
import { authService } from "./auth.service.js";
import { readLogin } from "./auth.validation.js";
import {
  getRefreshCookieOptions,
  parseRefreshTokenCookie,
  REFRESH_COOKIE_NAME,
} from "./refresh-session.js";

function clearRefreshCookie(response: Response): void {
  const { maxAge: _maxAge, ...options } = getRefreshCookieOptions();
  response.clearCookie(REFRESH_COOKIE_NAME, options);
}

function assertTrustedOrigin(request: Request): void {
  const origin = request.get("origin");
  if (origin && origin !== new URL(env.frontendOrigin).origin) {
    throw new HttpError(403, "ORIGIN_NOT_ALLOWED");
  }
}

export const login: RequestHandler = async (request, response) => {
  assertTrustedOrigin(request);
  const { refreshToken, ...session } = await authService.login(readLogin(request.body));
  response.cookie(REFRESH_COOKIE_NAME, refreshToken, getRefreshCookieOptions());
  response.json(session);
};

export const refresh: RequestHandler = async (request, response) => {
  assertTrustedOrigin(request);
  const token = parseRefreshTokenCookie(request.header("cookie"));
  if (!token) {
    clearRefreshCookie(response);
    throw new HttpError(401, "INVALID_REFRESH_TOKEN");
  }
  try {
    const { refreshToken, ...session } = await authService.refresh(token);
    response.cookie(REFRESH_COOKIE_NAME, refreshToken, getRefreshCookieOptions());
    response.json(session);
  } catch (error) {
    clearRefreshCookie(response);
    throw error;
  }
};

export const logout: RequestHandler = async (request, response) => {
  assertTrustedOrigin(request);
  await authService.logout(parseRefreshTokenCookie(request.header("cookie")));
  clearRefreshCookie(response);
  response.status(204).end();
};

export const getMe: RequestHandler = (_request, response) => {
  response.json({ user: response.locals.user });
};
