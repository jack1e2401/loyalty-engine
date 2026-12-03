import { errorResponse } from "../components.js";

export const merchantProfilePaths = {
  "/api/merchant/me": {
    get: {
      tags: ["Merchant Profile"],
      summary: "Get active merchant profile for current user",
      security: [{ BearerAuth: [] }],
      responses: {
        200: {
          description: "Active merchant",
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
        401: errorResponse("Unauthorized", "UNAUTHORIZED"),
        403: errorResponse("Merchant required or inactive", "MERCHANT_REQUIRED"),
      },
    },
  },
} as const;
