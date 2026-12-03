import "dotenv/config";
import { z } from "zod";

const booleanString = z.enum(["true", "false"]).default("false");
const positiveInteger = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const demoPassword = z.string().min(16).refine((value) => !/^(replace|change|your)_/i.test(value), "must be replaced with a unique secret before seeding");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url().refine((value) => value.startsWith("postgres://") || value.startsWith("postgresql://"), "DATABASE_URL must use postgres:// or postgresql://"),
  DB_SSL: booleanString,
  DB_POOL_MAX: positiveInteger(10),
  DB_CONNECTION_TIMEOUT_MS: positiveInteger(5000),
  DEMO_ADMIN_EMAIL: z.string().email().optional(),
  DEMO_ADMIN_PASSWORD: demoPassword.optional(),
  DEMO_OPERATOR_EMAIL: z.string().email().optional(),
  DEMO_OPERATOR_PASSWORD: demoPassword.optional(),
  DEMO_PUBLIC_EMAIL: z.string().email().optional(),
  DEMO_PUBLIC_PASSWORD: demoPassword.optional(),
  JWT_SECRET: z.string().default(""),
  JWT_ISSUER: z.string().min(1).default("sentinelgrid-cap"),
  JWT_AUDIENCE: z.string().min(1).default("sentinelgrid-api"),
  API_PORT: positiveInteger(3000),
  TRUST_PROXY_HOPS: z.coerce.number().int().nonnegative().default(0),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  AUTH_LOGIN_WINDOW_MS: positiveInteger(900000),
  AUTH_LOGIN_MAX_ATTEMPTS: positiveInteger(10),
  AUTH_REGISTER_WINDOW_MS: positiveInteger(3600000),
  AUTH_REGISTER_MAX_ATTEMPTS: positiveInteger(5),
});
const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
  throw new Error(`Invalid environment configuration:\n${details}`);
}
export const env = {
  ...parsed.data,
  DB_SSL: parsed.data.DB_SSL === "true",
  CORS_ORIGINS: parsed.data.CORS_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean),
} as const;

export function assertSecurityConfiguration(): void {
  if (Buffer.byteLength(env.JWT_SECRET, "utf8") < 32 || /^(replace|change|your)_/i.test(env.JWT_SECRET)) {
    throw new Error("JWT_SECRET must contain at least 32 bytes of cryptographically random data.");
  }
}
