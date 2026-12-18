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
        memberships: [],
        doctors: [],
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
        memberships: [],
        doctors: [],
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
        memberships: [],
        doctors: [],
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

test("Firestore-to-D1 Migrator: strict rejection of missing, null, and non-array nested clinic collections, and acceptance of explicit empty arrays", async () => {
  const d1 = setupTestDb();
  const migrator = new FirestoreD1Migrator({ dryRun: false, d1Adapter: d1 });

  const makeBaseClinic = (id, extra = {}) => ({
    id,
    clinicName: `Clinic ${id}`,
    ownerUid: `owner-${id}`,
    townOrCity: "Hubli",
    doctorName: "Dr. Arvind",
    doctorSpecialization: "General",
    upiId: `${id}@upi`,
    upiPayeeName: `Payee ${id}`,
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    ...extra
  });

  const datasetWithNestedAnomalies = {
    platformAdmins: [],
    authUsers: [],
    clinics: [
      // 1. Missing memberships (undefined)
      makeBaseClinic("clinic-no-mem", { doctors: [], appointments: [] }),
      // 2. Null memberships
      makeBaseClinic("clinic-null-mem", { memberships: null, doctors: [], appointments: [] }),
      // 3. Non-array memberships
      makeBaseClinic("clinic-nonarr-mem", { memberships: "not_an_array", doctors: [], appointments: [] }),

      // 4. Missing doctors (undefined)
      makeBaseClinic("clinic-no-doc", { memberships: [], appointments: [] }),
      // 5. Null doctors
      makeBaseClinic("clinic-null-doc", { memberships: [], doctors: null, appointments: [] }),
      // 6. Non-array doctors
      makeBaseClinic("clinic-nonarr-doc", { memberships: [], doctors: { doc1: {} }, appointments: [] }),

      // 7. Missing appointments (undefined)
      makeBaseClinic("clinic-no-appt", { memberships: [], doctors: [] }),
      // 8. Null appointments
      makeBaseClinic("clinic-null-appt", { memberships: [], doctors: [], appointments: null }),
      // 9. Non-array appointments
      makeBaseClinic("clinic-nonarr-appt", { memberships: [], doctors: [], appointments: 42 })
    ]
  };

  const report = await migrator.migrateDataset(datasetWithNestedAnomalies);

  // All 9 invalid clinics must be rejected
  assert.equal(report.rejectedRecords.length, 9);
  assert.equal(report.categories.clinics.rejectedCount, 9);
  assert.equal(report.categories.clinics.validCount, 0);

  // 1. Missing memberships
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-no-mem" && r.reason === "CLINIC_MISSING_MEMBERSHIPS:clinic-no-mem"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-no-mem" && m.field === "memberships"));

  // 2. Null memberships
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-null-mem" && r.reason === "CLINIC_MISSING_MEMBERSHIPS:clinic-null-mem"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-null-mem" && m.field === "memberships"));

  // 3. Non-array memberships
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-nonarr-mem" && r.reason === "CLINIC_INVALID_MEMBERSHIPS:clinic-nonarr-mem"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-nonarr-mem" && m.field === "memberships"));

  // 4. Missing doctors
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-no-doc" && r.reason === "CLINIC_MISSING_DOCTORS:clinic-no-doc"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-no-doc" && m.field === "doctors"));

  // 5. Null doctors
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-null-doc" && r.reason === "CLINIC_MISSING_DOCTORS:clinic-null-doc"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-null-doc" && m.field === "doctors"));

  // 6. Non-array doctors
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-nonarr-doc" && r.reason === "CLINIC_INVALID_DOCTORS:clinic-nonarr-doc"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-nonarr-doc" && m.field === "doctors"));

  // 7. Missing appointments
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-no-appt" && r.reason === "CLINIC_MISSING_APPOINTMENTS:clinic-no-appt"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-no-appt" && m.field === "appointments"));

  // 8. Null appointments
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-null-appt" && r.reason === "CLINIC_MISSING_APPOINTMENTS:clinic-null-appt"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-null-appt" && m.field === "appointments"));

  // 9. Non-array appointments
  assert.ok(report.rejectedRecords.some((r) => r.id === "clinic-nonarr-appt" && r.reason === "CLINIC_INVALID_APPOINTMENTS:clinic-nonarr-appt"));
  assert.ok(report.missingFields.some((m) => m.id === "clinic-nonarr-appt" && m.field === "appointments"));

  // Verify none of the rejected clinics were written to D1
  const dbCount = await d1.prepare("SELECT COUNT(*) AS count FROM clinics").first();
  assert.equal(dbCount.count, 0);

  // 10. Explicitly supplied empty arrays are accepted and successfully migrated
  const cleanExplicitExport = {
    platformAdmins: [],
    authUsers: [],
    clinics: [
      makeBaseClinic("clinic-clean-empty", {
        memberships: [],
        doctors: [],
        appointments: []
      })
    ]
  };

  const cleanReport = await migrator.migrateDataset(cleanExplicitExport);
  assert.equal(cleanReport.rejectedRecords.length, 0);
  assert.equal(cleanReport.categories.clinics.validCount, 1);
  assert.equal(cleanReport.categories.clinics.rejectedCount, 0);
  assert.equal(cleanReport.categories.clinicMemberships.sourceCount, 0);
  assert.equal(cleanReport.categories.doctors.sourceCount, 0);
  assert.equal(cleanReport.categories.appointments.sourceCount, 0);
  assert.equal(cleanReport.totalMigratedRecords, 1);

  const cleanDbCount = await d1.prepare("SELECT COUNT(*) AS count FROM clinics WHERE id = 'clinic-clean-empty'").first();
  assert.equal(cleanDbCount.count, 1);
});



test("Firestore-to-D1 Migrator: rejects non-empty collections without verified converters before writing a clinic", async () => {
  const d1 = setupTestDb();
  const migrator = new FirestoreD1Migrator({ dryRun: false, d1Adapter: d1 });
  const makeClinic = (id, extra = {}) => ({
    id,
    clinicName: `Clinic ${id}`,
    ownerUid: `owner-${id}`,
    townOrCity: "Hubli",
    doctorName: "Dr. Arvind",
    doctorSpecialization: "General",
    upiId: `${id}@upi`,
    upiPayeeName: `Payee ${id}`,
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    memberships: [],
    doctors: [],
    appointments: [],
    ...extra
  });

  const report = await migrator.migrateDataset({
    platformAdmins: [],
    authUsers: [],
    clinics: [
      makeClinic("clinic-patient-dir", { patientDirectory: [{ id: "patient-1" }] }),
      makeClinic("clinic-campaigns-malformed", { campaigns: { unexpected: true } }),
      makeClinic("clinic-tokens", { patientTokens: [{ uid: "patient-uid", fcmToken: "must-not-migrate" }] })
    ]
  });

  assert.equal(report.rejectedRecords.length, 3);
  assert.equal(report.categories.clinics.validCount, 0);
  assert.equal(report.categories.clinics.rejectedCount, 3);
  assert.deepEqual(report.unimplementedCollections, [
    { clinicId: "clinic-patient-dir", collection: "patientDirectory", sourceCount: 1 },
    { clinicId: "clinic-tokens", collection: "patientTokens", sourceCount: 1 }
  ]);
  assert.ok(report.rejectedRecords.some((r) => r.reason === "CLINIC_INVALID_UNMIGRATED_COLLECTION:clinic-campaigns-malformed:campaigns"));
  assert.ok(report.rejectedRecords.some((r) => r.reason === "CLINIC_UNMIGRATED_COLLECTION_PRESENT:clinic-tokens:patientTokens:1"));

  const dbCount = await d1.prepare("SELECT COUNT(*) AS count FROM clinics").first();
  assert.equal(dbCount.count, 0);
});

test("Firestore-to-D1 Migrator: accepts explicit empty arrays for inventoried but not-yet-converted collections", async () => {
  const d1 = setupTestDb();
  const migrator = new FirestoreD1Migrator({ dryRun: false, d1Adapter: d1 });
  const emptyCollections = Object.fromEntries([
    "receptionists", "clinicAvailability", "doctorAvailability", "queueCounters",
    "idempotency", "patientDirectory", "campaigns", "voiceAlertLogs",
    "auditLogs", "reassignments", "dailyClosures", "patientTokens"
  ].map((name) => [name, []]));

  const report = await migrator.migrateDataset({
    platformAdmins: [],
    authUsers: [],
    clinics: [{
      id: "clinic-all-empty",
      clinicName: "Clinic all empty",
      ownerUid: "owner-empty",
      townOrCity: "Hubli",
      doctorName: "Dr. Arvind",
      doctorSpecialization: "General",
      upiId: "empty@upi",
      upiPayeeName: "Payee empty",
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
      memberships: [],
      doctors: [],
      appointments: [],
      ...emptyCollections
    }]
  });

  assert.equal(report.rejectedRecords.length, 0);
  assert.equal(report.unimplementedCollections.length, 0);
  assert.equal(report.categories.clinics.validCount, 1);
  const dbCount = await d1.prepare("SELECT COUNT(*) AS count FROM clinics WHERE id = 'clinic-all-empty'").first();
  assert.equal(dbCount.count, 1);
});
