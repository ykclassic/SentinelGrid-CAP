import { randomUUID } from "node:crypto";
import { pool } from "../config/db";
import { env } from "../config/env";

const USGS_SENDER = "earthquake.usgs.gov";
const FEED_LOCK_KEY = 71420420261203;
const MIN_MAGNITUDE = 4.5;
const HOUR_MS = 60 * 60 * 1000;

type UsgsFeature = {
  type: "Feature";
  id: string;
  properties: {
    mag: number;
    place: string;
    time: number;
    updated?: number;
    url: string;
  };
  geometry: {
    type: "Point";
    coordinates: [number, number, number?];
  };
};

type UsgsFeed = { type: "FeatureCollection"; features: unknown[] };

export type FeedSyncResult = {
  runId: string;
  source: "USGS";
  status: "SUCCEEDED";
  fetched: number;
  inserted: number;
  updated: number;
  unchanged: number;
  skipped: number;
};

export class FeedSyncInProgressError extends Error {
  constructor() {
    super("A hazard-feed synchronization is already running.");
    this.name = "FeedSyncInProgressError";
  }
}

export class FeedProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedProviderError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFeature(value: unknown): UsgsFeature | null {
  if (!isRecord(value) || value.type !== "Feature" || typeof value.id !== "string" || !value.id.trim()) return null;
  const properties = value.properties;
  const geometry = value.geometry;
  if (!isRecord(properties) || !isRecord(geometry) || geometry.type !== "Point") return null;
  const coordinates = geometry.coordinates;
  if (!Array.isArray(coordinates) || (coordinates.length !== 2 && coordinates.length !== 3)) return null;
  const [longitude, latitude, depthKm] = coordinates;
  const magnitude = properties.mag;
  const eventTime = properties.time;
  const updatedTime = properties.updated;
  const place = properties.place;
  const url = properties.url;
  if (typeof magnitude !== "number" || !Number.isFinite(magnitude) || magnitude < MIN_MAGNITUDE || magnitude > 10 ||
      typeof eventTime !== "number" || !Number.isFinite(eventTime) || eventTime <= 0 || !Number.isFinite(new Date(eventTime).getTime()) ||
      (updatedTime !== undefined && (typeof updatedTime !== "number" || !Number.isFinite(updatedTime) || updatedTime <= 0 || !Number.isFinite(new Date(updatedTime).getTime()))) ||
      typeof place !== "string" || !place.trim() ||
      typeof url !== "string" || !url.startsWith("https://") ||
      typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      (depthKm !== undefined && (typeof depthKm !== "number" || !Number.isFinite(depthKm) || depthKm < -10 || depthKm > 1000))) return null;

  return {
    type: "Feature",
    id: value.id,
    properties: {
      mag: magnitude,
      place: place.trim(),
      time: eventTime,
      ...(typeof updatedTime === "number" ? { updated: updatedTime } : {}),
      url,
    },
    geometry: { type: "Point", coordinates: typeof depthKm === "number" ? [longitude, latitude, depthKm] : [longitude, latitude] },
  };
}

function severityForMagnitude(magnitude: number): "Minor" | "Moderate" | "Severe" | "Extreme" {
  if (magnitude >= 7) return "Extreme";
  if (magnitude >= 6) return "Severe";
  if (magnitude >= 5) return "Moderate";
  return "Minor";
}

function urgencyForMagnitude(magnitude: number): "Expected" | "Immediate" {
  return magnitude >= 6.5 ? "Immediate" : "Expected";
}

export async function syncUsgsEarthquakeFeed(options: { fetchImpl?: typeof fetch; triggeredByUserId?: string } = {}): Promise<FeedSyncResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const client = await pool.connect();
  let runId: string | undefined;

  try {
    runId = randomUUID();
    await client.query(
      "INSERT INTO feed_sync_runs (id, source_type, status, triggered_by_user_id, started_at) VALUES ($1, 'USGS', 'RUNNING', $2, NOW())",
      [runId, options.triggeredByUserId ?? null],
    );

    let response: Response;
    try {
      response = await fetchImpl(env.USGS_FEED_URL, {
        method: "GET",
        headers: { Accept: "application/geo+json, application/json" },
        signal: AbortSignal.timeout(env.FEED_REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new FeedProviderError("USGS earthquake feed request failed or timed out.");
    }
    if (!response.ok) throw new FeedProviderError(`USGS earthquake feed returned HTTP ${response.status}.`);

    let payload: unknown;
    try { payload = await response.json() as unknown; }
    catch { throw new FeedProviderError("USGS earthquake feed returned invalid JSON."); }
    if (!isRecord(payload) || payload.type !== "FeatureCollection" || !Array.isArray(payload.features)) {
      throw new FeedProviderError("USGS earthquake feed did not contain a GeoJSON FeatureCollection.");
    }

    const feed = payload as UsgsFeed;
    const parsedFeatures = feed.features.map(parseFeature);
    const accepted = parsedFeatures.filter((feature): feature is UsgsFeature => feature !== null);
    const skipped = parsedFeatures.length - accepted.length;
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;

    await client.query("BEGIN");
    try {
      // Transaction-scoped advisory locks work with Neon transaction pooling.
      const lock = await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_xact_lock($1) AS acquired", [FEED_LOCK_KEY]);
      if (lock.rows[0]?.acquired !== true) throw new FeedSyncInProgressError();

      for (const feature of accepted) {
        const [longitude, latitude, depthKm] = feature.geometry.coordinates;
        const magnitude = feature.properties.mag;
        const eventTime = new Date(feature.properties.time);
        const sent = new Date(feature.properties.updated ?? feature.properties.time);
        const expires = new Date(Math.max(sent.getTime() + 6 * HOUR_MS, eventTime.getTime() + 24 * HOUR_MS));
        const radiusMeters = env.USGS_BUFFER_RADIUS_METERS;
        const headline = `Magnitude ${magnitude.toFixed(1)} earthquake — ${feature.properties.place}`;
        const description = [
          `USGS reports a magnitude ${magnitude.toFixed(1)} earthquake.`,
          typeof depthKm === "number" ? `Reported depth: ${depthKm.toFixed(1)} km.` : "",
          "The mapped buffer is an approximate display area around the epicentre, not an authoritative impact boundary.",
          `Source event: ${feature.properties.url}`,
        ].filter(Boolean).join(" ");
        const areaDesc = `${feature.properties.place}; approximate ${(radiusMeters / 1000).toFixed(1)} km display buffer around the epicentre (not an authoritative impact boundary).`;
        const rawPayload = JSON.stringify(feature);
        const result = await client.query<{ inserted: boolean }>(
          `INSERT INTO alerts (
            cap_identifier, sender, sender_name, sent, status, msg_type, source_type, scope,
            category, event, response_type, urgency, severity, certainty, headline, description,
            effective, onset, expires, area_desc, geom, source_url, source_event_id, raw_payload
          ) VALUES (
            $1, $2, 'United States Geological Survey', $3, 'Actual', 'Alert', 'USGS', 'Public',
            'Geo', $4, ARRAY['Monitor'], $5, $6, 'Observed', $7, $8,
            $9, $9, $10, $11,
            ST_Multi(ST_Buffer(ST_SetSRID(ST_Point($12, $13), 4326)::geography, $14)::geometry),
            $15, $16, $17::jsonb
          )
          ON CONFLICT (source_type, source_event_id) WHERE source_event_id IS NOT NULL
          DO UPDATE SET
            sent = EXCLUDED.sent,
            event = EXCLUDED.event,
            urgency = EXCLUDED.urgency,
            severity = EXCLUDED.severity,
            headline = EXCLUDED.headline,
            description = EXCLUDED.description,
            effective = EXCLUDED.effective,
            onset = EXCLUDED.onset,
            expires = EXCLUDED.expires,
            area_desc = EXCLUDED.area_desc,
            geom = EXCLUDED.geom,
            source_url = EXCLUDED.source_url,
            raw_payload = EXCLUDED.raw_payload,
            updated_at = NOW()
          WHERE alerts.sent IS DISTINCT FROM EXCLUDED.sent
             OR alerts.raw_payload IS DISTINCT FROM EXCLUDED.raw_payload
          RETURNING (xmax = 0) AS inserted`,
          [
            `urn:usgs:earthquake:${feature.id}`, USGS_SENDER, sent, feature.properties.place,
            urgencyForMagnitude(magnitude), severityForMagnitude(magnitude), headline, description,
            eventTime, expires, areaDesc, longitude, latitude, radiusMeters,
            feature.properties.url, feature.id, rawPayload,
          ],
        );
        const row = result.rows[0];
        if (!row) unchanged += 1;
        else if (row.inserted) inserted += 1;
        else updated += 1;
      }

      await client.query(
        `UPDATE feed_sync_runs
         SET status = 'SUCCEEDED', finished_at = NOW(), fetched_count = $2,
             inserted_count = $3, updated_count = $4, unchanged_count = $5,
             skipped_count = $6, error_summary = NULL
         WHERE id = $1`,
        [runId, feed.features.length, inserted, updated, unchanged, skipped],
      );
      await client.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details) VALUES ($1, 'HAZARD_FEED_SYNC_SUCCEEDED', 'feed_sync_run', $2, $3::jsonb)",
        [options.triggeredByUserId ?? null, runId, JSON.stringify({ sourceType: "USGS", fetched: feed.features.length, inserted, updated, unchanged, skipped })],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }

    return { runId, source: "USGS", status: "SUCCEEDED", fetched: feed.features.length, inserted, updated, unchanged, skipped };
  } catch (error) {
    if (runId) {
      const message = error instanceof FeedProviderError || error instanceof FeedSyncInProgressError
        ? error.message
        : "Hazard-feed synchronization failed.";
      await client.query(
        "UPDATE feed_sync_runs SET status = 'FAILED', finished_at = NOW(), error_summary = $2 WHERE id = $1",
        [runId, message],
      ).catch(() => undefined);
      await client.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details) VALUES ($1, 'HAZARD_FEED_SYNC_FAILED', 'feed_sync_run', $2, $3::jsonb)",
        [options.triggeredByUserId ?? null, runId, JSON.stringify({ sourceType: "USGS", error: message })],
      ).catch(() => undefined);
    }
    throw error;
  } finally {
    client.release();
  }
}
