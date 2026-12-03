import { errorResponse, paginationQueryParameters } from "../components.js";

const adminSecurity = [{ AdminKeyAuth: [] }];

export const adminMerchantPaths = {
  "/api/admin/merchants": {
    get: {
      tags: ["Admin"],
      summary: "List provisioned merchants",
      security: adminSecurity,
      parameters: [...paginationQueryParameters],
      responses: {
        200: {
          description: "Merchant list",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["merchants", "pagination"],
                properties: {
                  merchants: {
                    type: "array",
                    items: { $ref: "#/components/schemas/AdminMerchantListItem" },
                  },
                  pagination: { $ref: "#/components/schemas/PaginationMeta" },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid pagination query", "INVALID_INPUT"),
        401: errorResponse("Missing or invalid X-Admin-Key", "INVALID_ADMIN_KEY"),
        503: errorResponse("ADMIN_API_KEY is not configured", "ADMIN_API_NOT_CONFIGURED"),
      },
    },
    post: {
      tags: ["Admin"],
      summary: "Provision a new merchant and owner account",
      security: adminSecurity,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["email", "password", "merchantName", "merchantSlug"],
              properties: {
                email: { type: "string", format: "email", example: "owner@democoffee.vn" },
                password: { type: "string", minLength: 12, maxLength: 128, example: "strong-password-123" },
                name: { type: "string", example: "Alice" },
                phone: { type: "string", example: "0901234567" },
                merchantName: { type: "string", example: "Demo Coffee" },
                merchantSlug: { type: "string", example: "demo-coffee" },
              },
            },
          },
        },
      },
      responses: {
        201: {
          description: "Merchant and owner created",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["merchant", "user"],
                properties: {
                  merchant: { $ref: "#/components/schemas/Merchant" },
                  user: { $ref: "#/components/schemas/User" },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Missing or invalid X-Admin-Key", "INVALID_ADMIN_KEY"),
        409: errorResponse("Email, phone, or merchantSlug already exists", "MERCHANT_SLUG_TAKEN"),
        503: errorResponse("ADMIN_API_KEY is not configured", "ADMIN_API_NOT_CONFIGURED"),
      },
    },
  },
  "/api/admin/merchants/{id}/status": {
    patch: {
      tags: ["Admin"],
      summary: "Activate or deactivate a merchant tenant",
      security: adminSecurity,
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 } },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["isActive"],
              properties: { isActive: { type: "boolean", example: true } },
            },
          },
        },
      },
      responses: {
        200: {
          description: "Merchant status updated",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["merchant"],
                properties: { merchant: { $ref: "#/components/schemas/Merchant" } },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Missing or invalid X-Admin-Key", "INVALID_ADMIN_KEY"),
        404: errorResponse("Merchant not found", "MERCHANT_NOT_FOUND"),
        503: errorResponse("ADMIN_API_KEY is not configured", "ADMIN_API_NOT_CONFIGURED"),
      },
    },
  },
} as const;
