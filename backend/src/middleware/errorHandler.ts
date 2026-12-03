import type { ErrorRequestHandler } from "express";
import { env } from "../config/env";

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof Error && error.message === "Origin is not allowed by CORS.") {
    res.status(403).json({ error: "Origin is not allowed." });
    return;
  }

  const errorType = typeof error === "object" && error !== null && "type" in error
    ? String(error.type)
    : "";
  if (errorType === "entity.too.large") {
    res.status(413).json({ error: "Request body is too large." });
    return;
  }
  if (errorType === "entity.parse.failed") {
    res.status(400).json({ error: "Malformed JSON request body." });
    return;
  }

  if (env.NODE_ENV !== "production") {
    console.error("Request failed:", error instanceof Error ? error.message : "Unknown error");
  } else {
    console.error("Request failed.");
  }
  res.status(500).json({ error: "Internal server error." });
};
