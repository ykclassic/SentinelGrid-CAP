import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { pool, closeDatabase } from "../config/db";
import { app } from "../app";

const email = `alerts-integration-${randomUUID()}@example.invalid`;
const password = "alerts-integration-password-123";
const alertIds: string[] = [];
let userId: string | undefined;
let token = "";

const polygon = {
  type: "Polygon",
  coordinates: [[[3.30, 6.40], [3.38, 6.40], [3.38, 6.46], [3.30, 6.46], [3.30, 6.40]]],
};

describe("spatial alert API against disposable PostgreSQL/PostGIS", () => {
  it("creates a polygon alert, queries containment and viewport, exports CAP XML, and cancels", async () => {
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

    const cap = await request(app).get(`/api/alerts/${alertIds[0]}/cap.xml`);
    expect(cap.status).toBe(200);
    expect(cap.headers["content-type"]).toContain("application/cap+xml");
    expect(cap.text).toContain('xmlns="urn:oasis:names:tc:emergency:cap:1.2"');
    expect(cap.text).toContain("<headline>Test flood &amp; road closure</headline>");
    expect(cap.text).toContain("<polygon>6.4,3.3 6.4,3.38 6.46,3.38 6.46,3.3 6.4,3.3</polygon>");

    const cancelled = await request(app).patch(`/api/alerts/${alertIds[0]}/cancel`).set("Authorization", `Bearer ${token}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.msgType).toBe("Cancel");

    const afterCancel = await request(app).post("/api/alerts/check-location").send({ lat: 6.43, lng: 3.34 });
    expect(afterCancel.body.matches).toHaveLength(0);

    const deletionDenied = await request(app).delete(`/api/alerts/${alertIds[0]}`).set("Authorization", `Bearer ${token}`);
    expect(deletionDenied.status).toBe(404);
  }, 30000);
});

afterAll(async () => {
  if (alertIds.length) await pool.query("DELETE FROM alerts WHERE id = ANY($1::uuid[])", [alertIds]);
  if (userId) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  await closeDatabase();
});
