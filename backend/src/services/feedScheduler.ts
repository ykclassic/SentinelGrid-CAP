import cron, { type ScheduledTask } from "node-cron";
import { env } from "../config/env";
import { syncUsgsEarthquakeFeed } from "./feedIngestor";

export function startFeedScheduler(): ScheduledTask | null {
  if (!env.FEED_INGESTION_ENABLED) {
    console.info("Automated hazard-feed ingestion is disabled; set FEED_INGESTION_ENABLED=true to enable it.");
    return null;
  }
  if (!cron.validate(env.FEED_SYNC_CRON)) {
    throw new Error("FEED_SYNC_CRON is not a valid cron expression.");
  }

  const task = cron.schedule(env.FEED_SYNC_CRON, () => {
    void syncUsgsEarthquakeFeed().then((result) => {
      console.info("Scheduled USGS feed synchronization completed.", {
        runId: result.runId,
        fetched: result.fetched,
        inserted: result.inserted,
        updated: result.updated,
        unchanged: result.unchanged,
        skipped: result.skipped,
      });
    }).catch((error: unknown) => {
      console.error("Scheduled USGS feed synchronization failed.", error instanceof Error ? error.message : "Unknown error");
    });
  }, { timezone: "UTC", name: "sentinelgrid-usgs-feed-sync" });

  console.info(`Automated USGS feed ingestion scheduled with cron "${env.FEED_SYNC_CRON}" (UTC).`);
  return task;
}
