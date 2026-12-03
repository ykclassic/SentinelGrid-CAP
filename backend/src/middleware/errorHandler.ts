import type { ErrorRequestHandler } from "express";
import { env } from "../config/env";

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) return;
  if (env.NODE_ENV !== "production") console.error("Request failed:", error instanceof Error ? error.message : "Unknown error");
  else console.error("Request failed.");
  res.status(500).json({ error: "Internal server error." });
};
