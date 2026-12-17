-- ============================================================================
-- ClinicQueue Phase 3 — Migration 0003: First-Party Auth & Account Claim Tables
-- Targets Cloudflare D1 (SQLite) and DO SQLite auth state.
-- ============================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS auth_users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL DEFAULT '',
  salt TEXT NOT NULL DEFAULT '',
  iterations INTEGER NOT NULL DEFAULT 100000,
  role TEXT NOT NULL DEFAULT 'PATIENT' CHECK (role IN ('PATIENT', 'DOCTOR', 'RECEPTIONIST', 'ADMIN')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING_CLAIM', 'ACTIVE', 'DISABLED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES auth_users(uid) ON DELETE RESTRICT,
  token_hash TEXT NOT NULL UNIQUE,
  family_id TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES auth_users(uid) ON DELETE RESTRICT,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_claim_tokens (
  claim_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES auth_users(uid) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_throttling (
  identifier TEXT PRIMARY KEY, -- email or ip
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  lockout_until TEXT NOT NULL DEFAULT '',
  last_failed_at TEXT NOT NULL DEFAULT ''
);

-- Indexes for auth lookups
CREATE INDEX IF NOT EXISTS idx_auth_users_email ON auth_users (email);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_uid ON refresh_tokens (uid, family_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON refresh_tokens (family_id);
CREATE INDEX IF NOT EXISTS idx_claim_tokens_email ON account_claim_tokens (email);

INSERT OR IGNORE INTO schema_migrations (version, description, applied_at) VALUES
  ('0003', 'First-party auth users, refresh tokens, reset tokens, account claims, and login throttling tables', '2026-12-17T00:00:00.000Z');
