export const healthPaths = {
  "/api/health": {
    get: {
      tags: ["Health"],
      summary: "Liveness check",
      responses: {
        200: {
          description: "Service is up",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["status"],
                properties: { status: { type: "string", example: "ok" } },
              },
            },
          },
        },
      },
    },
  },
  "/api/health/db": {
    get: {
      tags: ["Health"],
      summary: "Database connectivity check",
      responses: {
        200: {
          description: "Database connected",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["status", "database"],
                properties: {
                  status: { type: "string", example: "ok" },
                  database: { type: "string", example: "connected" },
                },
              },
            },
          },
        },
        503: {
          description: "Database unavailable",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["status", "database"],
                properties: {
                  status: { type: "string", example: "error" },
                  database: { type: "string", example: "unavailable" },
                },
              },
            },
          },
        },
      },
    },
  },
} as const;
