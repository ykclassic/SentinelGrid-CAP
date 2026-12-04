# SentinelGrid CAP Backend

## Requirements
- Node.js 20 or newer
- PostgreSQL 16 or newer
- PostGIS 3.4 or newer
- Native execution; Docker is not required

## Neon database
The dedicated Neon project is PostgreSQL 17 with PostGIS 3.5.7. Use the separate `sentinelgrid_app` role for application runtime and a separate owner/migration credential for schema changes. Enable TLS with `DB_SSL=true`. Never commit connection strings.

## Installation
1. Copy `.env.example` to `.env`.
2. Configure `DATABASE_URL` and `DB_SSL` for the target PostgreSQL database.
3. Generate a cryptographically random JWT secret of at least 32 bytes.
4. Set the `DEMO_*` email/password variables only if you intend to run `npm run db:seed`; they are not required by the API server.
5. Set `CORS_ORIGINS` to a comma-separated exact origin allowlist.
6. Run `npm install`.
7. Run `npm run typecheck`, `npm test`, and `npm run build`.
8. Run `npm run db:migrate` and, if required, `npm run db:seed` using the migration/seed owner credential.

## Commands
- `npm run dev` — development server with reload
- `npm run build` — compile TypeScript to `dist/`
- `npm start` — start compiled API
- `npm test` — run mocked unit/security tests (no database writes)
- `npm run test:integration` — run authentication integration tests against an isolated disposable PostgreSQL/PostGIS database
- `npm run db:migrate` — apply database schema
- `npm run db:seed` — seed demo identities and synthetic Exercise alerts

## Phase 2 authentication
- `POST /api/auth/register` creates PUBLIC accounts only.
- `POST /api/auth/login` verifies bcrypt hashes and issues a 15-minute HS256 JWT.
- `GET /api/auth/me` returns the authenticated user's profile.
- Protected middleware checks token signature, expiry, issuer, audience, account active state and the current database role on every request.
- Role escalation through public registration is not supported. OPERATOR and ADMIN provisioning is controlled and performed outside the public registration API.
- Login and registration are rate limited. Helmet, explicit CORS origins and a 100 KB JSON body limit are enabled.
- Audit events record authentication outcomes without credentials or token material.

## Security configuration
Required runtime settings include:
- `JWT_SECRET`: at least 32 cryptographically random bytes; never use the CI-only test secret in a deployed environment.
- `JWT_ISSUER` and `JWT_AUDIENCE`: token validation boundaries.
- `CORS_ORIGINS`: exact comma-separated browser origins.
- `API_PORT`: HTTP listen port.
- `TRUST_PROXY_HOPS`: defaults to `0`; configure only after verifying the number of trusted reverse-proxy hops in the deployment. Do not blindly trust forwarded client-IP headers.

Access tokens expire after 15 minutes. Refresh tokens, password reset, email verification, MFA and admin user-management endpoints are outside Phase 2.

## Focused security review
See [`docs/phase-2-security-review.md`](../docs/phase-2-security-review.md) for the Phase 2 review outcome, CI evidence and residual deployment requirements. In particular, verify `TRUST_PROXY_HOPS` for the actual hosting topology. The current in-memory rate-limit store is intended for a single API process; use a shared store before horizontal scaling.

## Seed data warning
The seed script creates demo accounts and two synthetic CAP Exercise alerts. They are not official warnings and must not be used in production.


## Phase 4 USGS hazard-feed ingestion
- The initial live provider is the public USGS M4.5+ past-day GeoJSON feed. No API key is required.
- `POST /api/alerts/sync-feeds` is restricted to OPERATOR/ADMIN and fetches the configured feed on demand.
- Set `FEED_INGESTION_ENABLED=true` to enable the UTC cron schedule (default `*/5 * * * *`). Scheduling is deliberately opt-in until the deployment owner verifies the desired cadence and hosting process model.
- `USGS_FEED_URL`, `USGS_BUFFER_RADIUS_METERS`, and `FEED_REQUEST_TIMEOUT_MS` configure the feed endpoint, approximate display buffer (1–50 km), and bounded request timeout.
- USGS event IDs map to deterministic CAP identifiers and the unique `(source_type, source_event_id)` index makes repeated syncs idempotent. Source URL and original event GeoJSON are retained in `source_url` and `raw_payload`.
- Epicentre buffers are generated in PostGIS using geography-aware `ST_Buffer`. They are approximate display geometry only—not official impact boundaries or public authority determinations.
- Each run is persisted in `feed_sync_runs` and audited. Invalid feed records are skipped; provider/transport failures mark the run failed. A transaction-scoped PostgreSQL advisory lock serializes ingestion writes across manual and scheduled syncs and is compatible with Neon transaction pooling.
- Seeded Exercise alerts are not modified by ingestion. Ingested USGS records are Actual, source-attributed records; they do not imply institutional approval or confer warning authority.
- Run `npm run test:integration` against a disposable PostgreSQL/PostGIS database to test RBAC, fixture ingestion, geometry creation, provenance and repeat-run deduplication without depending on the live USGS service.
