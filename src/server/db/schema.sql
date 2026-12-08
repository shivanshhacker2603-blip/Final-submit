-- Lifeline Bridge schema (SQLite).
-- Applied idempotently on boot and recorded in schema_migrations.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('operator', 'coordinator')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('new', 'acknowledged', 'dispatched', 'resolved', 'duplicate')),
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  location_text TEXT NOT NULL,
  region TEXT,
  latitude REAL,
  longitude REAL,
  people_affected INTEGER,
  life_threat INTEGER NOT NULL DEFAULT 0,
  vulnerable_groups TEXT NOT NULL DEFAULT '[]',
  needs TEXT NOT NULL DEFAULT '[]',
  hazards TEXT NOT NULL DEFAULT '[]',
  missing_info TEXT NOT NULL DEFAULT '[]',
  priority_score INTEGER NOT NULL,
  priority_band TEXT NOT NULL,
  priority_factors TEXT NOT NULL DEFAULT '[]',
  verification_status TEXT NOT NULL,
  confidence REAL NOT NULL,
  checks TEXT NOT NULL DEFAULT '[]',
  engine TEXT NOT NULL,
  engine_note TEXT,
  source_type TEXT NOT NULL,
  language TEXT NOT NULL,
  raw_text TEXT NOT NULL,
  redacted_text TEXT NOT NULL,
  voice_used INTEGER NOT NULL DEFAULT 0,
  photo_thumb TEXT,
  photo_thumb_mime TEXT,
  photo_retained_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_incidents_created ON incidents (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_band ON incidents (priority_band, priority_score DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_dedupe ON incidents (category, region, created_at DESC);

CREATE TABLE IF NOT EXISTS signals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('weather', 'traffic', 'news', 'field')),
  headline TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL,
  category TEXT,
  severity TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_url TEXT,
  origin TEXT NOT NULL DEFAULT 'operator' CHECK (origin IN ('connector', 'operator')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signals_observed ON signals (observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_category ON signals (category, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_source_url ON signals (source_url);

CREATE TABLE IF NOT EXISTS incident_signals (
  incident_id TEXT NOT NULL REFERENCES incidents (id) ON DELETE CASCADE,
  signal_id TEXT NOT NULL REFERENCES signals (id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK (relation IN ('corroborates', 'conflicts', 'context')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (incident_id, signal_id)
);

CREATE TABLE IF NOT EXISTS actions (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incidents (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  owner_role TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  priority_band TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'blocked', 'completed')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  decision_note TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_actions_incident ON actions (incident_id, created_at);
CREATE INDEX IF NOT EXISTS idx_actions_pending ON actions (status, created_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  event TEXT NOT NULL,
  actor TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT,
  hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log (entity, entity_id, created_at DESC);
-- Chain CAS: a valid linear chain has exactly one row per prev_hash (the genesis
-- row is the only one with an empty prev_hash). Two concurrent writers that read
-- the same head therefore collide here instead of forking the chain.
CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_prev_hash ON audit_log (prev_hash);

CREATE TABLE IF NOT EXISTS dispatch_receipts (
  delivery_id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  action_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('received', 'failed')),
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dispatch_receipts_action ON dispatch_receipts (action_id);
