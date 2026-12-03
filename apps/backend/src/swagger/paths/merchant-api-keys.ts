import { API_KEY_SCOPE } from "../../lib/api-key-scopes.js";
import { errorResponse, paginationQueryParameters } from "../components.js";

const portalSecurity = [{ BearerAuth: [] }];

export const merchantApiKeyPaths = {
  "/api/merchant/api-keys": {
    get: {
      tags: ["Merchant API Keys"],
      summary: "List API keys for the current merchant (Owner only)",
      security: portalSecurity,
      parameters: [...paginationQueryParameters],
      responses: {
        200: {
          description: "API key summaries (never includes plaintextKey or hash)",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["apiKeys", "pagination"],
                properties: {
                  apiKeys: {
                    type: "array",
                    items: { $ref: "#/components/schemas/ApiKeySummary" },
                  },
                  pagination: { $ref: "#/components/schemas/PaginationMeta" },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid pagination query", "INVALID_INPUT"),
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
        403: errorResponse("Owner required", "OWNER_REQUIRED"),
      },
    },
    post: {
      tags: ["Merchant API Keys"],
      summary: "Create a new server-to-server API key (Owner only)",
      security: portalSecurity,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["name", "scopes"],
              properties: {
                name: { type: "string", maxLength: 100, example: "POS Server" },
                scopes: {
                  type: "array",
                  minItems: 1,
                  items: { $ref: "#/components/schemas/ApiKeyScope" },
                  example: [API_KEY_SCOPE.CUSTOMERS_READ, API_KEY_SCOPE.CUSTOMERS_WRITE],
                },
                expiresAt: { type: "string", format: "date-time", nullable: true },
              },
            },
          },
        },
      },
      responses: {
        201: {
          description: "API key created — plaintextKey is returned only once",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["apiKey", "plaintextKey"],
                properties: {
                  apiKey: { $ref: "#/components/schemas/ApiKeySummary" },
                  plaintextKey: { type: "string", example: "a1b2c3d4e5f60708_..." },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
        403: errorResponse("Owner required", "OWNER_REQUIRED"),
      },
    },
  },
  "/api/merchant/api-keys/{id}": {
    delete: {
      tags: ["Merchant API Keys"],
      summary: "Revoke a merchant API key (Owner only)",
      security: portalSecurity,
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 } },
      ],
      responses: {
        200: {
          description: "API key revoked",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["apiKey"],
                properties: { apiKey: { $ref: "#/components/schemas/ApiKeySummary" } },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
        403: errorResponse("Owner required", "OWNER_REQUIRED"),
        404: errorResponse("API key not found", "API_KEY_NOT_FOUND"),
      },
    },
  },
} as const;
