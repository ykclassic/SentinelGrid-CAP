# Backend — Phase 1

## Requirements

- Node.js 20 or newer
- PostgreSQL 16 or newer
- PostGIS 3.4 or newer, enabled in the target database
- No Docker dependency

## Setup

1. Create a PostgreSQL database and a database role with permission to create the PostGIS extension (or ask the database administrator to enable it).
2. Copy .env.example to .env and set DATABASE_URL plus three unique demo passwords of at least 16 characters.
3. Install dependencies with npm install.
4. Run npm run typecheck.
5. Run npm run db:migrate.
6. Run npm run db:seed.

The seed script creates three demo identities and two synthetic alerts with CAP status Exercise. These records are strictly for development verification and must not be represented as live or official warnings.

## Database verification

Run the following using psql against the configured database:

    SELECT PostGIS_Full_Version();
    SELECT role, count(*) FROM users GROUP BY role ORDER BY role;
    SELECT status, source_type, count(*) FROM alerts GROUP BY status, source_type;
    SELECT indexname FROM pg_indexes WHERE tablename = 'alerts' AND indexdef ILIKE '%USING gist%';

Expected seed state: one ADMIN, one OPERATOR, one PUBLIC user; two Exercise alerts; and a GIST index on alerts.geom.

## Security notes

- Never commit .env or production credentials.
- Demo passwords are supplied only through environment variables and are stored as bcrypt hashes.
- Seed alerts are explicitly marked Exercise and contain synthetic provenance.
- Do not use the demo accounts in production.
