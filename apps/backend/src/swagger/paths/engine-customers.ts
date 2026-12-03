import { API_KEY_SCOPE } from "../../lib/api-key-scopes.js";
import { errorResponse, paginationQueryParameters } from "../components.js";

const engineSecurity = [{ XApiKeyAuth: [] }, { ApiKeyBearerAuth: [] }];

export const engineCustomerPaths = {
  "/api/engine/v1/customers/identify": {
    post: {
      tags: ["Engine Customers"],
      summary: "Upsert a customer within the merchant by externalCustomerId",
      description: `Idempotent upsert by (merchantId, externalCustomerId). Omitted optional fields do not overwrite existing values. Requires API key scope \`${API_KEY_SCOPE.CUSTOMERS_WRITE}\`.`,
      security: engineSecurity,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["externalCustomerId"],
              properties: {
                externalCustomerId: { type: "string", example: "CUS-001" },
                email: { type: "string", format: "email", nullable: true, example: "customer@example.com" },
                phone: { type: "string", nullable: true, example: "0901234567" },
                displayName: { type: "string", nullable: true, example: "Nguyen Van A" },
                metadata: { type: "object", additionalProperties: true, nullable: true },
              },
            },
          },
        },
      },
      responses: {
        201: {
          description: "Customer created",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["customer", "created"],
                properties: {
                  customer: { $ref: "#/components/schemas/EngineCustomer" },
                  created: { type: "boolean", example: true },
                },
              },
            },
          },
        },
        200: {
          description: "Existing customer matched/updated",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["customer", "created"],
                properties: {
                  customer: { $ref: "#/components/schemas/EngineCustomer" },
                  created: { type: "boolean", example: false },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Missing, invalid, revoked, or expired API key", "INVALID_API_KEY"),
        403: errorResponse(`Missing scope ${API_KEY_SCOPE.CUSTOMERS_WRITE} or inactive merchant`, "INSUFFICIENT_SCOPE"),
      },
    },
  },
  "/api/engine/v1/customers": {
    get: {
      tags: ["Engine Customers"],
      summary: "List or filter merchant customers by externalCustomerId, email, or phone",
      description: `Requires API key scope \`${API_KEY_SCOPE.CUSTOMERS_READ}\`.`,
      security: engineSecurity,
      parameters: [
        { name: "externalCustomerId", in: "query", required: false, schema: { type: "string" } },
        { name: "email", in: "query", required: false, schema: { type: "string", format: "email" } },
        { name: "phone", in: "query", required: false, schema: { type: "string" } },
        ...paginationQueryParameters,
      ],
      responses: {
        200: {
          description: "Matched customers",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["customers", "pagination"],
                properties: {
                  customers: {
                    type: "array",
                    items: { $ref: "#/components/schemas/EngineCustomer" },
                  },
                  pagination: { $ref: "#/components/schemas/PaginationMeta" },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid filter or pagination query", "INVALID_INPUT"),
        401: errorResponse("Invalid API key", "INVALID_API_KEY"),
        403: errorResponse("Insufficient scope or inactive merchant", "INSUFFICIENT_SCOPE"),
      },
    },
  },
  "/api/engine/v1/customers/{id}": {
    get: {
      tags: ["Engine Customers"],
      summary: "Get a merchant customer by ID",
      description: `Requires API key scope \`${API_KEY_SCOPE.CUSTOMERS_READ}\`.`,
      security: engineSecurity,
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 } },
      ],
      responses: {
        200: {
          description: "Customer details",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["customer"],
                properties: { customer: { $ref: "#/components/schemas/EngineCustomer" } },
              },
            },
          },
        },
        400: errorResponse("Invalid customer ID", "INVALID_INPUT"),
        401: errorResponse("Invalid API key", "INVALID_API_KEY"),
        403: errorResponse("Insufficient scope or inactive merchant", "INSUFFICIENT_SCOPE"),
        404: errorResponse("Customer not found in merchant", "CUSTOMER_NOT_FOUND"),
      },
    },
  },
} as const;
