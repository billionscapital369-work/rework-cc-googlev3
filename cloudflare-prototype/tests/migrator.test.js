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

test("Firestore-to-D1 Migrator: dry-run pre-validation, checksum reconciliation, and execute writes", async () => {
  const d1 = setupTestDb();

  const mockFirestoreExport = {
    clinics: [
      {
        id: "clinic-1",
        clinicName: "City Health Clinic",
        ownerUid: "owner-1",
        dailyCapacity: 50,
        doctors: [
          {
            id: "doc-1",
            name: "Dr. Arvind",
            specialization: "General Physician"
          }
        ],
        appointments: [
          {
            id: "appt-1",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            queueNumber: 1,
            patientName: "Ramesh Kumar",
            mobileNumber: "9876543210"
          }
        ]
      },
      {
        id: "invalid-clinic",
        // missing clinicName -> will trigger validation error
        ownerUid: "owner-2"
      }
    ]
  };

  // 1. Dry run
  const dryMigrator = new FirestoreD1Migrator({ dryRun: true, d1Adapter: d1 });
  const dryReport = await dryMigrator.migrateDataset(mockFirestoreExport);

  assert.equal(dryReport.dryRun, true);
  assert.equal(dryReport.totalMigratedRecords, 0); // zero writes on dry run
  assert.equal(dryReport.categories.clinics.validCount, 1);
  assert.equal(dryReport.errors.length, 1); // caught missing clinicName
  assert.ok(dryReport.checksums["clinic:clinic-1"]);
  assert.ok(dryReport.checksums["doctor:clinic-1:doc-1"]);
  assert.ok(dryReport.checksums["appointment:clinic-1:appt-1"]);

  // Verify DB remains empty
  const clinicCountBefore = await d1.prepare("SELECT COUNT(*) AS count FROM clinics").first();
  assert.equal(clinicCountBefore.count, 0);

  // 2. Execute run
  const execMigrator = new FirestoreD1Migrator({ dryRun: false, d1Adapter: d1 });
  const execReport = await execMigrator.migrateDataset(mockFirestoreExport);

  assert.equal(execReport.dryRun, false);
  assert.equal(execReport.totalMigratedRecords, 3); // 1 clinic + 1 doctor + 1 appointment

  const clinicCountAfter = await d1.prepare("SELECT COUNT(*) AS count FROM clinics").first();
  assert.equal(clinicCountAfter.count, 1);

  const docRow = await d1.prepare("SELECT name FROM doctors WHERE clinic_id = 'clinic-1' AND id = 'doc-1'").first();
  assert.equal(docRow.name, "Dr. Arvind");

  const apptRow = await d1.prepare("SELECT patient_name FROM appointments WHERE id = 'appt-1'").first();
  assert.equal(apptRow.patient_name, "Ramesh Kumar");
});
