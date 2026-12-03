import { errorResponse, paginationQueryParameters } from "../components.js";

const portalSecurity = [{ BearerAuth: [] }];

export const merchantUserPaths = {
  "/api/merchant/users": {
    get: {
      tags: ["Merchant Users"],
      summary: "List users belonging to the current merchant",
      security: portalSecurity,
      parameters: [...paginationQueryParameters],
      responses: {
        200: {
          description: "Merchant user list",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["users", "pagination"],
                properties: {
                  users: {
                    type: "array",
                    items: { $ref: "#/components/schemas/MerchantUser" },
                  },
                  pagination: { $ref: "#/components/schemas/PaginationMeta" },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid pagination query", "INVALID_INPUT"),
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
        403: errorResponse("Merchant required or inactive", "MERCHANT_REQUIRED"),
      },
    },
    post: {
      tags: ["Merchant Users"],
      summary: "Create a staff user inside the merchant (Owner only)",
      security: portalSecurity,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["email", "password"],
              properties: {
                email: { type: "string", format: "email", example: "staff@democoffee.vn" },
                password: { type: "string", minLength: 12, maxLength: 128, example: "staff-password-123" },
                name: { type: "string", example: "Bob" },
                phone: { type: "string", example: "0909888777" },
              },
            },
          },
        },
      },
      responses: {
        201: {
          description: "Staff user created",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["user"],
                properties: { user: { $ref: "#/components/schemas/MerchantUser" } },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
        403: errorResponse("Owner required", "OWNER_REQUIRED"),
        409: errorResponse("Email or phone already exists", "EMAIL_TAKEN"),
      },
    },
  },
  "/api/merchant/users/{id}/status": {
    patch: {
      tags: ["Merchant Users"],
      summary: "Activate or suspend a staff user (Owner only)",
      security: portalSecurity,
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 } },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["accountStatus"],
              properties: { accountStatus: { $ref: "#/components/schemas/AccountStatus" } },
            },
          },
        },
      },
      responses: {
        200: {
          description: "Staff user status updated",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["user"],
                properties: { user: { $ref: "#/components/schemas/MerchantUser" } },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
        403: errorResponse("Cannot suspend owner or self", "CANNOT_MODIFY_OWNER_STATUS"),
        404: errorResponse("User not found in merchant", "USER_NOT_FOUND"),
      },
    },
  },
} as const;
