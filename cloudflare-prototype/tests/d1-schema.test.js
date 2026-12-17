import test from "node:test";
import assert from "node:assert/strict";
import { D1SqliteAdapter, applyMigrationsToD1, seedClinicInD1 } from "./helpers/sqlite-harness.js";

test("D1 migrations apply cleanly, create all 20 tables, and are idempotent on re-run", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  // Idempotent re-run must not throw
  applyMigrationsToD1(d1);

  const tablesRes = await d1
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all();
  const tableNames = tablesRes.results.map((r) => r.name);

  assert.equal(tableNames.length, 26);
  for (const expected of [
    "platform_admins",
    "users",
    "clinics",
    "clinic_media",
    "clinic_memberships",
    "doctors",
    "receptionists",
    "doctor_availability_plans",
    "clinic_availability_plans",
    "queue_counters",
    "booking_idempotency",
    "appointments",
    "appointment_reassignments",
    "patient_directory",
    "campaigns",
    "voice_alert_logs",
    "audit_logs",
    "daily_register_closures",
    "schema_migrations",
    "delivered_outbox_events",
    "auth_users",
    "refresh_tokens",
    "password_reset_tokens",
    "account_claim_tokens",
    "login_throttling",
    "staff_invitations"
  ]) {
    assert.ok(tableNames.includes(expected), `Missing table ${expected}`);
  }

  const migrations = await d1.prepare("SELECT version FROM schema_migrations ORDER BY version").all();
  assert.deepEqual(
    migrations.results.map((m) => m.version),
    ["0001", "0002", "0003", "0004"]
  );
});

test("D1 foreign keys, CHECK constraints, and unique per-doctor queue constraints enforce data integrity", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-a" });

  // Foreign key: appointment referencing nonexistent clinic must fail
  await assert.rejects(
    d1
      .prepare(
        `INSERT INTO appointments (
          clinic_id, id, booked_by_uid, doctor_id, operating_date, queue_number, queue_label,
          booking_ref, booking_source, patient_name, mobile_number, village_or_town, mobile_ownership,
          queue_status, payment_status, payment_method, idempotency_key, created_at, updated_at
        ) VALUES ('nonexistent-clinic', 'a1', 'u1', 'dr-sharma', '2026-12-18', 1, 'D-dr-sharma-001',
          'CQ-11111111', 'ONLINE', 'Ravi Kumar', '9876543210', 'Hubli', 'PATIENT_OWN',
          'WAITING', 'PENDING', 'NONE', 'k1', '2026-12-17T06:00:00Z', '2026-12-17T06:00:00Z')`
      )
      .run(),
    /FOREIGN KEY constraint failed/i
  );

  // CHECK constraint: invalid queue_status must fail
  await assert.rejects(
    d1
      .prepare(
        `INSERT INTO appointments (
          clinic_id, id, booked_by_uid, doctor_id, operating_date, queue_number, queue_label,
          booking_ref, booking_source, patient_name, mobile_number, village_or_town, mobile_ownership,
          queue_status, payment_status, payment_method, idempotency_key, created_at, updated_at
        ) VALUES ('clinic-a', 'a1', 'u1', 'dr-sharma', '2026-12-18', 1, 'D-dr-sharma-001',
          'CQ-11111111', 'ONLINE', 'Ravi Kumar', '9876543210', 'Hubli', 'PATIENT_OWN',
          'INVALID_STATE', 'PENDING', 'NONE', 'k1', '2026-12-17T06:00:00Z', '2026-12-17T06:00:00Z')`
      )
      .run(),
    /CHECK constraint failed/i
  );

  // Valid insert for doctor dr-sharma #1
  await d1
    .prepare(
      `INSERT INTO appointments (
        clinic_id, id, booked_by_uid, doctor_id, operating_date, queue_number, queue_label,
        booking_ref, booking_source, patient_name, mobile_number, village_or_town, mobile_ownership,
        queue_status, payment_status, payment_method, idempotency_key, created_at, updated_at
      ) VALUES ('clinic-a', 'a1', 'u1', 'dr-sharma', '2026-12-18', 1, 'D-dr-sharma-001',
        'CQ-11111111', 'ONLINE', 'Ravi Kumar', '9876543210', 'Hubli', 'PATIENT_OWN',
        'WAITING', 'PENDING', 'NONE', 'k1', '2026-12-17T06:00:00Z', '2026-12-17T06:00:00Z')`
    )
    .run();

  // Duplicate (clinic_id, operating_date, doctor_id, queue_number) must fail UNIQUE constraint
  await assert.rejects(
    d1
      .prepare(
        `INSERT INTO appointments (
          clinic_id, id, booked_by_uid, doctor_id, operating_date, queue_number, queue_label,
          booking_ref, booking_source, patient_name, mobile_number, village_or_town, mobile_ownership,
          queue_status, payment_status, payment_method, idempotency_key, created_at, updated_at
        ) VALUES ('clinic-a', 'a2', 'u2', 'dr-sharma', '2026-12-18', 1, 'D-dr-sharma-001',
          'CQ-22222222', 'ONLINE', 'Anita Rao', '9876543211', 'Dharwad', 'PATIENT_OWN',
          'WAITING', 'PENDING', 'NONE', 'k2', '2026-12-17T06:00:00Z', '2026-12-17T06:00:00Z')`
      )
      .run(),
    /UNIQUE constraint failed/i
  );

  // Different doctor CAN receive queue_number 1 on same clinic & date
  await d1
    .prepare(
      `INSERT INTO appointments (
        clinic_id, id, booked_by_uid, doctor_id, operating_date, queue_number, queue_label,
        booking_ref, booking_source, patient_name, mobile_number, village_or_town, mobile_ownership,
        queue_status, payment_status, payment_method, idempotency_key, created_at, updated_at
      ) VALUES ('clinic-a', 'a3', 'u3', 'dr-patel', '2026-12-18', 1, 'D-dr-patel-001',
        'CQ-33333333', 'ONLINE', 'Suresh Naik', '9876543212', 'Gadag', 'PATIENT_OWN',
        'WAITING', 'PENDING', 'NONE', 'k3', '2026-12-17T06:00:00Z', '2026-12-17T06:00:00Z')`
    )
    .run();

  // Tenant isolation check: composite index is used on primary queue query (not full scan)
  const plan = await d1
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT id, queue_number FROM appointments
       WHERE clinic_id = 'clinic-a' AND operating_date = '2026-12-18' AND doctor_id = 'dr-sharma' AND queue_status = 'WAITING'`
    )
    .all();
  const planText = plan.results.map((r) => r.detail).join(" | ");
  assert.match(planText, /USING INDEX idx_appt_clinic_date_doc/i);
});
