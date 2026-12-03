import { Pool } from "pg";
import { env } from "./env";

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DB_POOL_MAX,
  connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
  idleTimeoutMillis: 30_000,
  ...(env.DB_SSL ? { ssl: { rejectUnauthorized: true } } : {}),
});

pool.on("error", (error: Error) => {
  // Do not log connection strings or query parameters.
  console.error("Unexpected idle PostgreSQL client error:", error.message);
});

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
