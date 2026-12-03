import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { env } from "./config/env";
import authRoutes from "./routes/auth.routes";
import alertRoutes from "./routes/alerts.routes";
import { errorHandler } from "./middleware/errorHandler";

export const app = express();
const allowedOrigins = new Set<string>(env.CORS_ORIGINS);
app.disable("x-powered-by");
app.set("trust proxy", env.TRUST_PROXY_HOPS);
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) { callback(null, true); return; }
    callback(new Error("Origin is not allowed by CORS."));
  },
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"],
  credentials: false,
  maxAge: 600,
}));
app.use(express.json({ limit: "100kb", strict: true }));
app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));
app.use("/api/auth/register", rateLimit({ windowMs: env.AUTH_REGISTER_WINDOW_MS, limit: env.AUTH_REGISTER_MAX_ATTEMPTS, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many registration attempts. Try again later." } }));
app.use("/api/auth/login", rateLimit({ windowMs: env.AUTH_LOGIN_WINDOW_MS, limit: env.AUTH_LOGIN_MAX_ATTEMPTS, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many login attempts. Try again later." } }));
app.use("/api/auth", authRoutes);
app.use("/api/alerts", alertRoutes);
app.use((_req, res) => res.status(404).json({ error: "Not found." }));
app.use(errorHandler);
