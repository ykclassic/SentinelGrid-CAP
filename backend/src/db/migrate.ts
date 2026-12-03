import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pool, closeDatabase } from "../config/db";

async function migrate(): Promise<void> {
  const schemaPath = resolve(__dirname, "schema.sql");
  const schema = await readFile(schemaPath, "utf8");
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [71420261203]);
    await client.query(schema);
    await client.query("COMMIT");
    console.info("Database migration completed successfully.");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

migrate()
  .catch((error: unknown) => {
    console.error("Database migration failed:", error instanceof Error ? error.message : "Unknown error");
    process.exitCode = 1;
  })
  .finally(closeDatabase);
