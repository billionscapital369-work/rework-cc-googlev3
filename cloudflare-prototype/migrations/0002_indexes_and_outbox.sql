-- ============================================================================
-- ClinicQueue Phase 2 — Migration 0002: Composite Tenant Indexes & Outbox Ledger
-- Prevents full-table D1 scans (Free-plan 5M row-read budget) and enforces
-- idempotent outbox deduplication for DO-to-D1 replay safety.
-- ============================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS delivered_outbox_events (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  op_id TEXT NOT NULL,
  op_type TEXT NOT NULL,
  do_seq INTEGER NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, op_id)
);

-- Tenant-scoped lookup indexes
CREATE INDEX IF NOT EXISTS idx_clinics_active
  ON clinics (active, id);

CREATE INDEX IF NOT EXISTS idx_memberships_uid
  ON clinic_memberships (uid, clinic_id, active);

CREATE INDEX IF NOT EXISTS idx_doctors_clinic_active
  ON doctors (clinic_id, active, is_removed, doctor_id);

CREATE INDEX IF NOT EXISTS idx_doctors_uid
  ON doctors (clinic_id, uid);

CREATE INDEX IF NOT EXISTS idx_receptionists_uid
  ON receptionists (clinic_id, uid, active);

CREATE INDEX IF NOT EXISTS idx_doc_avail_lookup
  ON doctor_availability_plans (clinic_id, doctor_id, date_key);

-- Queue & patient lookups (strict composite clinic_id + operating_date)
CREATE INDEX IF NOT EXISTS idx_appt_clinic_date_doc
  ON appointments (clinic_id, operating_date, doctor_id, queue_status, queue_number);

CREATE INDEX IF NOT EXISTS idx_appt_booked_by
  ON appointments (clinic_id, booked_by_uid, operating_date, created_at);

CREATE INDEX IF NOT EXISTS idx_appt_booking_ref
  ON appointments (clinic_id, booking_ref);

CREATE INDEX IF NOT EXISTS idx_appt_idempotency
  ON appointments (clinic_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_reassignments_appt
  ON appointment_reassignments (clinic_id, appointment_id, changed_at);

CREATE INDEX IF NOT EXISTS idx_patient_dir_mobile
  ON patient_directory (clinic_id, mobile_number);

CREATE INDEX IF NOT EXISTS idx_audit_logs_clinic_created
  ON audit_logs (clinic_id, created_at);

CREATE INDEX IF NOT EXISTS idx_voice_alert_logs_appt
  ON voice_alert_logs (clinic_id, appointment_id, created_at);

INSERT OR IGNORE INTO schema_migrations (version, description, applied_at) VALUES
  ('0001', 'Core multi-tenant ClinicQueue D1 tables and constraints', '2026-12-17T00:00:00.000Z'),
  ('0002', 'Composite indexes and D1 outbox delivery deduplication table', '2026-12-17T00:00:00.000Z');
