import { API_KEY_SCOPES } from "../modules/merchants/api-keys/api-keys.crypto.js";

export function errorResponse(description: string, exampleCode: string) {
  return {
    description,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/ErrorResponse" },
        example: { error: exampleCode },
      },
    },
  };
}

export const paginationQueryParameters = [
  { name: "page", in: "query", required: false, schema: { type: "integer", minimum: 1, default: 1 } },
  { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
] as const;

export const swaggerComponents = {
  securitySchemes: {
    AdminKeyAuth: {
      type: "apiKey",
      in: "header",
      name: "X-Admin-Key",
      description: "System admin secret key configured in ADMIN_API_KEY",
    },
    BearerAuth: {
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT",
      description: "Portal JWT access token obtained from POST /api/auth/login",
    },
    XApiKeyAuth: {
      type: "apiKey",
      in: "header",
      name: "X-Api-Key",
      description: "Server-to-server Merchant API Key (e.g. loy_live_...)",
    },
    ApiKeyBearerAuth: {
      type: "http",
      scheme: "bearer",
      description: "Server-to-server Merchant API Key passed as Authorization: Bearer loy_live_...",
    },
  },
  schemas: {
    ErrorResponse: {
      type: "object",
      required: ["error"],
      properties: {
        error: { type: "string", example: "INVALID_INPUT" },
      },
    },
    PaginationMeta: {
      type: "object",
      required: ["page", "limit", "total", "totalPages"],
      properties: {
        page: { type: "integer", example: 1 },
        limit: { type: "integer", example: 50 },
        total: { type: "integer", example: 2 },
        totalPages: { type: "integer", example: 1 },
      },
    },
    AccountStatus: {
      type: "string",
      enum: ["ACTIVE", "SUSPENDED"],
    },
    ApiKeyScope: {
      type: "string",
      enum: [...API_KEY_SCOPES],
    },
    Merchant: {
      type: "object",
      required: ["id", "name", "slug", "isActive"],
      properties: {
        id: { type: "integer", example: 1 },
        name: { type: "string", example: "Demo Coffee" },
        slug: { type: "string", example: "demo-coffee" },
        isActive: { type: "boolean", example: true },
      },
    },
    User: {
      type: "object",
      required: ["id", "email", "phone", "name", "isOwner", "accountStatus", "isActive"],
      properties: {
        id: { type: "integer", example: 1 },
        email: { type: "string", format: "email", example: "owner@democoffee.vn" },
        phone: { type: "string", nullable: true, example: "0901234567" },
        name: { type: "string", nullable: true, example: "Alice" },
        isOwner: { type: "boolean", example: true },
        accountStatus: { $ref: "#/components/schemas/AccountStatus" },
        isActive: { type: "boolean", example: true },
      },
    },
    AuthenticatedUser: {
      allOf: [
        { $ref: "#/components/schemas/User" },
        {
          type: "object",
          required: ["merchantId", "merchantIsActive"],
          properties: {
            merchantId: { type: "integer", nullable: true, example: 1 },
            merchantIsActive: { type: "boolean", nullable: true, example: true },
          },
        },
      ],
    },
    MerchantUser: {
      type: "object",
      required: ["id", "email", "phone", "name", "isOwner", "accountStatus", "createdAt", "updatedAt"],
      properties: {
        id: { type: "integer", example: 2 },
        email: { type: "string", format: "email", example: "staff@democoffee.vn" },
        phone: { type: "string", nullable: true, example: "0909888777" },
        name: { type: "string", nullable: true, example: "Bob" },
        isOwner: { type: "boolean", example: false },
        accountStatus: { $ref: "#/components/schemas/AccountStatus" },
        createdAt: { type: "string", format: "date-time" },
        updatedAt: { type: "string", format: "date-time" },
      },
    },
    AdminMerchantListItem: {
      allOf: [
        { $ref: "#/components/schemas/Merchant" },
        {
          type: "object",
          required: ["owner", "createdAt"],
          properties: {
            owner: {
              type: "object",
              required: ["id", "email", "name", "phone"],
              properties: {
                id: { type: "integer", example: 1 },
                email: { type: "string", format: "email" },
                name: { type: "string", nullable: true },
                phone: { type: "string", nullable: true },
              },
            },
            createdAt: { type: "string", format: "date-time" },
          },
        },
      ],
    },
    ApiKeySummary: {
      type: "object",
      required: ["id", "name", "keyPrefix", "scopes", "lastUsedAt", "expiresAt", "revokedAt", "createdAt"],
      properties: {
        id: { type: "integer", example: 1 },
        name: { type: "string", example: "POS Server" },
        keyPrefix: { type: "string", example: "loy_live_a1b2c3d4" },
        scopes: {
          type: "array",
          items: { $ref: "#/components/schemas/ApiKeyScope" },
        },
        lastUsedAt: { type: "string", format: "date-time", nullable: true },
        expiresAt: { type: "string", format: "date-time", nullable: true },
        revokedAt: { type: "string", format: "date-time", nullable: true },
        createdAt: { type: "string", format: "date-time" },
      },
    },
    EngineCustomer: {
      type: "object",
      required: [
        "id",
        "merchantId",
        "externalCustomerId",
        "email",
        "phone",
        "displayName",
        "metadata",
        "createdAt",
        "updatedAt",
      ],
      properties: {
        id: { type: "integer", example: 10 },
        merchantId: { type: "integer", example: 1 },
        externalCustomerId: { type: "string", example: "CUS-001" },
        email: { type: "string", format: "email", nullable: true, example: "customer@example.com" },
        phone: { type: "string", nullable: true, example: "0901234567" },
        displayName: { type: "string", nullable: true, example: "Nguyen Van A" },
        metadata: { type: "object", additionalProperties: true, nullable: true },
        createdAt: { type: "string", format: "date-time" },
        updatedAt: { type: "string", format: "date-time" },
      },
    },
  },
} as const;
