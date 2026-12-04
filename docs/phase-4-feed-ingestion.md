# Phase 4 — Automated live hazard-feed ingestion

## Scope
Phase 4 implements the first live provider specified by the project blueprint: the public USGS M4.5+ past-day GeoJSON feed. NOAA/NWS CAP ingestion remains a compatible follow-on provider; this milestone does not claim NOAA coverage.

## Data contract and normalization
- Provider endpoint: `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson` (overridable with `USGS_FEED_URL`, HTTPS only).
- Only valid GeoJSON Point features with magnitude >= 4.5, finite WGS 84 coordinates, positive event timestamps, a stable provider event ID, and an HTTPS event URL are ingested.
- Deterministic source identity: `source_type=USGS`, `source_event_id=<USGS feature id>`, `sender=earthquake.usgs.gov`, `cap_identifier=urn:usgs:earthquake:<feature id>`.
- CAP mapping: category Geo, status Actual, message type Alert, scope Public, certainty Observed. Magnitude-to-severity thresholds are <5.0 Minor, 5.0–5.9 Moderate, 6.0–6.9 Severe, and >=7.0 Extreme; urgency is Immediate at >=6.5 and Expected below that. These are application display heuristics, not an official USGS or CAP risk classification.
- Original provider feature JSON and event URL are retained for provenance.

## Spatial representation
USGS provides a point epicentre. The service creates a geography-aware PostGIS buffer using `ST_Buffer(epicentre::geography, radiusMeters)`, then stores the result as SRID 4326 MultiPolygon. The default 10 km buffer is configurable from 1 km to 50 km. It is an approximate display zone only; it is not a scientific impact estimate, an official warning area, or an authority-approved boundary.

## Scheduling and execution
- Manual: `POST /api/alerts/sync-feeds`, authenticated and restricted to OPERATOR/ADMIN.
- Scheduled: node-cron in the API process, UTC, default every five minutes.
- Scheduler is disabled unless `FEED_INGESTION_ENABLED=true`.
- A transaction-scoped PostgreSQL advisory lock serializes database persistence across API replicas and is compatible with Neon transaction pooling. Concurrent callers may fetch in parallel, but only one can commit ingestion writes at a time.
- Requests have a bounded timeout. Transport, HTTP, and malformed-feed failures are surfaced and recorded; invalid individual features are skipped.
- Each execution is stored in `feed_sync_runs` and recorded in `audit_logs`.
- Event upserts use the existing partial unique index on `(source_type, source_event_id)`. Unchanged payloads are not rewritten.

## Operational cautions
1. Enable the scheduler only on one continuously running API process unless a shared cron leader policy is configured. The advisory lock prevents overlapping executions but does not prevent multiple replicas from waking up at the same cron time and contending.
2. Free-tier hosts may sleep or restart; cron inside a sleeping process is not a durable scheduler. Use an external scheduler/cron trigger for production reliability.
3. Magnitude-to-severity mapping and buffer radius are deterministic display heuristics, not USGS impact forecasts.
4. Live USGS records are public-source observations, not official local warning-authority decisions. No automatic public notification or authority approval is implemented.
5. NOAA/NWS CAP ingestion is not included in this first provider implementation.

## Verification
Run typecheck, build, unit tests, migrations, seed checks, and disposable PostGIS integration tests. Integration tests stub the HTTP response but persist through real PostGIS SQL, proving normalization, geometry generation, provenance, RBAC, run history and deduplication without making CI depend on network availability.
