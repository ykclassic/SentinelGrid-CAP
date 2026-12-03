import bcrypt from "bcryptjs";
import { pool, closeDatabase } from "../config/db";
import { env } from "../config/env";

type DemoUser = {
  email: string;
  password: string;
  role: "ADMIN" | "OPERATOR" | "PUBLIC";
};

function getDemoUsers(): DemoUser[] {
  const configured = [
    { email: env.DEMO_ADMIN_EMAIL, password: env.DEMO_ADMIN_PASSWORD, role: "ADMIN" as const },
    { email: env.DEMO_OPERATOR_EMAIL, password: env.DEMO_OPERATOR_PASSWORD, role: "OPERATOR" as const },
    { email: env.DEMO_PUBLIC_EMAIL, password: env.DEMO_PUBLIC_PASSWORD, role: "PUBLIC" as const },
  ];
  if (configured.some((user) => !user.email || !user.password)) {
    throw new Error("DEMO_* email and password variables are required only when running db:seed.");
  }
  return configured.map((user) => ({ email: user.email!, password: user.password!, role: user.role }));
}
const demoUsers = getDemoUsers();

const demoAlerts = [
  {
    identifier: "urn:sentinelgrid:demo:flood-exercise-001",
    event: "Demonstration flood scenario",
    category: "Met",
    urgency: "Expected",
    severity: "Moderate",
    certainty: "Possible",
    headline: "EXERCISE ONLY — Demonstration flood scenario",
    description: "Synthetic seed record for development verification. This is not an official warning.",
    area: "Development demonstration area A",
    sourceEventId: "seed-flood-exercise-001",
    geometry: {
      type: "Polygon",
      coordinates: [[[3.30, 6.40], [3.38, 6.40], [3.38, 6.46], [3.30, 6.46], [3.30, 6.40]]],
    },
  },
  {
    identifier: "urn:sentinelgrid:demo:storm-exercise-002",
    event: "Demonstration severe weather scenario",
    category: "Met",
    urgency: "Future",
    severity: "Minor",
    certainty: "Possible",
    headline: "EXERCISE ONLY — Demonstration severe weather scenario",
    description: "Synthetic seed record for development verification. This is not an official warning.",
    area: "Development demonstration area B",
    sourceEventId: "seed-storm-exercise-002",
    geometry: {
      type: "Polygon",
      coordinates: [[[3.40, 6.48], [3.48, 6.48], [3.48, 6.54], [3.40, 6.54], [3.40, 6.48]]],
    },
  },
] as const;

async function seed(): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const userIds = new Map<string, string>();
    for (const user of demoUsers) {
      const passwordHash = await bcrypt.hash(user.password, 12);
      const result = await client.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, role)
         VALUES (lower(trim($1)), $2, $3::user_role)
         ON CONFLICT (email) DO UPDATE
           SET password_hash = EXCLUDED.password_hash,
               role = EXCLUDED.role,
               is_active = TRUE,
               updated_at = NOW()
         RETURNING id`,
        [user.email, passwordHash, user.role],
      );
      const row = result.rows[0];
      if (!row) throw new Error(`Failed to seed demo user: ${user.email}`);
      userIds.set(user.role, row.id);
    }

    const adminId = userIds.get("ADMIN");
    if (!adminId) throw new Error("Seed ADMIN user ID was not returned.");

    for (const alert of demoAlerts) {
      await client.query(
        `INSERT INTO alerts (
          cap_identifier, sender, sender_name, sent, status, msg_type, source_type,
          category, event, urgency, severity, certainty, headline, description,
          area_desc, geom, source_event_id, raw_payload, created_by, expires
        ) VALUES (
          $1, $2, $3, NOW(), 'Exercise', 'Alert', 'OPERATOR',
          $4, $5, $6, $7, $8, $9, $10, $11,
          ST_SetSRID(ST_GeomFromGeoJSON($12), 4326), $13, $14::jsonb, $15, NOW() + INTERVAL '24 hours'
        )
        ON CONFLICT (sender, cap_identifier) DO UPDATE
          SET event = EXCLUDED.event,
              category = EXCLUDED.category,
              urgency = EXCLUDED.urgency,
              severity = EXCLUDED.severity,
              certainty = EXCLUDED.certainty,
              headline = EXCLUDED.headline,
              description = EXCLUDED.description,
              area_desc = EXCLUDED.area_desc,
              geom = EXCLUDED.geom,
              raw_payload = EXCLUDED.raw_payload,
              updated_at = NOW()`,
        [
          alert.identifier,
          "sentinelgrid.example.invalid",
          "SentinelGrid Development Seed",
          alert.category,
          alert.event,
          alert.urgency,
          alert.severity,
          alert.certainty,
          alert.headline,
          alert.description,
          alert.area,
          JSON.stringify(alert.geometry),
          alert.sourceEventId,
          JSON.stringify({ seed: true, classification: "synthetic-exercise-data" }),
          adminId,
        ],
      );
    }

    await client.query("COMMIT");
    console.info("Seed completed: 3 demo users and 2 EXERCISE-only alerts.");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

seed()
  .catch((error: unknown) => {
    console.error("Database seed failed:", error instanceof Error ? error.message : "Unknown error");
    process.exitCode = 1;
  })
  .finally(closeDatabase);
