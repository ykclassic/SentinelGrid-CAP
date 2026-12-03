CREATE EXTENSION IF NOT EXISTS postgis;

DO $$
BEGIN
  CREATE TYPE user_role AS ENUM ('PUBLIC', 'OPERATOR', 'ADMIN');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role user_role NOT NULL DEFAULT 'PUBLIC',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_email_normalized CHECK (email = lower(trim(email))),
  CONSTRAINT users_password_hash_nonempty CHECK (length(password_hash) > 0)
);

CREATE TABLE IF NOT EXISTS alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cap_identifier TEXT NOT NULL,
  sender TEXT NOT NULL,
  sender_name TEXT,
  sent TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Actual', 'Exercise', 'System', 'Test', 'Draft')),
  msg_type TEXT NOT NULL CHECK (msg_type IN ('Alert', 'Update', 'Cancel', 'Ack', 'Error')),
  source_type TEXT NOT NULL CHECK (source_type IN ('OPERATOR', 'USGS', 'NOAA_CAP')),
  scope TEXT NOT NULL DEFAULT 'Public' CHECK (scope IN ('Public', 'Restricted', 'Private')),
  restriction TEXT,
  addresses TEXT,
  code TEXT[] NOT NULL DEFAULT '{}',
  note TEXT,
  cap_references TEXT,
  incidents TEXT,
  category TEXT NOT NULL CHECK (category IN ('Geo', 'Met', 'Safety', 'Security', 'Rescue', 'Fire', 'Health', 'Env', 'Transport', 'Infra', 'CBRNE', 'Other')),
  event TEXT NOT NULL,
  response_type TEXT[] NOT NULL DEFAULT '{}',
  urgency TEXT NOT NULL CHECK (urgency IN ('Immediate', 'Expected', 'Future', 'Past', 'Unknown')),
  severity TEXT NOT NULL CHECK (severity IN ('Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown')),
  certainty TEXT NOT NULL CHECK (certainty IN ('Observed', 'Likely', 'Possible', 'Unlikely', 'Unknown')),
  headline TEXT,
  description TEXT,
  instruction TEXT,
  web TEXT,
  contact TEXT,
  effective TIMESTAMPTZ,
  onset TIMESTAMPTZ,
  expires TIMESTAMPTZ,
  area_desc TEXT NOT NULL,
  geom geometry(Geometry, 4326) NOT NULL,
  source_url TEXT,
  source_event_id TEXT,
  raw_payload JSONB,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT alerts_cap_identity_unique UNIQUE (sender, cap_identifier),
  CONSTRAINT alerts_geometry_valid CHECK (ST_IsValid(geom)),
  CONSTRAINT alerts_geometry_nonempty CHECK (NOT ST_IsEmpty(geom)),
  CONSTRAINT alerts_expiry_after_sent CHECK (expires IS NULL OR expires >= sent)
);

CREATE UNIQUE INDEX IF NOT EXISTS alerts_source_event_unique
  ON alerts (source_type, source_event_id)
  WHERE source_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS alerts_geom_gist_idx ON alerts USING GIST (geom);
CREATE INDEX IF NOT EXISTS alerts_status_expiry_idx ON alerts (status, expires);
CREATE INDEX IF NOT EXISTS alerts_severity_idx ON alerts (severity);
CREATE INDEX IF NOT EXISTS alerts_category_idx ON alerts (category);
CREATE INDEX IF NOT EXISTS alerts_sent_idx ON alerts (sent DESC);
CREATE INDEX IF NOT EXISTS alerts_source_type_idx ON alerts (source_type);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address INET,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS audit_logs_actor_created_idx
  ON audit_logs (actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_entity_idx
  ON audit_logs (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx
  ON audit_logs (created_at DESC);


CREATE TABLE IF NOT EXISTS feed_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type TEXT NOT NULL CHECK (source_type IN ('USGS', 'NOAA_CAP')),
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  triggered_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  fetched_count INTEGER NOT NULL DEFAULT 0 CHECK (fetched_count >= 0),
  inserted_count INTEGER NOT NULL DEFAULT 0 CHECK (inserted_count >= 0),
  updated_count INTEGER NOT NULL DEFAULT 0 CHECK (updated_count >= 0),
  unchanged_count INTEGER NOT NULL DEFAULT 0 CHECK (unchanged_count >= 0),
  skipped_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  error_summary TEXT,
  CONSTRAINT feed_sync_run_finished_consistent CHECK (
    (status = 'RUNNING' AND finished_at IS NULL) OR
    (status IN ('SUCCEEDED', 'FAILED') AND finished_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS feed_sync_runs_source_started_idx
  ON feed_sync_runs (source_type, started_at DESC);


DO $grant_feed_sync$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sentinelgrid_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON TABLE feed_sync_runs TO sentinelgrid_app';
  END IF;
END
$grant_feed_sync$;
