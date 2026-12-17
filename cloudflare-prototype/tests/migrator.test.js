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
        appointments: [
          {
            id: "appt-bad-enum",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            patientName: "Patient A",
            mobileNumber: "9876543210",
            queueStatus: "INVALID_STATUS_XYZ" // -> unknown enum rejection
          },
          {
            id: "appt-missing-field",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            // missing patientName -> missing field rejection
            mobileNumber: "9876543210"
          }
        ]
      },
      {
        id: "clinic-missing-required",
        // missing clinicName, townOrCity, doctorName, doctorSpecialization, upiId, upiPayeeName
        ownerUid: "owner-2"
      }
    ]
  };

  const migrator = new FirestoreD1Migrator({ dryRun: true, d1Adapter: d1 });
  const report = await migrator.migrateDataset(malformedFirestoreExport);

  assert.equal(report.dryRun, true);
  assert.equal(report.totalMigratedRecords, 0);

  // Verify missing fields & unknown enums are reported and rejected without fallback defaults
  assert.ok(report.missingFields.length > 0);
  assert.ok(report.unknownEnums.length > 0);
  assert.ok(report.rejectedRecords.length >= 3);

  assert.ok(report.unknownEnums.some((e) => e.field === "queueStatus" && e.value === "INVALID_STATUS_XYZ"));
  assert.ok(report.missingFields.some((m) => m.field === "patientName"));
  assert.ok(report.missingFields.some((m) => m.field === "clinicName"));
});

test("Firestore-to-D1 Migrator: successful valid dataset migration, dry-run zero-write, and idempotency", async () => {
  const d1 = setupTestDb();

  const validFirestoreExport = {
    platformAdmins: [{ uid: "admin-1", email: "admin@example.com" }],
    authUsers: [{ uid: "owner-1", email: "owner@example.com", role: "DOCTOR" }],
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
        dailyCapacity: 40,
        appointments: [
          {
            id: "appt-1",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            bookedByUid: "owner-1",
            queueNumber: 1,
            patientName: "Ramesh Kumar",
            mobileNumber: "9876543210",
            queueStatus: "WAITING",
            paymentStatus: "PENDING",
            paymentMethod: "NONE",
            bookingSource: "ONLINE"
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
