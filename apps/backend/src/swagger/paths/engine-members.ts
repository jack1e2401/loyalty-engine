import { errorResponse } from "../components.js";

const engineSecurity = [{ XApiKeyAuth: [] }, { ApiKeyBearerAuth: [] }];

export const engineMemberPaths = {
  "/api/engine/v1/members/identify": {
    post: {
      tags: ["Engine Members"],
      summary: "Upsert a customer within the merchant by email",
      description: "Requires API key scope `members:write`.",
      security: engineSecurity,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["email"],
              properties: {
                email: { type: "string", format: "email", example: "customer@example.com" },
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
          description: "Member created",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["member", "created"],
                properties: {
                  member: { $ref: "#/components/schemas/EngineMember" },
                  created: { type: "boolean", example: true },
                },
              },
            },
          },
        },
        200: {
          description: "Existing member matched/updated",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["member", "created"],
                properties: {
                  member: { $ref: "#/components/schemas/EngineMember" },
                  created: { type: "boolean", example: false },
                },
              },
            },
          },
        },
        400: errorResponse("Invalid input", "INVALID_INPUT"),
        401: errorResponse("Missing, invalid, revoked, or expired API key", "INVALID_API_KEY"),
        403: errorResponse("Missing scope members:write or inactive merchant", "INSUFFICIENT_SCOPE"),
        409: errorResponse("Phone already belongs to another member in this merchant", "MEMBER_PHONE_TAKEN"),
      },
    },
  },
  "/api/engine/v1/members": {
    get: {
      tags: ["Engine Members"],
      summary: "List or filter merchant customers by email or phone",
      description: "Requires API key scope `members:read`.",
      security: engineSecurity,
      parameters: [
        { name: "email", in: "query", required: false, schema: { type: "string", format: "email" } },
        { name: "phone", in: "query", required: false, schema: { type: "string" } },
      ],
      responses: {
        200: {
          description: "Matched members",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["members"],
                properties: {
                  members: {
                    type: "array",
                    items: { $ref: "#/components/schemas/EngineMember" },
                  },
                },
              },
            },
          },
        },
        401: errorResponse("Invalid API key", "INVALID_API_KEY"),
        403: errorResponse("Insufficient scope", "INSUFFICIENT_SCOPE"),
      },
    },
  },
  "/api/engine/v1/members/{id}": {
    get: {
      tags: ["Engine Members"],
      summary: "Get a merchant customer by ID",
      description: "Requires API key scope `members:read`.",
      security: engineSecurity,
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 } },
      ],
      responses: {
        200: {
          description: "Member details",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["member"],
                properties: { member: { $ref: "#/components/schemas/EngineMember" } },
              },
            },
          },
        },
        401: errorResponse("Invalid API key", "INVALID_API_KEY"),
        403: errorResponse("Insufficient scope", "INSUFFICIENT_SCOPE"),
        404: errorResponse("Member not found in merchant", "MEMBER_NOT_FOUND"),
      },
    },
  },
} as const;
