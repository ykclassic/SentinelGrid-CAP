import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { pool } from "../config/db";
import { authenticate, requireRole } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { CapSerializationError, serializeCap12, toAlertFeatureCollection, type CapAlertRecord } from "../services/capService";
import { FeedProviderError, FeedSyncInProgressError, syncUsgsEarthquakeFeed } from "../services/feedIngestor";

const router = Router();
router.post("/sync-feeds", authenticate, requireRole(["OPERATOR", "ADMIN"]), async (req, res, next) => {
  try {
    const result = await syncUsgsEarthquakeFeed({ triggeredByUserId: req.auth!.id });
    res.status(200).json(result);
  } catch (error) {
    if (error instanceof FeedSyncInProgressError) {
      res.status(409).json({ error: error.message });
      return;
    }
    if (error instanceof FeedProviderError) {
      res.status(502).json({ error: error.message });
      return;
    }
    next(error);
  }
});

const capCategories = ["Geo", "Met", "Safety", "Security", "Rescue", "Fire", "Health", "Env", "Transport", "Infra", "CBRNE", "Other"] as const;
const urgencies = ["Immediate", "Expected", "Future", "Past", "Unknown"] as const;
const severities = ["Extreme", "Severe", "Moderate", "Minor", "Unknown"] as const;
const certainties = ["Observed", "Likely", "Possible", "Unlikely", "Unknown"] as const;
const statuses = ["Actual", "Exercise", "System", "Test", "Draft"] as const;

type Position = [number, number, ...number[]];
type Ring = Position[];

function isPosition(value: unknown): value is Position {
  return Array.isArray(value) && value.length >= 2 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    value[0] >= -180 && value[0] <= 180 && value[1] >= -90 && value[1] <= 90;
}
function isClosedRing(value: unknown): value is Ring {
  if (!Array.isArray(value) || value.length < 4 || !value.every(isPosition)) return false;
  const first = value[0]; const last = value[value.length - 1];
  return Boolean(first && last && first.length === last.length && first.every((coordinate, index) => coordinate === last[index]));
}
function validPolygonCoordinates(value: unknown): boolean {
  return Array.isArray(value) && value.length === 1 && isClosedRing(value[0]);
}
function validMultiPolygonCoordinates(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(validPolygonCoordinates);
}
function hasInteriorRings(geometry: { type: "Polygon" | "MultiPolygon"; coordinates?: unknown }): boolean {
  if (!Array.isArray(geometry.coordinates)) return false;
  return geometry.type === "Polygon"
    ? geometry.coordinates.length > 1
    : geometry.coordinates.some((polygon) => Array.isArray(polygon) && polygon.length > 1);
}

const polygonGeometrySchema = z.object({
  type: z.enum(["Polygon", "MultiPolygon"]),
  coordinates: z.unknown(),
}).strict().superRefine((geometry, ctx) => {
  const valid = geometry.type === "Polygon"
    ? validPolygonCoordinates(geometry.coordinates)
    : validMultiPolygonCoordinates(geometry.coordinates);
  if (hasInteriorRings(geometry)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["coordinates"], message: "CAP v1.2 does not support polygon interior rings; alerts with holes cannot be published." });
  } else if (!valid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["coordinates"], message: "Every polygon must contain one closed ring with at least four valid WGS 84 positions; PostGIS validates ring topology." });
  }
});

const createAlertSchema = z.object({
  capIdentifier: z.string().trim().min(1).max(255).optional(),
  senderName: z.string().trim().min(1).max(255).optional(),
  status: z.enum(statuses).default("Actual"),
  category: z.enum(capCategories),
  event: z.string().trim().min(1).max(255),
  urgency: z.enum(urgencies),
  severity: z.enum(severities),
  certainty: z.enum(certainties),
  headline: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().min(1).max(4000).optional(),
  instruction: z.string().trim().min(1).max(4000).optional(),
  areaDesc: z.string().trim().min(1).max(500),
  geometry: polygonGeometrySchema,
  effective: z.string().datetime({ offset: true }).optional(),
  onset: z.string().datetime({ offset: true }).optional(),
  expires: z.string().datetime({ offset: true }).optional(),
  expiresInHours: z.number().positive().max(720).optional(),
  responseType: z.array(z.enum(["Shelter", "Evacuate", "Prepare", "Execute", "Avoid", "Monitor", "Assess", "AllClear", "None"])).max(8).default(["Monitor"]),
  web: z.string().url().max(2048).optional(),
  contact: z.string().trim().max(255).optional(),
}).strict().superRefine((value, ctx) => {
  if (!value.expires && !value.expiresInHours) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["expires"], message: "Provide expires or expiresInHours." });
  }
  if (value.expires && new Date(value.expires).getTime() < Date.now()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["expires"], message: "Expiry must be in the future." });
  }
  if (value.effective && value.expires && new Date(value.expires) < new Date(value.effective)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["expires"], message: "Expiry cannot precede effective time." });
  }
});

const locationSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
}).strict();

const alertColumns = `
  id, cap_identifier, sender, sender_name, sent, status, msg_type, source_type, source_url, source_event_id, scope, restriction,
  addresses, code, note, cap_references, incidents, category, event, response_type,
  urgency, severity, certainty, headline, description, instruction, web, contact,
  effective, onset, expires, area_desc
`;
const activePredicate = `status = 'Actual' AND msg_type IN ('Alert', 'Update') AND expires > NOW()
  AND NOT EXISTS (
    SELECT 1 FROM alerts AS cancellation
    WHERE cancellation.msg_type = 'Cancel'
      AND cancellation.cap_references = alerts.sender || ',' || alerts.cap_identifier || ',' ||
        to_char(alerts.sent AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') || '+00:00'
  )`;

function parseBbox(raw: string): [number, number, number, number] | null {
  const values = raw.split(",").map(Number);
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) return null;
  const [minLng, minLat, maxLng, maxLat] = values as [number, number, number, number];
  if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90 || minLng >= maxLng || minLat >= maxLat) return null;
  return [minLng, minLat, maxLng, maxLat];
}

router.get("/", async (req, res, next) => {
  const querySchema = z.object({
    severity: z.enum(severities).optional(),
    category: z.enum(capCategories).optional(),
    status: z.enum(statuses).optional(),
    activeOnly: z.enum(["true", "false"]).default("false"),
    bbox: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    offset: z.coerce.number().int().min(0).max(10000).default(0),
  }).strict();
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid alert query parameters." }); return; }
  const filters = parsed.data;
  const bbox = filters.bbox ? parseBbox(filters.bbox) : null;
  if (filters.bbox && !bbox) { res.status(400).json({ error: "bbox must be minLng,minLat,maxLng,maxLat within WGS 84 bounds." }); return; }

  const values: unknown[] = [];
  const where: string[] = [];
  const add = (sql: string, value: unknown) => { values.push(value); where.push(sql.replace("?", `$${values.length}`)); };
  if (filters.severity) add("severity = ?", filters.severity);
  if (filters.category) add("category = ?", filters.category);
  if (filters.status) add("status = ?", filters.status);
  if (filters.activeOnly === "true") where.push(activePredicate);
  if (bbox) {
    values.push(...bbox);
    const n = values.length - 3;
    where.push(`geom && ST_MakeEnvelope($${n}, $${n + 1}, $${n + 2}, $${n + 3}, 4326) AND ST_Intersects(geom, ST_MakeEnvelope($${n}, $${n + 1}, $${n + 2}, $${n + 3}, 4326))`);
  }
  values.push(filters.limit, filters.offset);
  const sql = `SELECT ${alertColumns}, ST_AsGeoJSON(geom)::json AS geometry FROM alerts
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY sent DESC, id ASC LIMIT $${values.length - 1} OFFSET $${values.length}`;
  try {
    const result = await pool.query(sql, values);
    res.status(200).json(toAlertFeatureCollection(result.rows));
  } catch (error) { next(error); }
});

router.get("/:id/cap.xml", async (req, res, next) => {
  if (!z.string().uuid().safeParse(req.params.id).success) { res.status(400).json({ error: "Invalid alert ID." }); return; }
  try {
    const result = await pool.query<CapAlertRecord & { geometry: unknown }>(
      `SELECT ${alertColumns}, ST_AsGeoJSON(geom)::json AS geometry FROM alerts WHERE id = $1 LIMIT 1`,
      [req.params.id],
    );
    const record = result.rows[0];
    if (!record) { res.status(404).json({ error: "Alert not found." }); return; }
    record.geometry = record.geometry as CapAlertRecord["geometry"];
    const xml = serializeCap12(record);
    res.status(200).type("application/cap+xml").send(xml);
  } catch (error) {
    if (error instanceof CapSerializationError) {
      res.status(422).json({ error: error.message });
      return;
    }
    next(error);
  }
});

router.post("/check-location", validateBody(locationSchema), async (req, res, next) => {
  const { lat, lng } = req.body as z.infer<typeof locationSchema>;
  try {
    const result = await pool.query(
      `SELECT ${alertColumns}, ST_AsGeoJSON(geom)::json AS geometry,
        ST_Intersects(geom, ST_SetSRID(ST_Point($1, $2), 4326)) AS contains,\n        ST_Distance(geom::geography, ST_SetSRID(ST_Point($1, $2), 4326)::geography) AS distance_m
       FROM alerts WHERE ${activePredicate}
       AND ST_Intersects(geom, ST_SetSRID(ST_Point($1, $2), 4326))
       ORDER BY CASE severity WHEN 'Extreme' THEN 1 WHEN 'Severe' THEN 2 WHEN 'Moderate' THEN 3 WHEN 'Minor' THEN 4 ELSE 5 END, sent DESC`,
      [lng, lat],
    );
    res.status(200).json({ location: { lat, lng }, matches: toAlertFeatureCollection(result.rows).features });
  } catch (error) { next(error); }
});

router.post("/", authenticate, requireRole(["OPERATOR", "ADMIN"]), validateBody(createAlertSchema), async (req, res, next) => {
  const input = req.body as z.infer<typeof createAlertSchema>;
  const sender = req.auth!.email;
  const senderName = input.senderName ?? req.auth!.email;
  const capIdentifier = input.capIdentifier ?? `urn:sentinelgrid:${randomUUID()}`;
  const expires = input.expires ?? (input.expiresInHours ? new Date(Date.now() + input.expiresInHours * 3600000).toISOString() : null);
  const sent = new Date();
  const client = await pool.connect().catch(next);
  if (!client) return;
  try {
    await client.query("BEGIN");
    const validity = await client.query<{ valid: boolean; nonempty: boolean }>(
      `SELECT ST_IsValid(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) AS valid,
        NOT ST_IsEmpty(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) AS nonempty`,
      [JSON.stringify(input.geometry)],
    );
    if (!validity.rows[0]?.valid || !validity.rows[0]?.nonempty) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "Alert geometry is invalid or empty." });
      return;
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO alerts (
        cap_identifier, sender, sender_name, sent, status, msg_type, source_type, scope,
        category, event, response_type, urgency, severity, certainty, headline, description,
        instruction, web, contact, effective, onset, expires, area_desc, geom, created_by
      ) VALUES (
        $1, $2, $3, $4, $5, 'Alert', 'OPERATOR', 'Public',
        $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
        ST_SetSRID(ST_GeomFromGeoJSON($21), 4326), $22
      ) RETURNING id`,
      [capIdentifier, sender, senderName, sent, input.status, input.category, input.event,
        input.responseType, input.urgency, input.severity, input.certainty, input.headline ?? null,
        input.description ?? null, input.instruction ?? null, input.web ?? null, input.contact ?? null,
        input.effective ?? null, input.onset ?? null, expires, input.areaDesc, JSON.stringify(input.geometry), req.auth!.id],
    );
    const id = inserted.rows[0]?.id;
    if (!id) throw new Error("Alert insert did not return an ID.");
    await client.query(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, ip_address, user_agent) VALUES ($1, 'ALERT_CREATED', 'alert', $2, $3::jsonb, $4, $5)",
      [req.auth!.id, id, JSON.stringify({ capIdentifier, status: input.status, sourceType: "OPERATOR" }), req.ip, req.get("user-agent")?.slice(0, 512) ?? null],
    );
    await client.query("COMMIT");
    res.status(201).json({ id, capIdentifier, status: input.status, msgType: "Alert" });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "An alert with this CAP identity already exists." }); return;
    }
    next(error);
  } finally { client.release(); }
});

router.patch("/:id/cancel", authenticate, requireRole(["OPERATOR", "ADMIN"]), async (req, res, next) => {
  if (!z.string().uuid().safeParse(req.params.id).success) { res.status(400).json({ error: "Invalid alert ID." }); return; }
  const client = await pool.connect().catch(next);
  if (!client) return;
  const cancellationIdentifier = `urn:sentinelgrid:${randomUUID()}`;
  const cancellationSent = new Date();
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{
      id: string;
      cap_identifier: string;
      cap_references: string;
      original_id: string;
      original_cap_identifier: string;
    }>(
      `WITH original AS (
         SELECT * FROM alerts
         WHERE id = $1 AND msg_type IN ('Alert', 'Update')
         FOR UPDATE
       ),
       cancelled AS (
         INSERT INTO alerts (
           cap_identifier, sender, sender_name, sent, status, msg_type, source_type, scope,
           restriction, addresses, code, note, cap_references, incidents, category, event,
           response_type, urgency, severity, certainty, headline, description, instruction,
           web, contact, effective, onset, expires, area_desc, geom, created_by
         )
         SELECT
           $2, original.sender, original.sender_name, $3, original.status, 'Cancel',
           original.source_type, original.scope, original.restriction, original.addresses,
           original.code, original.note,
           original.sender || ',' || original.cap_identifier || ',' ||
             to_char(original.sent AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') || '+00:00',
           original.incidents, original.category, original.event, original.response_type,
           original.urgency, original.severity, original.certainty, original.headline,
           original.description, original.instruction, original.web, original.contact,
           original.effective, original.onset, original.expires, original.area_desc,
           original.geom, $4
         FROM original
         RETURNING id, cap_identifier, cap_references
       )
       SELECT cancelled.id, cancelled.cap_identifier, cancelled.cap_references,
              original.id AS original_id,
              original.cap_identifier AS original_cap_identifier
       FROM cancelled CROSS JOIN original`,
      [req.params.id, cancellationIdentifier, cancellationSent, req.auth!.id],
    );
    const row = inserted.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Active alert not found." });
      return;
    }
    await client.query(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, ip_address, user_agent) VALUES ($1, 'ALERT_CANCELLED', 'alert', $2, $3::jsonb, $4, $5)",
      [req.auth!.id, row.id, JSON.stringify({
        originalAlertId: row.original_id,
        originalCapIdentifier: row.original_cap_identifier,
        cancellationCapIdentifier: row.cap_identifier,
        references: row.cap_references,
      }), req.ip, req.get("user-agent")?.slice(0, 512) ?? null],
    );
    await client.query("COMMIT");
    // Keep id pointing at the original alert for response compatibility; the new CAP Cancel
    // message has its own cancellationId and can be exported through the existing CAP XML route.
    res.status(200).json({
      id: row.original_id,
      cancellationId: row.id,
      capIdentifier: row.cap_identifier,
      msgType: "Cancel",
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    next(error);
  } finally { client.release(); }
});

router.delete("/:id", authenticate, requireRole(["OPERATOR", "ADMIN"]), async (req, res, next) => {
  if (!z.string().uuid().safeParse(req.params.id).success) { res.status(400).json({ error: "Invalid alert ID." }); return; }
  const client = await pool.connect().catch(next);
  if (!client) return;
  try {
    await client.query("BEGIN");
    const deleted = await client.query<{ id: string }>(
      "DELETE FROM alerts WHERE id = $1 AND (status IN ('Exercise', 'Test') OR (expires IS NOT NULL AND expires <= NOW())) RETURNING id",
      [req.params.id],
    );
    const row = deleted.rows[0];
    if (!row) { await client.query("ROLLBACK"); res.status(404).json({ error: "Only expired, Exercise, or Test alerts may be deleted." }); return; }
    await client.query(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, ip_address, user_agent) VALUES ($1, 'ALERT_DELETED', 'alert', $2, '{}'::jsonb, $3, $4)",
      [req.auth!.id, row.id, req.ip, req.get("user-agent")?.slice(0, 512) ?? null],
    );
    await client.query("COMMIT");
    res.status(204).send();
  } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); }
  finally { client.release(); }
});

export default router;
