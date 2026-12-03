import { errorResponse } from "../components.js";

const sessionSchema = {
  type: "object",
  required: ["accessToken", "user"],
  properties: {
    accessToken: { type: "string" },
    user: { $ref: "#/components/schemas/User" },
  },
};

export const authPaths = {
  "/api/auth/login": {
    post: {
      tags: ["Auth"],
      summary: "Sign in with portal user email and password",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["email", "password"],
              properties: {
                email: { type: "string", format: "email", example: "owner@democoffee.vn" },
                password: { type: "string", example: "strong-password-123" },
              },
            },
          },
        },
      },
      responses: {
        200: {
          description: "Authenticated session and HttpOnly refresh cookie",
          content: { "application/json": { schema: sessionSchema } },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Invalid credentials", "INVALID_CREDENTIALS"),
        403: errorResponse("User suspended, merchant inactive, or origin blocked", "ACCOUNT_SUSPENDED"),
        409: errorResponse("Inconsistent owner and merchant linkage", "OWNER_MERCHANT_INCONSISTENT"),
      },
    },
  },
  "/api/auth/refresh": {
    post: {
      tags: ["Auth"],
      summary: "Rotate refresh token cookie and issue a new access token",
      responses: {
        200: {
          description: "Rotated session",
          content: { "application/json": { schema: sessionSchema } },
        },
        401: errorResponse("Missing, expired, or reused refresh cookie", "INVALID_REFRESH_TOKEN"),
        403: errorResponse("User suspended, merchant inactive, or origin blocked", "ACCOUNT_SUSPENDED"),
        409: errorResponse("Inconsistent owner and merchant linkage", "OWNER_MERCHANT_INCONSISTENT"),
      },
    },
  },
  "/api/auth/logout": {
    post: {
      tags: ["Auth"],
      summary: "Revoke current refresh session family and clear cookie",
      responses: {
        204: { description: "Logged out" },
        403: errorResponse("Origin not allowed", "ORIGIN_NOT_ALLOWED"),
      },
    },
  },
  "/api/auth/me": {
    get: {
      tags: ["Auth"],
      summary: "Get currently authenticated portal user",
      security: [{ BearerAuth: [] }],
      responses: {
        200: {
          description: "Current user context",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["user"],
                properties: { user: { $ref: "#/components/schemas/AuthenticatedUser" } },
              },
            },
          },
        },
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
        403: errorResponse("User suspended or merchant inactive", "ACCOUNT_SUSPENDED"),
        409: errorResponse("Inconsistent owner and merchant linkage", "OWNER_MERCHANT_INCONSISTENT"),
      },
    },
  },
} as const;
