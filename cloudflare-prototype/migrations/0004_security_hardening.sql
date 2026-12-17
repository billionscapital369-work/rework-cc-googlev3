-- ============================================================================
-- ClinicQueue Security Hardening — Migration 0004: Staff Invitations & Audit
-- Targets Cloudflare D1 (SQLite)
-- ============================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS staff_invitations (
  invite_id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  target_email TEXT NOT NULL,
  target_uid TEXT NOT NULL DEFAULT '',
  intended_role TEXT NOT NULL CHECK (intended_role IN ('DOCTOR', 'RECEPTIONIST')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by_uid TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted IN (0, 1)),
  accepted_by_uid TEXT NOT NULL DEFAULT '',
  accepted_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_staff_invitations_clinic
  ON staff_invitations (clinic_id, target_email, accepted);

CREATE INDEX IF NOT EXISTS idx_staff_invitations_expires
  ON staff_invitations (expires_at, accepted);

INSERT OR IGNORE INTO schema_migrations (version, description, applied_at) VALUES
  ('0004', 'Clinic-bound, single-use, expiring staff invitations for privileged membership assignment', '2026-12-17T00:00:00.000Z');
