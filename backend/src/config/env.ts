import "dotenv/config";
import { z } from "zod";

const booleanString = z.enum(["true", "false"]).default("false");
const positiveInteger = (fallback: number) =>
  z.coerce.number().int().positive().default(fallback);

const demoPassword = z
  .string()
  .min(16)
  .refine(
    (value) => !/^(replace|change|your)_/i.test(value),
    "must be replaced with a unique secret before seeding",
  );

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url().refine(
    (value) => value.startsWith("postgres://") || value.startsWith("postgresql://"),
    "DATABASE_URL must use the postgres:// or postgresql:// scheme",
  ),
  DB_SSL: booleanString,
  DB_POOL_MAX: positiveInteger(10),
  DB_CONNECTION_TIMEOUT_MS: positiveInteger(5000),
  DEMO_ADMIN_EMAIL: z.string().email(),
  DEMO_ADMIN_PASSWORD: demoPassword,
  DEMO_OPERATOR_EMAIL: z.string().email(),
  DEMO_OPERATOR_PASSWORD: demoPassword,
  DEMO_PUBLIC_EMAIL: z.string().email(),
  DEMO_PUBLIC_PASSWORD: demoPassword,
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("\n");
  throw new Error(`Invalid environment configuration:\n${details}`);
}

export const env = {
  ...parsed.data,
  DB_SSL: parsed.data.DB_SSL === "true",
} as const;
