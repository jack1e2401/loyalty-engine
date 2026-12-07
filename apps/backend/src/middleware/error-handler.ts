import type { ErrorRequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";

export const errorHandler: ErrorRequestHandler = (error: unknown, request, response, _next) => {
  if (error instanceof HttpError) {
    if (error.retryable !== undefined) {
      response.status(error.statusCode).json({
        error: error.code,
        code: error.code,
        retryable: error.retryable,
      });
      return;
    }
    response.status(error.statusCode).json({ error: error.code });
    return;
  }

  const isEventsRoute = request.originalUrl.startsWith("/api/engine/v1/events");

  if (typeof error === "object" && error !== null && "type" in error && error.type === "entity.parse.failed") {
    if (isEventsRoute) {
      response.status(400).json({ error: "INVALID_EVENT", code: "INVALID_EVENT", retryable: false });
      return;
    }
    response.status(400).json({ error: "INVALID_INPUT" });
    return;
  }
  if (typeof error === "object" && error !== null && "type" in error && error.type === "entity.too.large") {
    if (isEventsRoute) {
      response.status(413).json({
        error: "PAYLOAD_TOO_LARGE",
        code: "PAYLOAD_TOO_LARGE",
        retryable: false,
      });
      return;
    }
    response.status(413).json({ error: "PAYLOAD_TOO_LARGE" });
    return;
  }

  console.error(error);
  response.status(500).json({ error: "INTERNAL_ERROR" });
};
