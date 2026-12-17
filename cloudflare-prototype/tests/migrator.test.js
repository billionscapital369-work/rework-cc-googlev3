import test from "node:test";
import assert from "node:assert/strict";
import { FirestoreD1Migrator } from "../scripts/firestore-to-d1-migrator.js";
import { D1SqliteAdapter, MIGRATIONS_DIR } from "./helpers/sqlite-harness.js";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

function setupTestDb() {
  const d1 = new D1SqliteAdapter(":memory:");
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
    d1.exec(sql);
  }
  return d1;
}

test("Firestore-to-D1 Migrator: strict integrity rejection of missing required fields and unknown enums without fabricated defaults", async () => {
  const d1 = setupTestDb();

  const malformedFirestoreExport = {
    platformAdmins: [],
    authUsers: [
      {
        uid: "user-bad-role",
        email: "badrole@example.com",
        role: "SUPER_ADMIN", // -> unknown role enum rejection
        status: "ACTIVE",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z"
      },
      {
        uid: "user-missing-created",
        email: "nocreated@example.com",
        role: "PATIENT",
        status: "ACTIVE"
        // missing createdAt & updatedAt -> missing required field rejection
      },
      {
        uid: "user-missing-status",
        email: "nostatus@example.com",
        role: "PATIENT",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z"
        // missing status -> missing required field rejection (not inferred from password presence)
      },
      {
        uid: "user-bad-status",
        email: "badstatus@example.com",
        role: "PATIENT",
        status: "SUSPENDED", // -> unknown auth status enum rejection
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z"
      }
    ],
    clinics: [
      {
        id: "clinic-valid",
        clinicName: "Valid Clinic",
        ownerUid: "owner-1",
        townOrCity: "Hubli",
        doctorName: "Dr. Arvind",
        doctorSpecialization: "General",
        upiId: "valid@upi",
        upiPayeeName: "Valid Payee",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
        appointments: [
          {
            id: "appt-bad-enum",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            patientName: "Patient A",
            mobileNumber: "9876543210",
            queueNumber: 1,
            bookingRef: "CQ-12345",
            queueStatus: "INVALID_STATUS_XYZ", // -> unknown enum rejection
            createdAt: "2026-12-17T00:00:00.000Z",
            updatedAt: "2026-12-17T00:00:00.000Z"
          },
          {
            id: "appt-missing-field",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            // missing patientName -> missing field rejection
            mobileNumber: "9876543210",
            queueNumber: 2,
            bookingRef: "CQ-12346",
            createdAt: "2026-12-17T00:00:00.000Z",
            updatedAt: "2026-12-17T00:00:00.000Z"
          }
        ]
      },
      {
        id: "clinic-missing-required",
        // missing required fields
        ownerUid: "owner-2",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z"
      }
    ]
  };

  const migrator = new FirestoreD1Migrator({ dryRun: true, d1Adapter: d1 });
  const report = await migrator.migrateDataset(malformedFirestoreExport);

  assert.equal(report.dryRun, true);
  assert.equal(report.totalMigratedRecords, 0);

  assert.ok(report.missingFields.length > 0);
  assert.ok(report.unknownEnums.length > 0);
  assert.ok(report.rejectedRecords.length >= 6);

  assert.ok(report.unknownEnums.some((e) => e.field === "role" && e.value === "SUPER_ADMIN"));
  assert.ok(report.unknownEnums.some((e) => e.field === "status" && e.value === "SUSPENDED"));
  assert.ok(report.unknownEnums.some((e) => e.field === "queueStatus" && e.value === "INVALID_STATUS_XYZ"));
  assert.ok(report.missingFields.some((m) => m.field === "status" && m.entity === "authUser"));
  assert.ok(report.missingFields.some((m) => m.field === "patientName"));
  assert.ok(report.missingFields.some((m) => m.field === "clinicName"));
  assert.ok(report.missingFields.some((m) => m.field === "createdAt"));
});

test("Firestore-to-D1 Migrator: successful valid dataset migration, dry-run zero-write, and idempotency", async () => {
  const d1 = setupTestDb();

  const validFirestoreExport = {
    platformAdmins: [{ uid: "admin-1", email: "admin@example.com", createdAt: "2026-12-17T00:00:00.000Z" }],
    authUsers: [{ uid: "owner-1", email: "owner@example.com", role: "DOCTOR", status: "ACTIVE", accountStatus: "ACTIVE", createdAt: "2026-12-17T00:00:00.000Z", updatedAt: "2026-12-17T00:00:00.000Z" }],
    clinics: [
      {
        id: "clinic-1",
        clinicName: "City Health Clinic",
        ownerUid: "owner-1",
        townOrCity: "Dharwad",
        doctorName: "Dr. Arvind",
        doctorSpecialization: "General Physician",
        upiId: "city@upi",
        upiPayeeName: "City Health",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
        dailyCapacity: 40,
        appointments: [
          {
            id: "appt-1",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            bookedByUid: "owner-1",
            queueNumber: 1,
            bookingRef: "CQ-1001",
            patientName: "Ramesh Kumar",
            mobileNumber: "9876543210",
            queueStatus: "WAITING",
            paymentStatus: "PENDING",
            paymentMethod: "NONE",
            bookingSource: "ONLINE",
            createdAt: "2026-12-17T00:00:00.000Z",
            updatedAt: "2026-12-17T00:00:00.000Z"
          }
        ]
      }
    ]
  };

  const dryMigrator = new FirestoreD1Migrator({ dryRun: true, d1Adapter: d1 });
  const dryReport = await dryMigrator.migrateDataset(validFirestoreExport);
  assert.equal(dryReport.dryRun, true);
  assert.equal(dryReport.totalMigratedRecords, 0);

  const dbCountDry = await d1.prepare("SELECT COUNT(*) AS count FROM clinics").first();
  assert.equal(dbCountDry.count, 0);

  const execMigrator = new FirestoreD1Migrator({ dryRun: false, d1Adapter: d1 });
  const execReport = await execMigrator.migrateDataset(validFirestoreExport);
  assert.equal(execReport.dryRun, false);
  assert.equal(execReport.rejectedRecords.length, 0);

  const dbCountExec = await d1.prepare("SELECT COUNT(*) AS count FROM clinics").first();
  assert.equal(dbCountExec.count, 1);

  // Idempotency re-run
  const rerunReport = await execMigrator.migrateDataset(validFirestoreExport);
  assert.equal(rerunReport.rejectedRecords.length, 0);
  const dbCountRerun = await d1.prepare("SELECT COUNT(*) AS count FROM clinics").first();
  assert.equal(dbCountRerun.count, 1);
});

test("Firestore-to-D1 Migrator: preservation of missing optional fields as null without fabricated defaults", async () => {
  const d1 = setupTestDb();

  const datasetWithOptionalMissing = {
    platformAdmins: [],
    authUsers: [
      {
        uid: "user-opt",
        email: "optuser@example.com",
        role: "DOCTOR",
        status: "ACTIVE",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z"
        // displayName, authOrigin, passwordHash, salt, iterations, accountStatus intentionally omitted
      }
    ],
    clinics: [
      {
        id: "clinic-opt",
        clinicName: "Minimal Clinic",
        ownerUid: "owner-opt",
        townOrCity: "Hubli",
        doctorName: "Dr. Test",
        doctorSpecialization: "General",
        upiId: "test@upi",
        upiPayeeName: "Test Payee",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
        // Optional fields intentionally omitted (address, contactNumber, whatsappNumber, clinicInfo, extendedHoursNote, minAdvanceInr, dailyCapacity, themeId, active)
        appointments: [
          {
            id: "appt-opt",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            patientName: "Patient Opt",
            mobileNumber: "9876543210",
            queueNumber: 1,
            bookingRef: "CQ-OPT-1",
            createdAt: "2026-12-17T00:00:00.000Z",
            updatedAt: "2026-12-17T00:00:00.000Z"
            // Optional fields intentionally omitted (villageOrTown, paymentReference, overrideReason, queueStatus, paymentStatus, bookingSource, doSeq)
          }
        ]
      }
    ]
  };

  const migrator = new FirestoreD1Migrator({ dryRun: false, d1Adapter: d1 });
  const report = await migrator.migrateDataset(datasetWithOptionalMissing);

  assert.equal(report.rejectedRecords.length, 0);
  assert.ok(report.totalMigratedRecords >= 2);

  // Verify missing optional fields in clinics remained null in D1 rows
  const clinicRow = await d1.prepare("SELECT address, contact_number, whatsapp_number, clinic_info, extended_hours_note, min_advance_inr, daily_capacity, theme_id, active FROM clinics WHERE id = 'clinic-opt'").first();
  assert.equal(clinicRow.address, null);
  assert.equal(clinicRow.contact_number, null);
  assert.equal(clinicRow.whatsapp_number, null);
  assert.equal(clinicRow.clinic_info, null);
  assert.equal(clinicRow.extended_hours_note, null);
  assert.equal(clinicRow.min_advance_inr, null);
  assert.equal(clinicRow.daily_capacity, null);
  assert.equal(clinicRow.theme_id, null);
  assert.equal(clinicRow.active, null);

  // Verify missing optional fields in appointments remained null in D1 rows (including do_seq)
  const apptRow = await d1.prepare("SELECT village_or_town, payment_reference, override_reason, queue_status, payment_status, booking_source, do_seq FROM appointments WHERE id = 'appt-opt'").first();
  assert.equal(apptRow.village_or_town, null);
  assert.equal(apptRow.payment_reference, null);
  assert.equal(apptRow.override_reason, null);
  assert.equal(apptRow.queue_status, null);
  assert.equal(apptRow.payment_status, null);
  assert.equal(apptRow.booking_source, null);
  assert.equal(apptRow.do_seq, null);

  // Verify missing optional fields in auth_users and users remained null
  const authUserRow = await d1.prepare("SELECT password_hash, salt, iterations FROM auth_users WHERE uid = 'user-opt'").first();
  assert.equal(authUserRow.password_hash, null);
  assert.equal(authUserRow.salt, null);
  assert.equal(authUserRow.iterations, null);

  const userRow = await d1.prepare("SELECT display_name, auth_origin, account_status FROM users WHERE uid = 'user-opt'").first();
  assert.equal(userRow.display_name, null);
  assert.equal(userRow.auth_origin, null);
  assert.equal(userRow.account_status, null);
});

test("Firestore-to-D1 Migrator: incomplete export with missing required top-level collections is rejected", async () => {
  const d1 = setupTestDb();
  const migrator = new FirestoreD1Migrator({ dryRun: true, d1Adapter: d1 });

  // Missing platformAdmins
  await assert.rejects(
    async () => {
      await migrator.migrateDataset({
        authUsers: [],
        clinics: []
      });
    },
    { message: /INCOMPLETE_EXPORT_MISSING_COLLECTIONS: platformAdmins/ }
  );

  // Missing authUsers
  await assert.rejects(
    async () => {
      await migrator.migrateDataset({
        platformAdmins: [],
        clinics: []
      });
    },
    { message: /INCOMPLETE_EXPORT_MISSING_COLLECTIONS: authUsers/ }
  );

  // Missing clinics
  await assert.rejects(
    async () => {
      await migrator.migrateDataset({
        platformAdmins: [],
        authUsers: []
      });
    },
    { message: /INCOMPLETE_EXPORT_MISSING_COLLECTIONS: clinics/ }
  );

  // Non-object dataset
  await assert.rejects(
    async () => {
      await migrator.migrateDataset(null);
    },
    { message: /INVALID_EXPORT_DATA/ }
  );

  // Genuinely empty collections (explicit empty arrays) are valid and produce zero writes
  const emptyReport = await migrator.migrateDataset({
    platformAdmins: [],
    authUsers: [],
    clinics: []
  });
  assert.equal(emptyReport.totalSourceDocuments, 0);
  assert.equal(emptyReport.totalMigratedRecords, 0);
  assert.equal(emptyReport.rejectedRecords.length, 0);
});
