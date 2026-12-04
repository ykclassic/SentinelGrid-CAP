import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pool, closeDatabase } from "../config/db";
import { app } from "../app";
import { validateCap12Xml } from "../services/capService";

const email = `feed-integration-${randomUUID()}@example.invalid`;
const password = "feed-integration-password-123";
const alertIds: string[] = [];
const runIds: string[] = [];
let userId: string | undefined;
let token = "";
let fetchMock: ReturnType<typeof vi.fn>;

const eventTime = Date.now() - 20 * 60 * 1000;
const feedPayload = {
  type: "FeatureCollection",
  metadata: { generated: Date.now(), url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson" },
  features: [
    {
      type: "Feature",
      properties: {
        mag: 5.2,
        place: "Test offshore event",
        time: eventTime,
        updated: eventTime + 60_000,
        url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000test1",
      },
      geometry: { type: "Point", coordinates: [30, 30, 10] },
      id: "us7000test1",
    },
    {
      type: "Feature",
      properties: { mag: 4.9, place: "Invalid latitude event", time: eventTime, updated: eventTime, url: "https://earthquake.usgs.gov/earthquakes/eventpage/invalid" },
      geometry: { type: "Point", coordinates: [3.4, 96, 10] },
      id: "invalid-coordinate-event",
    },
    {
      type: "Feature",
      properties: { mag: 5.0, place: "Invalid depth event", time: eventTime, url: "https://earthquake.usgs.gov/earthquakes/eventpage/invalid-depth" },
      geometry: { type: "Point", coordinates: [3.4, 6.0, 1001] },
      id: "invalid-depth-event",
    },
    {
      type: "Feature",
      properties: { mag: 11, place: "Invalid magnitude event", time: eventTime, url: "https://earthquake.usgs.gov/earthquakes/eventpage/invalid-mag" },
      geometry: { type: "Point", coordinates: [3.4, 6.0] },
      id: "invalid-magnitude-event",
    },
    {
      type: "Feature",
      properties: { mag: 5.0, place: "Missing coordinates event", time: eventTime, url: "https://earthquake.usgs.gov/earthquakes/eventpage/missing-coordinates" },
      geometry: { type: "Point", coordinates: [] },
      id: "missing-coordinates-event",
    },
  ],
};

describe("USGS hazard-feed ingestion against disposable PostgreSQL/PostGIS", () => {
  beforeAll(async () => {
    const registration = await request(app).post("/api/auth/register").send({ email, password });
    expect(registration.status).toBe(201);
    userId = registration.body.user.id as string;
    await pool.query("UPDATE users SET role = 'OPERATOR' WHERE id = $1", [userId]);
    const login = await request(app).post("/api/auth/login").send({ email, password });
    expect(login.status).toBe(200);
    token = login.body.accessToken as string;

    fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(feedPayload), {
      status: 200,
      headers: { "content-type": "application/geo+json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
  });

  it("requires OPERATOR/ADMIN and ingests, buffers, attributes and deduplicates USGS events", async () => {
    const unauthorized = await request(app).post("/api/alerts/sync-feeds");
    expect(unauthorized.status).toBe(401);

    const first = await request(app).post("/api/alerts/sync-feeds").set("Authorization", `Bearer ${token}`);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.source).toBe("USGS");
    expect(first.body.fetched).toBe(5);
    expect(first.body.inserted).toBe(1);
    expect(first.body.skipped).toBe(4);
    runIds.push(first.body.runId as string);

    const event = await pool.query<{
      id: string;
      cap_identifier: string;
      source_type: string;
      source_event_id: string;
      source_url: string;
      raw_payload: Record<string, unknown>;
      status: string;
      msg_type: string;
      area_desc: string;
      geometry_type: string;
      area_sq_km: number;
    }>(
      `SELECT id, cap_identifier, source_type, source_event_id, source_url, raw_payload,
              status, msg_type, area_desc, GeometryType(geom) AS geometry_type,
              ST_Area(geom::geography) / 1000000 AS area_sq_km
       FROM alerts WHERE source_type = 'USGS' AND source_event_id = 'us7000test1'`,
    );
    expect(event.rows).toHaveLength(1);
    alertIds.push(event.rows[0]!.id);
    expect(event.rows[0]?.cap_identifier).toBe("urn:usgs:earthquake:us7000test1");
    expect(event.rows[0]?.source_type).toBe("USGS");
    expect(event.rows[0]?.source_url).toBe("https://earthquake.usgs.gov/earthquakes/eventpage/us7000test1");
    expect(event.rows[0]?.raw_payload.id).toBe("us7000test1");
    expect(event.rows[0]?.status).toBe("Actual");
    expect(event.rows[0]?.msg_type).toBe("Alert");
    expect(event.rows[0]?.geometry_type).toBe("MULTIPOLYGON");
    expect(Number(event.rows[0]?.area_sq_km)).toBeGreaterThan(0);

    const capExport = await request(app).get(`/api/alerts/${event.rows[0]!.id}/cap.xml`);
    expect(capExport.status).toBe(200);
    expect(capExport.text).toContain("<category>Geo</category>");
    expect(capExport.text).toContain("Magnitude 5.2 earthquake");
    expect(() => validateCap12Xml(capExport.text)).not.toThrow();

    const visibleInSpatialApi = await request(app).get("/api/alerts").query({
      severity: "Moderate",
      category: "Geo",
      status: "Actual",
      activeOnly: "true",
      bbox: "29,29,31,31",
    });
    expect(visibleInSpatialApi.status).toBe(200);
    expect(visibleInSpatialApi.body.features).toHaveLength(1);
    expect(visibleInSpatialApi.body.features[0].properties.source_type).toBe("USGS");

    const locationCheck = await request(app).post("/api/alerts/check-location").send({ lat: 30, lng: 30 });
    expect(locationCheck.status).toBe(200);
    expect(locationCheck.body.matches).toHaveLength(1);
    expect(locationCheck.body.matches[0].properties.event).toBe("Test offshore event");

    const second = await request(app).post("/api/alerts/sync-feeds").set("Authorization", `Bearer ${token}`);
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body.inserted).toBe(0);
    expect(second.body.updated).toBe(0);
    expect(second.body.unchanged).toBe(1);
    expect(second.body.skipped).toBe(4);
    runIds.push(second.body.runId as string);

    const count = await pool.query<{ count: string }>(
      "SELECT count(*) FROM alerts WHERE source_type = 'USGS' AND source_event_id = 'us7000test1'",
    );
    expect(Number(count.rows[0]?.count)).toBe(1);

    // A changed provider update must refresh the same source event, not insert a duplicate.
    const primaryFeature = feedPayload.features[0]!;
    primaryFeature.properties.mag = 5.6;
    primaryFeature.properties.updated = eventTime + 120_000;
    const third = await request(app).post("/api/alerts/sync-feeds").set("Authorization", `Bearer ${token}`);
    expect(third.status, JSON.stringify(third.body)).toBe(200);
    expect(third.body.inserted).toBe(0);
    expect(third.body.updated).toBe(1);
    expect(third.body.unchanged).toBe(0);
    expect(third.body.skipped).toBe(4);
    runIds.push(third.body.runId as string);

    const refreshed = await pool.query<{ count: string; headline: string }>(
      "SELECT count(*)::text AS count, max(headline) AS headline FROM alerts WHERE source_type = 'USGS' AND source_event_id = 'us7000test1'",
    );
    expect(Number(refreshed.rows[0]?.count)).toBe(1);
    expect(refreshed.rows[0]?.headline).toContain("5.6");

    // Seed Exercise rows must retain their source and status after live ingestion.
    const seedRows = await pool.query<{ count: string }>(
      "SELECT count(*) FROM alerts WHERE sender = 'sentinelgrid.example.invalid' AND status = 'Exercise' AND source_type = 'OPERATOR' AND headline LIKE 'EXERCISE ONLY%'",
    );
    expect(Number(seedRows.rows[0]?.count)).toBe(2);

    const runs = await pool.query<{ status: string; inserted_count: number; updated_count: number; unchanged_count: number }>(
      "SELECT status, inserted_count, updated_count, unchanged_count FROM feed_sync_runs WHERE id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], id)",
      [runIds],
    );
    expect(runs.rows).toHaveLength(3);
    expect(runs.rows.every((row) => row.status === "SUCCEEDED")).toBe(true);
    expect(runs.rows[0]?.inserted_count).toBe(1);
    expect(runs.rows[1]?.unchanged_count).toBe(1);
    expect(runs.rows[2]?.updated_count).toBe(1);
  });

  it("records provider failures and returns a gateway error without inserting alerts", async () => {
    fetchMock.mockResolvedValueOnce(new Response("provider unavailable", { status: 503 }));
    const response = await request(app).post("/api/alerts/sync-feeds").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(502);
    expect(response.body.error).toContain("HTTP 503");
    const failedRun = await pool.query<{ id: string; status: string; error_summary: string }>(
      "SELECT id, status, error_summary FROM feed_sync_runs WHERE triggered_by_user_id = $1 AND status = 'FAILED' ORDER BY started_at DESC LIMIT 1",
      [userId],
    );
    expect(failedRun.rows).toHaveLength(1);
    runIds.push(failedRun.rows[0]!.id);
    expect(failedRun.rows[0]?.error_summary).toContain("HTTP 503");
    const count = await pool.query<{ count: string }>(
      "SELECT count(*) FROM alerts WHERE source_type = 'USGS' AND source_event_id = 'us7000test1'",
    );
    expect(Number(count.rows[0]?.count)).toBe(1);
  });

  it("uses a transaction-scoped advisory lock and rejects concurrent persistence", async () => {
    const lockClient = await pool.connect();
    try {
      await lockClient.query("BEGIN");
      await lockClient.query("SELECT pg_advisory_xact_lock($1)", [71420420261203]);
      const response = await request(app).post("/api/alerts/sync-feeds")
        .set("Authorization", `Bearer ${token}`);
      expect(response.status).toBe(409);
      const failedRun = await pool.query<{ id: string; status: string; error_summary: string }>(
        "SELECT id, status, error_summary FROM feed_sync_runs WHERE triggered_by_user_id = $1 AND error_summary = 'A hazard-feed synchronization is already running.' ORDER BY started_at DESC LIMIT 1",
        [userId],
      );
      expect(failedRun.rows).toHaveLength(1);
      expect(failedRun.rows[0]?.status).toBe("FAILED");
      runIds.push(failedRun.rows[0]!.id);
    } finally {
      await lockClient.query("ROLLBACK");
      lockClient.release();
    }
  });

  it("does not allow PUBLIC users to trigger ingestion", async () => {
    const publicRegistration = await request(app).post("/api/auth/register").send({
      email: `feed-public-${randomUUID()}@example.invalid`,
      password,
    });
    expect(publicRegistration.status).toBe(201);
    const publicLogin = await request(app).post("/api/auth/login").send({
      email: publicRegistration.body.user.email,
      password,
    });
    expect(publicLogin.status).toBe(200);
    const response = await request(app).post("/api/alerts/sync-feeds")
      .set("Authorization", `Bearer ${publicLogin.body.accessToken as string}`);
    expect(response.status).toBe(403);
    await pool.query("DELETE FROM users WHERE id = $1", [publicRegistration.body.user.id]);
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (alertIds.length) await pool.query("DELETE FROM alerts WHERE id = ANY($1::uuid[])", [alertIds]);
  if (runIds.length) await pool.query("DELETE FROM feed_sync_runs WHERE id = ANY($1::uuid[])", [runIds]);
  if (userId) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  await closeDatabase();
});
