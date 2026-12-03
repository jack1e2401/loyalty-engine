import { errorResponse } from "../components.js";

const portalSecurity = [{ BearerAuth: [] }];

export const merchantApiKeyPaths = {
  "/api/merchant/api-keys": {
    get: {
      tags: ["Merchant API Keys"],
      summary: "List API keys for the current merchant",
      security: portalSecurity,
      responses: {
        200: {
          description: "API key summaries (never includes plaintextKey or hash)",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["apiKeys"],
                properties: {
                  apiKeys: {
                    type: "array",
                    items: { $ref: "#/components/schemas/ApiKeySummary" },
                  },
                },
              },
            },
          },
        },
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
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
                  example: ["members:read", "members:write"],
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
                  plaintextKey: { type: "string", example: "loy_live_a1b2c3d4_..." },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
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
        403: errorResponse("Owner required", "OWNER_REQUIRED"),
        404: errorResponse("API key not found", "API_KEY_NOT_FOUND"),
      },
    },
  },
} as const;
