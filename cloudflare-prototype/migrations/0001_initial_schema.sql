-- ============================================================================
-- ClinicQueue Phase 2 — Migration 0001: Core Multi-Tenant Clinic Schema
-- Derived strictly from inspected source code:
--   - app/src/main/java/com/example/domain/ClinicModels.kt
--   - app/src/main/java/com/example/data/ClinicRepository.kt
--   - firestore.rules & firebase-blueprint.json
--   - clinic-api/src/index.js & clinic-api/src/booking-core.js
--   - patient-pwa/src/App.tsx & src/domain/models.ts
-- Target: Cloudflare D1 (SQLite)
-- ============================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS platform_admins (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  auth_origin TEXT NOT NULL DEFAULT 'FIREBASE_MIGRATED',
  account_status TEXT NOT NULL DEFAULT 'PENDING_PASSWORD_SETUP'
    CHECK (account_status IN ('PENDING_PASSWORD_SETUP', 'ACTIVE', 'DISABLED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clinics (
  id TEXT PRIMARY KEY,
  owner_uid TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  theme_id TEXT NOT NULL DEFAULT 'teal'
    CHECK (theme_id IN ('teal', 'chocolate-citrus', 'modern-vibrant', 'gold-navy')),
  clinic_name TEXT NOT NULL,
  town_or_city TEXT NOT NULL,
  doctor_name TEXT NOT NULL,
  doctor_specialization TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  contact_number TEXT NOT NULL DEFAULT '',
  whatsapp_number TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  working_days_json TEXT NOT NULL DEFAULT '[1,2,3,4,5,6]',
  working_hours TEXT NOT NULL DEFAULT '09:00 AM - 07:00 PM',
  clinic_info TEXT NOT NULL DEFAULT '',
  setup_completed INTEGER NOT NULL DEFAULT 1 CHECK (setup_completed IN (0, 1)),
  upi_id TEXT NOT NULL,
  upi_payee_name TEXT NOT NULL,
  min_advance_inr INTEGER NOT NULL DEFAULT 100 CHECK (min_advance_inr >= 0 AND min_advance_inr <= 50000),
  daily_capacity INTEGER NOT NULL DEFAULT 40 CHECK (daily_capacity >= 1 AND daily_capacity <= 500),
  sunday_closed INTEGER NOT NULL DEFAULT 1 CHECK (sunday_closed IN (0, 1)),
  doctor_location_status TEXT NOT NULL DEFAULT 'IN_CLINIC'
    CHECK (doctor_location_status IN ('IN_CLINIC', 'IN_TOWN', 'AVAILABLE_FOR_BOOKINGS', 'OUT_OF_TOWN', 'UNAVAILABLE', 'ON_LEAVE', 'TEMPORARILY_UNAVAILABLE', 'NOT_UPDATED')),
  consultation_status TEXT NOT NULL DEFAULT 'NOT_STARTED'
    CHECK (consultation_status IN ('NOT_STARTED', 'IN_PROGRESS', 'PAUSED', 'FINISHED')),
  active_operating_date TEXT NOT NULL DEFAULT '',
  current_queue_number INTEGER NOT NULL DEFAULT 0 CHECK (current_queue_number >= 0 AND current_queue_number <= 10000),
  current_appointment_id TEXT NOT NULL DEFAULT '',
  extended_hours_note TEXT NOT NULL DEFAULT '',
  drive_connected INTEGER NOT NULL DEFAULT 0 CHECK (drive_connected IN (0, 1)),
  drive_account_email TEXT NOT NULL DEFAULT '',
  drive_folder_name TEXT NOT NULL DEFAULT '',
  drive_last_backup_at TEXT NOT NULL DEFAULT '',
  auto_backup_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_backup_enabled IN (0, 1)),
  whatsapp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (whatsapp_enabled IN (0, 1)),
  whatsapp_api_key TEXT NOT NULL DEFAULT '',
  voice_alerts_enabled INTEGER NOT NULL DEFAULT 1 CHECK (voice_alerts_enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clinic_media (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('CLINIC_LOGO', 'CLINIC_UPI_QR', 'DOCTOR_PHOTO')),
  entity_id TEXT NOT NULL,
  data_url TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (clinic_id, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS clinic_memberships (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  uid TEXT NOT NULL,
  is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
  is_staff INTEGER NOT NULL DEFAULT 0 CHECK (is_staff IN (0, 1)),
  is_doctor INTEGER NOT NULL DEFAULT 0 CHECK (is_doctor IN (0, 1)),
  is_receptionist INTEGER NOT NULL DEFAULT 0 CHECK (is_receptionist IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, uid)
);

CREATE TABLE IF NOT EXISTS doctors (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  uid TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  designation TEXT NOT NULL DEFAULT '',
  specialization TEXT NOT NULL,
  qualification TEXT NOT NULL DEFAULT '',
  contact_number TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  working_days_json TEXT NOT NULL DEFAULT '[1,2,3,4,5,6]',
  start_time TEXT NOT NULL DEFAULT '09:00',
  end_time TEXT NOT NULL DEFAULT '17:00',
  current_location_status TEXT NOT NULL DEFAULT 'IN_CLINIC'
    CHECK (current_location_status IN ('IN_CLINIC', 'IN_TOWN', 'AVAILABLE_FOR_BOOKINGS', 'OUT_OF_TOWN', 'UNAVAILABLE', 'ON_LEAVE', 'TEMPORARILY_UNAVAILABLE', 'NOT_UPDATED')),
  consultation_status TEXT NOT NULL DEFAULT 'NOT_STARTED'
    CHECK (consultation_status IN ('NOT_STARTED', 'IN_PROGRESS', 'PAUSED', 'FINISHED')),
  active_operating_date TEXT NOT NULL DEFAULT '',
  current_queue_number INTEGER NOT NULL DEFAULT 0 CHECK (current_queue_number >= 0 AND current_queue_number <= 10000),
  current_appointment_id TEXT NOT NULL DEFAULT '',
  extended_hours_note TEXT NOT NULL DEFAULT '',
  is_removed INTEGER NOT NULL DEFAULT 0 CHECK (is_removed IN (0, 1)),
  removed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id),
  UNIQUE (clinic_id, doctor_id)
);

CREATE TABLE IF NOT EXISTS receptionists (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  receptionist_id TEXT NOT NULL,
  uid TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  contact_number TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id),
  UNIQUE (clinic_id, receptionist_id)
);

CREATE TABLE IF NOT EXISTS doctor_availability_plans (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  date_key TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('IN_CLINIC', 'IN_TOWN', 'AVAILABLE_FOR_BOOKINGS', 'OUT_OF_TOWN', 'UNAVAILABLE', 'ON_LEAVE', 'TEMPORARILY_UNAVAILABLE', 'HOSPITAL_CLOSED')),
  return_date TEXT NOT NULL DEFAULT '',
  plan_group_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_by_uid TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id),
  UNIQUE (clinic_id, doctor_id, date_key)
);

CREATE TABLE IF NOT EXISTS clinic_availability_plans (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  date_key TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('IN_CLINIC', 'IN_TOWN', 'AVAILABLE_FOR_BOOKINGS', 'OUT_OF_TOWN', 'UNAVAILABLE', 'ON_LEAVE', 'TEMPORARILY_UNAVAILABLE', 'HOSPITAL_CLOSED')),
  return_date TEXT NOT NULL DEFAULT '',
  plan_group_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_by_uid TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, date_key)
);

CREATE TABLE IF NOT EXISTS queue_counters (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  counter_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL DEFAULT '',
  date_key TEXT NOT NULL,
  last_queue_number INTEGER NOT NULL DEFAULT 0 CHECK (last_queue_number >= 0 AND last_queue_number <= 10000),
  total_issued_count INTEGER NOT NULL DEFAULT 0 CHECK (total_issued_count >= 0 AND total_issued_count <= 10000),
  last_appointment_id TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, counter_id)
);

CREATE TABLE IF NOT EXISTS booking_idempotency (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  date_key TEXT NOT NULL,
  doctor_id TEXT NOT NULL DEFAULT '',
  appointment_id TEXT NOT NULL,
  queue_number INTEGER NOT NULL CHECK (queue_number >= 1 AND queue_number <= 10000),
  queue_label TEXT NOT NULL DEFAULT '',
  booking_ref TEXT NOT NULL DEFAULT '',
  booked_by_uid TEXT NOT NULL,
  request_type TEXT NOT NULL DEFAULT 'ONLINE' CHECK (request_type IN ('ONLINE', 'WALK_IN', 'REASSIGN')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS appointments (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  booked_by_uid TEXT NOT NULL,
  doctor_id TEXT NOT NULL DEFAULT '',
  doctor_uid TEXT NOT NULL DEFAULT '',
  doctor_name TEXT NOT NULL DEFAULT '',
  doctor_specialization TEXT NOT NULL DEFAULT '',
  operating_date TEXT NOT NULL,
  queue_number INTEGER NOT NULL CHECK (queue_number >= 1 AND queue_number <= 10000),
  queue_label TEXT NOT NULL DEFAULT '',
  booking_ref TEXT NOT NULL,
  booking_source TEXT NOT NULL CHECK (booking_source IN ('ONLINE', 'WALK_IN')),
  patient_name TEXT NOT NULL,
  mobile_number TEXT NOT NULL,
  village_or_town TEXT NOT NULL,
  mobile_ownership TEXT NOT NULL CHECK (mobile_ownership IN ('PATIENT_OWN', 'FAMILY_MEMBER')),
  queue_status TEXT NOT NULL CHECK (queue_status IN ('WAITING', 'IN_CONSULTATION', 'COMPLETED', 'ABSENT', 'CANCELLED')),
  payment_status TEXT NOT NULL CHECK (payment_status IN ('PENDING', 'INITIATED', 'VERIFIED', 'NOT_RECEIVED', 'REFUNDED', 'REVERSED')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('NONE', 'UPI', 'CASH')),
  advance_amount_inr INTEGER NOT NULL DEFAULT 0 CHECK (advance_amount_inr >= 0 AND advance_amount_inr <= 50000),
  paid_amount_inr INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_inr >= 0 AND paid_amount_inr <= 50000),
  refunded_amount_inr INTEGER NOT NULL DEFAULT 0 CHECK (refunded_amount_inr >= 0 AND refunded_amount_inr <= 50000),
  payment_reference TEXT NOT NULL DEFAULT '',
  payment_updated_by_uid TEXT NOT NULL DEFAULT '',
  payment_updated_at TEXT,
  arrived INTEGER NOT NULL DEFAULT 0 CHECK (arrived IN (0, 1)),
  emergency_priority INTEGER NOT NULL DEFAULT 0 CHECK (emergency_priority IN (0, 1)),
  absent_return_priority INTEGER NOT NULL DEFAULT 0 CHECK (absent_return_priority IN (0, 1)),
  override_used INTEGER NOT NULL DEFAULT 0 CHECK (override_used IN (0, 1)),
  override_type TEXT NOT NULL DEFAULT 'NONE'
    CHECK (override_type IN ('NONE', 'WEEKDAY_CAPACITY', 'SUNDAY_HOLIDAY', 'OUT_OF_TOWN_EXCEPTION')),
  override_reason TEXT NOT NULL DEFAULT '',
  override_by_uid TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  last_voice_alert_at TEXT,
  voice_alert_position INTEGER NOT NULL DEFAULT 0 CHECK (voice_alert_position >= 0 AND voice_alert_position <= 10),
  voice_alert_event_id TEXT NOT NULL DEFAULT '',
  called_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  do_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (clinic_id, id),
  UNIQUE (clinic_id, operating_date, doctor_id, queue_number)
);

CREATE TABLE IF NOT EXISTS appointment_reassignments (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  appointment_id TEXT NOT NULL,
  from_doctor_id TEXT NOT NULL,
  from_doctor_name TEXT NOT NULL DEFAULT '',
  from_operating_date TEXT NOT NULL,
  from_queue_number INTEGER NOT NULL,
  from_queue_label TEXT NOT NULL DEFAULT '',
  to_doctor_id TEXT NOT NULL,
  to_doctor_name TEXT NOT NULL DEFAULT '',
  to_operating_date TEXT NOT NULL,
  to_queue_number INTEGER NOT NULL,
  to_queue_label TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  actor_uid TEXT NOT NULL,
  request_id TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
  UNIQUE (clinic_id, request_id)
);

CREATE TABLE IF NOT EXISTS patient_directory (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mobile_number TEXT NOT NULL,
  village TEXT NOT NULL DEFAULT '',
  registration_date TEXT NOT NULL DEFAULT '',
  last_visit_date TEXT NOT NULL DEFAULT '',
  whatsapp_consent INTEGER NOT NULL DEFAULT 0 CHECK (whatsapp_consent IN (0, 1)),
  whatsapp_consent_date TEXT NOT NULL DEFAULT '',
  record_status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id)
);

CREATE TABLE IF NOT EXISTS campaigns (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  campaign_type TEXT NOT NULL DEFAULT 'APPOINTMENT_REMINDER',
  title TEXT NOT NULL,
  message_text TEXT NOT NULL,
  target_village TEXT NOT NULL DEFAULT 'ALL',
  recipient_count INTEGER NOT NULL DEFAULT 0 CHECK (recipient_count >= 0),
  sent_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SENT',
  created_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id)
);

CREATE TABLE IF NOT EXISTS voice_alert_logs (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  appointment_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL DEFAULT '',
  patient_name TEXT NOT NULL,
  mobile_number TEXT NOT NULL DEFAULT '',
  queue_number INTEGER NOT NULL DEFAULT 0,
  queue_label TEXT NOT NULL,
  queue_position INTEGER NOT NULL DEFAULT 1,
  announcement_text TEXT NOT NULL,
  delivery_status TEXT NOT NULL,
  audio_played_locally INTEGER NOT NULL DEFAULT 0 CHECK (audio_played_locally IN (0, 1)),
  fcm_dispatched INTEGER NOT NULL DEFAULT 0 CHECK (fcm_dispatched IN (0, 1)),
  timestamp TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  actor_uid TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('DOCTOR', 'RECEPTIONIST', 'ADMIN', 'OWNER', 'PATIENT', 'SYSTEM')),
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details TEXT NOT NULL,
  from_doctor_id TEXT,
  to_doctor_id TEXT,
  from_operating_date TEXT,
  to_operating_date TEXT,
  from_queue_label TEXT,
  to_queue_label TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id)
);

CREATE TABLE IF NOT EXISTS daily_register_closures (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  operating_date TEXT NOT NULL,
  closed_by_uid TEXT NOT NULL,
  audit_log_id TEXT NOT NULL,
  total_appointments INTEGER NOT NULL DEFAULT 0,
  net_verified_inr INTEGER NOT NULL DEFAULT 0,
  verified_cash_inr INTEGER NOT NULL DEFAULT 0,
  verified_upi_inr INTEGER NOT NULL DEFAULT 0,
  refunded_inr INTEGER NOT NULL DEFAULT 0,
  details TEXT NOT NULL,
  closed_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, operating_date),
  FOREIGN KEY (clinic_id, audit_log_id) REFERENCES audit_logs(clinic_id, id) ON DELETE RESTRICT
);
