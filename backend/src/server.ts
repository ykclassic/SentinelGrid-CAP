import { app } from "./app";
import { assertSecurityConfiguration, env } from "./config/env";
import { closeDatabase } from "./config/db";
import { startFeedScheduler } from "./services/feedScheduler";

assertSecurityConfiguration();
const feedTask = startFeedScheduler();
const server = app.listen(env.API_PORT, () => console.info(`SentinelGrid API listening on port ${env.API_PORT}.`));
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`Received ${signal}; shutting down.`);
  feedTask?.stop();
  server.close(async (error) => {
    try { await closeDatabase(); process.exitCode = error ? 1 : 0; }
    catch { process.exitCode = 1; }
  });
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
