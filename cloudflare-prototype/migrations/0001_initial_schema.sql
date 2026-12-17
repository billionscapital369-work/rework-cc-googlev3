-- ============================================================================
-- ClinicQueue Phase 2 — Migration 0001: Core Multi-Tenant Clinic Schema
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
  display_name TEXT,
  auth_origin TEXT,
  account_status TEXT CHECK (account_status IN ('PENDING_PASSWORD_SETUP', 'ACTIVE', 'DISABLED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clinics (
  id TEXT PRIMARY KEY,
  owner_uid TEXT NOT NULL,
  active INTEGER CHECK (active IN (0, 1)),
  theme_id TEXT
    CHECK (theme_id IN ('teal', 'chocolate-citrus', 'modern-vibrant', 'gold-navy')),
  clinic_name TEXT NOT NULL,
  town_or_city TEXT NOT NULL,
  doctor_name TEXT NOT NULL,
  doctor_specialization TEXT NOT NULL,
  address TEXT,
  contact_number TEXT,
  whatsapp_number TEXT,
  email TEXT,
  working_days_json TEXT,
  working_hours TEXT,
  clinic_info TEXT,
  setup_completed INTEGER CHECK (setup_completed IN (0, 1)),
  upi_id TEXT NOT NULL,
  upi_payee_name TEXT NOT NULL,
  min_advance_inr INTEGER CHECK (min_advance_inr >= 0 AND min_advance_inr <= 50000),
  daily_capacity INTEGER CHECK (daily_capacity >= 1 AND daily_capacity <= 500),
  sunday_closed INTEGER CHECK (sunday_closed IN (0, 1)),
  doctor_location_status TEXT
    CHECK (doctor_location_status IN ('IN_CLINIC', 'IN_TOWN', 'AVAILABLE_FOR_BOOKINGS', 'OUT_OF_TOWN', 'UNAVAILABLE', 'ON_LEAVE', 'TEMPORARILY_UNAVAILABLE', 'NOT_UPDATED')),
  consultation_status TEXT
    CHECK (consultation_status IN ('NOT_STARTED', 'IN_PROGRESS', 'PAUSED', 'FINISHED')),
  active_operating_date TEXT,
  current_queue_number INTEGER CHECK (current_queue_number >= 0 AND current_queue_number <= 10000),
  current_appointment_id TEXT,
  extended_hours_note TEXT,
  drive_connected INTEGER CHECK (drive_connected IN (0, 1)),
  drive_account_email TEXT,
  drive_folder_name TEXT,
  drive_last_backup_at TEXT,
  auto_backup_enabled INTEGER CHECK (auto_backup_enabled IN (0, 1)),
  whatsapp_enabled INTEGER CHECK (whatsapp_enabled IN (0, 1)),
  whatsapp_api_key TEXT,
  voice_alerts_enabled INTEGER CHECK (voice_alerts_enabled IN (0, 1)),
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
  is_owner INTEGER CHECK (is_owner IN (0, 1)),
  is_staff INTEGER CHECK (is_staff IN (0, 1)),
  is_doctor INTEGER CHECK (is_doctor IN (0, 1)),
  is_receptionist INTEGER CHECK (is_receptionist IN (0, 1)),
  active INTEGER CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, uid)
);

CREATE TABLE IF NOT EXISTS doctors (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  uid TEXT,
  email TEXT,
  name TEXT NOT NULL,
  designation TEXT,
  specialization TEXT NOT NULL,
  qualification TEXT,
  contact_number TEXT,
  description TEXT,
  active INTEGER CHECK (active IN (0, 1)),
  working_days_json TEXT,
  start_time TEXT,
  end_time TEXT,
  current_location_status TEXT
    CHECK (current_location_status IN ('IN_CLINIC', 'IN_TOWN', 'AVAILABLE_FOR_BOOKINGS', 'OUT_OF_TOWN', 'UNAVAILABLE', 'ON_LEAVE', 'TEMPORARILY_UNAVAILABLE', 'NOT_UPDATED')),
  consultation_status TEXT
    CHECK (consultation_status IN ('NOT_STARTED', 'IN_PROGRESS', 'PAUSED', 'FINISHED')),
  active_operating_date TEXT,
  current_queue_number INTEGER CHECK (current_queue_number >= 0 AND current_queue_number <= 10000),
  current_appointment_id TEXT,
  extended_hours_note TEXT,
  is_removed INTEGER CHECK (is_removed IN (0, 1)),
  removed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id),
  UNIQUE (clinic_id, doctor_id)
);

CREATE TABLE IF NOT EXISTS receptionists (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  receptionist_id TEXT NOT NULL,
  uid TEXT,
  name TEXT NOT NULL,
  email TEXT,
  contact_number TEXT,
  active INTEGER CHECK (active IN (0, 1)),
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
  return_date TEXT,
  plan_group_id TEXT,
  note TEXT,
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
  return_date TEXT,
  plan_group_id TEXT,
  note TEXT,
  updated_by_uid TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, date_key)
);

CREATE TABLE IF NOT EXISTS queue_counters (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  counter_id TEXT NOT NULL,
  doctor_id TEXT,
  date_key TEXT NOT NULL,
  last_queue_number INTEGER CHECK (last_queue_number >= 0 AND last_queue_number <= 10000),
  total_issued_count INTEGER CHECK (total_issued_count >= 0 AND total_issued_count <= 10000),
  last_appointment_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, counter_id)
);

CREATE TABLE IF NOT EXISTS booking_idempotency (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  date_key TEXT NOT NULL,
  doctor_id TEXT,
  appointment_id TEXT NOT NULL,
  queue_number INTEGER NOT NULL CHECK (queue_number >= 1 AND queue_number <= 10000),
  queue_label TEXT,
  booking_ref TEXT,
  booked_by_uid TEXT NOT NULL,
  request_type TEXT CHECK (request_type IN ('ONLINE', 'WALK_IN', 'REASSIGN')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS appointments (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  booked_by_uid TEXT,
  doctor_id TEXT NOT NULL,
  doctor_uid TEXT,
  doctor_name TEXT,
  doctor_specialization TEXT,
  operating_date TEXT NOT NULL,
  queue_number INTEGER NOT NULL CHECK (queue_number >= 1 AND queue_number <= 10000),
  queue_label TEXT,
  booking_ref TEXT NOT NULL,
  booking_source TEXT CHECK (booking_source IN ('ONLINE', 'WALK_IN')),
  patient_name TEXT NOT NULL,
  mobile_number TEXT NOT NULL,
  village_or_town TEXT,
  mobile_ownership TEXT CHECK (mobile_ownership IN ('PATIENT_OWN', 'FAMILY_MEMBER')),
  queue_status TEXT CHECK (queue_status IN ('WAITING', 'IN_CONSULTATION', 'COMPLETED', 'ABSENT', 'CANCELLED')),
  payment_status TEXT CHECK (payment_status IN ('PENDING', 'INITIATED', 'VERIFIED', 'NOT_RECEIVED', 'REFUNDED', 'REVERSED')),
  payment_method TEXT CHECK (payment_method IN ('NONE', 'UPI', 'CASH')),
  advance_amount_inr INTEGER CHECK (advance_amount_inr >= 0 AND advance_amount_inr <= 50000),
  paid_amount_inr INTEGER CHECK (paid_amount_inr >= 0 AND paid_amount_inr <= 50000),
  refunded_amount_inr INTEGER CHECK (refunded_amount_inr >= 0 AND refunded_amount_inr <= 50000),
  payment_reference TEXT,
  payment_updated_by_uid TEXT,
  payment_updated_at TEXT,
  arrived INTEGER CHECK (arrived IN (0, 1)),
  emergency_priority INTEGER CHECK (emergency_priority IN (0, 1)),
  absent_return_priority INTEGER CHECK (absent_return_priority IN (0, 1)),
  override_used INTEGER CHECK (override_used IN (0, 1)),
  override_type TEXT
    CHECK (override_type IN ('NONE', 'WEEKDAY_CAPACITY', 'SUNDAY_HOLIDAY', 'OUT_OF_TOWN_EXCEPTION')),
  override_reason TEXT,
  override_by_uid TEXT,
  idempotency_key TEXT,
  last_voice_alert_at TEXT,
  voice_alert_position INTEGER CHECK (voice_alert_position >= 0 AND voice_alert_position <= 10),
  voice_alert_event_id TEXT,
  called_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  do_seq INTEGER,
  PRIMARY KEY (clinic_id, id),
  UNIQUE (clinic_id, operating_date, doctor_id, queue_number)
);

CREATE TABLE IF NOT EXISTS appointment_reassignments (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  appointment_id TEXT NOT NULL,
  from_doctor_id TEXT NOT NULL,
  from_doctor_name TEXT,
  from_operating_date TEXT NOT NULL,
  from_queue_number INTEGER NOT NULL,
  from_queue_label TEXT,
  to_doctor_id TEXT NOT NULL,
  to_doctor_name TEXT,
  to_operating_date TEXT NOT NULL,
  to_queue_number INTEGER NOT NULL,
  to_queue_label TEXT,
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
  village TEXT,
  registration_date TEXT,
  last_visit_date TEXT,
  whatsapp_consent INTEGER CHECK (whatsapp_consent IN (0, 1)),
  whatsapp_consent_date TEXT,
  record_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id)
);

CREATE TABLE IF NOT EXISTS campaigns (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  campaign_type TEXT,
  title TEXT NOT NULL,
  message_text TEXT NOT NULL,
  target_village TEXT,
  recipient_count INTEGER CHECK (recipient_count >= 0),
  sent_at TEXT NOT NULL,
  status TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, id)
);

CREATE TABLE IF NOT EXISTS voice_alert_logs (
  clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  appointment_id TEXT NOT NULL,
  doctor_id TEXT,
  patient_name TEXT NOT NULL,
  mobile_number TEXT,
  queue_number INTEGER,
  queue_label TEXT NOT NULL,
  queue_position INTEGER,
  announcement_text TEXT NOT NULL,
  delivery_status TEXT NOT NULL,
  audio_played_locally INTEGER CHECK (audio_played_locally IN (0, 1)),
  fcm_dispatched INTEGER CHECK (fcm_dispatched IN (0, 1)),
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
  total_appointments INTEGER,
  net_verified_inr INTEGER,
  verified_cash_inr INTEGER,
  verified_upi_inr INTEGER,
  refunded_inr INTEGER,
  details TEXT NOT NULL,
  closed_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, operating_date),
  FOREIGN KEY (clinic_id, audit_log_id) REFERENCES audit_logs(clinic_id, id) ON DELETE RESTRICT
);
