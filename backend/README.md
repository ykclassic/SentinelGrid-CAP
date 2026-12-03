# Backend — Phase 1

## Requirements

- Node.js 20 or newer
- PostgreSQL 16 or newer
- PostGIS 3.4 or newer, enabled in the target database
- No Docker dependency

## Neon setup

The project has a dedicated Neon project named `SentinelGrid-CAP`, using PostgreSQL 17 and PostGIS 3.5.7 in the `sentinelgrid_cap` database.

- Project ID: `flat-grass-81231442`
- Region: `aws-eu-central-1`
- Database role for application runtime: `sentinelgrid_app` (read/write on the `public` schema)
- Use Neon's pooled connection string for the application runtime.
- Set `DB_SSL=true` for Neon. Do not commit the connection string.

The database owner role is reserved for schema administration. Do not use it as the runtime application role.

## Setup

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to the Neon pooled connection string (or a local PostgreSQL URL).
3. Set `DB_SSL=true` for Neon; use `false` only for a local non-TLS database.
4. Replace all three demo password placeholders with unique random values of at least 16 characters. The environment validator rejects the documented placeholder values.
5. Install dependencies with `npm install`.
6. Run `npm run typecheck`.
7. Run `npm run db:migrate`.
8. Run `npm run db:seed`.

The seed script creates three demo identities and two synthetic alerts with CAP status Exercise. These records are strictly for development verification and must not be represented as live or official warnings. Never use demo accounts in production.

## Database verification

Run the following using psql against the configured database:

    SELECT PostGIS_Full_Version();
    SELECT role, count(*) FROM users GROUP BY role ORDER BY role;
    SELECT status, source_type, count(*) FROM alerts GROUP BY status, source_type;
    SELECT indexname FROM pg_indexes WHERE tablename = 'alerts' AND indexdef ILIKE '%USING gist%';

Expected seed state: one ADMIN, one OPERATOR, one PUBLIC user; two Exercise alerts; and a GIST index on alerts.geom.

## Security notes

- Never commit `.env` or production credentials.
- Runtime connections use the least-privilege `sentinelgrid_app` role, not the Neon owner role.
- Demo passwords are supplied only through environment variables and are stored as bcrypt hashes.
- Seed alerts are explicitly marked Exercise and contain synthetic provenance.
- Keep schema migration credentials separate from runtime credentials.
