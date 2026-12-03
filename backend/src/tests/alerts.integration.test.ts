import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { pool, closeDatabase } from "../config/db";
import { app } from "../app";
import { validateCap12Xml } from "../services/capService";

const email = `alerts-integration-${randomUUID()}@example.invalid`;
const password = "alerts-integration-password-123";
const alertIds: string[] = [];
let userId: string | undefined;
let token = "";

const polygon = {
  type: "Polygon",
  coordinates: [[[3.30, 6.40], [3.38, 6.40], [3.38, 6.46], [3.30, 6.46], [3.30, 6.40]]],
};

const polygonWithHole = {
  type: "Polygon",
  coordinates: [
    [[3.50, 6.50], [3.60, 6.50], [3.60, 6.60], [3.50, 6.60], [3.50, 6.50]],
    [[3.53, 6.53], [3.57, 6.53], [3.57, 6.57], [3.53, 6.57], [3.53, 6.53]],
  ],
};

function capReferencesFromOriginal(sender: string, identifier: string, sent: Date | string): string {
  const timestamp = new Date(sent).toISOString().replace(/\.\d{3}Z$/, "+00:00");
  return `${sender},${identifier},${timestamp}`;
}

function capPolygonsAsWkt(xml: string): string[] {
  return Array.from(xml.matchAll(/<polygon>([^<]+)<\/polygon>/g), (match) => {
    const pairs = (match[1] ?? "").trim().split(/\s+/);
    const coordinates = pairs.map((pair) => {
      const [lat, lng] = pair.split(",");
      if (!lat || !lng) throw new Error("Invalid CAP coordinate pair in test output.");
      return `${lng} ${lat}`;
    });
    return `POLYGON((${coordinates.join(",")}))`;
  });
}

describe("spatial alert API against disposable PostgreSQL/PostGIS", () => {
  it("preserves existing spatial endpoints, validates CAP XML, references cancellation messages, and round-trips supported polygons while rejecting holes", async () => {
    const registration = await request(app).post("/api/auth/register").send({ email, password });
    expect(registration.status).toBe(201);
    userId = registration.body.user.id as string;
    await pool.query("UPDATE users SET role = 'OPERATOR' WHERE id = $1", [userId]);

    const login = await request(app).post("/api/auth/login").send({ email, password });
    expect(login.status).toBe(200);
    token = login.body.accessToken as string;

    const forbidden = await request(app).post("/api/alerts").send({});
    expect(forbidden.status).toBe(401);

    const invalidRing = await request(app).post("/api/alerts").set("Authorization", `Bearer ${token}`).send({
      category: "Met", event: "Invalid test geometry", urgency: "Expected", severity: "Moderate",
      certainty: "Likely", areaDesc: "Test area", expiresInHours: 1,
      geometry: { type: "Polygon", coordinates: [[[3.3, 6.4], [3.4, 6.4], [3.4, 6.5], [3.3, 6.5]]] },
    });
    expect(invalidRing.status).toBe(400);

    const invalidTopology = await request(app).post("/api/alerts").set("Authorization", `Bearer ${token}`).send({
      category: "Met", event: "Self-intersecting test geometry", urgency: "Expected", severity: "Moderate",
      certainty: "Likely", areaDesc: "Test area", expiresInHours: 1,
      geometry: {
        type: "Polygon",
        coordinates: [[[3.30, 6.40], [3.38, 6.46], [3.30, 6.46], [3.38, 6.40], [3.30, 6.40]]],
      },
    });
    expect(invalidTopology.status).toBe(400);
    expect(invalidTopology.body.error).toBe("Alert geometry is invalid or empty.");

    const created = await request(app).post("/api/alerts").set("Authorization", `Bearer ${token}`).send({
      category: "Met",
      event: "Integration test flood",
      urgency: "Expected",
      severity: "Severe",
      certainty: "Likely",
      headline: "Test flood & road closure",
      description: "Synthetic integration-test record only.",
      instruction: "Do not treat as a public warning.",
      areaDesc: "Integration test polygon",
      expiresInHours: 1,
      geometry: polygon,
    });
    expect(created.status).toBe(201);
    expect(created.body.id).toBeTruthy();
    alertIds.push(created.body.id as string);

    const inside = await request(app).post("/api/alerts/check-location").send({ lat: 6.43, lng: 3.34 });
    expect(inside.status).toBe(200);
    expect(inside.body.matches).toHaveLength(1);
    expect(inside.body.matches[0].properties.event).toBe("Integration test flood");
    expect(inside.body.matches[0].properties.contains).toBe(true);
    expect(inside.body.matches[0].properties.distance_m).toBe(0);

    const outside = await request(app).post("/api/alerts/check-location").send({ lat: 6.60, lng: 3.60 });
    expect(outside.status).toBe(200);
    expect(outside.body.matches).toHaveLength(0);

    const invalidCoordinates = await request(app).post("/api/alerts/check-location").send({ lat: 91, lng: 3.34 });
    expect(invalidCoordinates.status).toBe(400);

    const viewport = await request(app).get("/api/alerts").query({
      severity: "Severe", category: "Met", status: "Actual", activeOnly: "true", bbox: "3.2,6.3,3.5,6.5",
    });
    expect(viewport.status).toBe(200);
    expect(viewport.body.type).toBe("FeatureCollection");
    expect(viewport.body.features).toHaveLength(1);

    const invalidBbox = await request(app).get("/api/alerts").query({ bbox: "3,6,2,7" });
    expect(invalidBbox.status).toBe(400);

    const originalRecord = await pool.query<{ sender: string; cap_identifier: string; sent: Date }>(
      "SELECT sender, cap_identifier, sent FROM alerts WHERE id = $1",
      [alertIds[0]],
    );
    const original = originalRecord.rows[0];
    expect(original).toBeTruthy();

    const cap = await request(app).get(`/api/alerts/${alertIds[0]}/cap.xml`);
    expect(cap.status).toBe(200);
    expect(cap.headers["content-type"]).toContain("application/cap+xml");
    expect(cap.text).toContain('xmlns="urn:oasis:names:tc:emergency:cap:1.2"');
    expect(cap.text).toContain("<headline>Test flood &amp; road closure</headline>");
    expect(cap.text).toContain("<polygon>6.4,3.3 6.4,3.38 6.46,3.38 6.46,3.3 6.4,3.3</polygon>");
    expect(cap.text).toMatch(/<sent>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00<\/sent>/);
    expect(() => validateCap12Xml(cap.text)).not.toThrow();
    expect(() => validateCap12Xml("<alert xmlns='urn:oasis:names:tc:emergency:cap:1.2'/>")).toThrow(/OASIS XSD validation/);

    const cancelled = await request(app).patch(`/api/alerts/${alertIds[0]}/cancel`).set("Authorization", `Bearer ${token}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.id).toBe(alertIds[0]);
    expect(cancelled.body.msgType).toBe("Cancel");
    expect(cancelled.body.cancellationId).toBeTruthy();
    alertIds.push(cancelled.body.cancellationId as string);

    const cancellationCap = await request(app).get(`/api/alerts/${cancelled.body.cancellationId}/cap.xml`);
    expect(cancellationCap.status).toBe(200);
    expect(cancellationCap.text).toContain("<msgType>Cancel</msgType>");
    const expectedReferences = capReferencesFromOriginal(original!.sender, original!.cap_identifier, original!.sent);
    expect(cancellationCap.text).toContain(`<references>${expectedReferences}</references>`);
    expect(() => validateCap12Xml(cancellationCap.text)).not.toThrow();

    const cancellationAudit = await pool.query<{ action: string; details: Record<string, unknown> }>(
      "SELECT action, details FROM audit_logs WHERE entity_type = 'alert' AND entity_id = $1 AND action = 'ALERT_CANCELLED'",
      [cancelled.body.cancellationId],
    );
    expect(cancellationAudit.rows).toHaveLength(1);
    expect(cancellationAudit.rows[0]?.details.originalAlertId).toBe(alertIds[0]);
    expect(cancellationAudit.rows[0]?.details.references).toBe(expectedReferences);

    const preservedOriginal = await pool.query<{ msg_type: string; cap_identifier: string }>(
      "SELECT msg_type, cap_identifier FROM alerts WHERE id = $1",
      [alertIds[0]],
    );
    expect(preservedOriginal.rows[0]?.msg_type).toBe("Alert");
    expect(preservedOriginal.rows[0]?.cap_identifier).toBe(original!.cap_identifier);

    const afterCancel = await request(app).post("/api/alerts/check-location").send({ lat: 6.43, lng: 3.34 });
    expect(afterCancel.body.matches).toHaveLength(0);

    const deletionDenied = await request(app).delete(`/api/alerts/${alertIds[0]}`).set("Authorization", `Bearer ${token}`);
    expect(deletionDenied.status).toBe(404);

    const simplePolygonWkts = capPolygonsAsWkt(cap.text);
    expect(simplePolygonWkts).toHaveLength(1);
    const simpleRoundTrip = await pool.query<{ matches: boolean }>(
      `SELECT ST_Equals(
         ST_UnaryUnion(ST_Collect(ST_GeomFromText(exported.wkt, 4326))),
         original.geom
       ) AS matches
       FROM alerts AS original
       CROSS JOIN unnest($1::text[]) AS exported(wkt)
       WHERE original.id = $2
       GROUP BY original.geom`,
      [simplePolygonWkts, alertIds[0]],
    );
    expect(simpleRoundTrip.rows[0]?.matches).toBe(true);

    const rejectedHole = await request(app).post("/api/alerts").set("Authorization", `Bearer ${token}`).send({
      category: "Geo",
      event: "Integration test polygon with exclusion hole",
      urgency: "Expected",
      severity: "Moderate",
      certainty: "Likely",
      areaDesc: "Polygon with an interior exclusion ring",
      expiresInHours: 1,
      geometry: polygonWithHole,
    });
    expect(rejectedHole.status).toBe(400);
    expect(rejectedHole.body.issues.some((issue: { message: string }) => issue.message.includes("CAP v1.2 does not support polygon interior rings"))).toBe(true);

    const postgisHoleSemantics = await pool.query<{ inside_hole: boolean; inside_polygon: boolean }>(
      `WITH candidate AS (
         SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom
       )
       SELECT
         ST_Intersects(geom, ST_SetSRID(ST_Point(3.55, 6.55), 4326)) AS inside_hole,
         ST_Intersects(geom, ST_SetSRID(ST_Point(3.51, 6.51), 4326)) AS inside_polygon
       FROM candidate`,
      [JSON.stringify(polygonWithHole)],
    );
    expect(postgisHoleSemantics.rows[0]?.inside_hole).toBe(false);
    expect(postgisHoleSemantics.rows[0]?.inside_polygon).toBe(true);

    // Simulate a trusted external ingestion path that persisted a valid PostGIS polygon with a hole.
    // The CAP export route must reject it rather than incorrectly treating the hole as included area.
    const storedHole = await pool.query<{ id: string }>(
      `INSERT INTO alerts (
         cap_identifier, sender, sender_name, sent, status, msg_type, source_type, scope,
         category, event, response_type, urgency, severity, certainty, expires, area_desc,
         geom, created_by
       )
       SELECT $2, sender, sender_name, NOW(), 'Exercise', 'Alert', source_type, scope,
              category, 'CAP hole export guard test', response_type, urgency, severity,
              certainty, NOW() + INTERVAL '1 hour', 'Hole export guard test area',
              ST_SetSRID(ST_GeomFromGeoJSON($3), 4326), created_by
       FROM alerts WHERE id = $1
       RETURNING id`,
      [alertIds[0], `urn:sentinelgrid:integration-hole:${randomUUID()}`, JSON.stringify(polygonWithHole)],
    );
    const storedHoleId = storedHole.rows[0]?.id;
    expect(storedHoleId).toBeTruthy();
    alertIds.push(storedHoleId as string);
    const rejectedHoleExport = await request(app).get(`/api/alerts/${storedHoleId}/cap.xml`);
    expect(rejectedHoleExport.status).toBe(422);
    expect(rejectedHoleExport.body.error).toContain("CAP v1.2 cannot represent polygon interior rings");

    const activeList = await request(app).get("/api/alerts").query({ activeOnly: "true" });
    expect(activeList.status).toBe(200);
    expect(activeList.body.features.every((feature: { properties: { status: string } }) => feature.properties.status === "Actual")).toBe(true);
  }, 60000);
});

afterAll(async () => {
  if (alertIds.length) await pool.query("DELETE FROM alerts WHERE id = ANY($1::uuid[])", [alertIds]);
  if (userId) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  await closeDatabase();
});
