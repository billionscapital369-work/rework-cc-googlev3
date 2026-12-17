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

test("Firestore-to-D1 Migrator: full entity parity, PENDING_CLAIM users, anomaly detection, idempotent re-run, and dry-run isolation", async () => {
  const d1 = setupTestDb();

  const mockFirestoreExport = {
    platformAdmins: [{ uid: "admin-1", email: "admin@clinicqueue.example.com" }],
    authUsers: [
      { uid: "owner-1", email: "Owner1@Example.com", role: "DOCTOR", displayName: "Dr. Arvind" },
      { uid: "pat-1", email: "patient@example.com", role: "PATIENT", displayName: "Ramesh" },
      { uid: "pat-dup", email: "patient@example.com", role: "PATIENT", displayName: "Duplicate" }
    ],
    clinics: [
      {
        id: "clinic-1",
        clinicName: "City Health Clinic",
        ownerUid: "owner-1",
        dailyCapacity: 50,
        logoImageData: "data:image/png;base64,LOGO123",
        upiQrImageData: "data:image/png;base64,QR123",
        memberships: [{ uid: "rec-1", isStaff: true, isReceptionist: true }],
        doctors: [
          {
            id: "doc-1",
            uid: "owner-1",
            name: "Dr. Arvind",
            specialization: "General Physician",
            photoImageData: "data:image/png;base64,DOCPHOTO"
          }
        ],
        receptionists: [
          {
            receptionistId: "REC001",
            uid: "rec-1",
            name: "Meena Frontdesk",
            email: "meena@example.com"
          }
        ],
        clinicAvailability: [{ dateKey: "2026-12-25", status: "HOSPITAL_CLOSED", note: "Holiday" }],
        doctorAvailability: [{ doctorId: "doc-1", dateKey: "2026-12-24", status: "ON_LEAVE", note: "Conference" }],
        counters: [
          {
            counterId: "2026-12-17__doc__doc-1",
            doctorId: "doc-1",
            dateKey: "2026-12-17",
            lastQueueNumber: 1 // intentionally stale vs appointment #2 below to test counterDrift healing
          }
        ],
        appointments: [
          {
            id: "appt-1",
            operatingDate: "2026-12-17",
            doctorId: "doc-1",
            bookedByUid: "pat-1",
            queueNumber: 2,
            queueLabel: "D-doc-1-002",
            patientName: "Ramesh Kumar",
            mobileNumber: "9876543210",
            reassignmentHistory: [
              {
                fromDoctorId: "doc-old",
                toDoctorId: "doc-1",
                reason: "Shift transfer",
                actorUid: "owner-1"
              }
            ]
          },
          {
            id: "appt-orphan",
            operatingDate: "2026-12-17",
            doctorId: "doc-missing",
            bookedByUid: "pat-1",
            queueNumber: 1,
            patientName: "Orphan Ref",
            mobileNumber: "9876543219"
          }
        ],
        patientDirectory: [
          {
            patientId: "pt-1",
            name: "Ramesh Kumar",
            mobileNumber: "9876543210",
            village: "Dharwad",
            whatsappConsent: true
          }
        ],
        campaigns: [
          {
            id: "camp-1",
            title: "Health Camp",
            messageText: "Free checkup on Saturday",
            recipientCount: 42
          }
        ],
        voiceAlertLogs: [
          {
            id: "va-1",
            appointmentId: "appt-1",
            doctorId: "doc-1",
            patientName: "Ramesh Kumar",
            queueNumber: 2,
            queueLabel: "D-doc-1-002",
            announcementText: "Token 2 please proceed"
          }
        ],
        auditLogs: [
          {
            id: "audit-1",
            actorUid: "owner-1",
            actorRole: "OWNER",
            action: "CLINIC_CREATED",
            targetId: "clinic-1",
            details: "Initial setup"
          }
        ],
        dailyClosures: [
          {
            operatingDate: "2026-12-17",
            closedByUid: "rec-1",
            auditLogId: "audit-close-missing",
            totalAppointments: 2,
            netVerifiedInr: 200,
            verifiedCashInr: 100,
            verifiedUpiInr: 100,
            details: "Day closed cleanly"
          }
        ]
      },
      {
        id: "invalid-clinic",
        ownerUid: "owner-2"
      }
    ]
  };

  // 1. Dry run: zero writes, full validation + anomaly detection
  const dryMigrator = new FirestoreD1Migrator({ dryRun: true, d1Adapter: d1 });
  const dryReport = await dryMigrator.migrateDataset(mockFirestoreExport);

  assert.equal(dryReport.dryRun, true);
  assert.equal(dryReport.totalMigratedRecords, 0);
  assert.equal(dryReport.categories.clinics.validCount, 1);
  assert.equal(dryReport.categories.authUsers.validCount, 2);
  assert.equal(dryReport.errors.length, 1);
  assert.equal(dryReport.anomalies.duplicateEmails.length, 1);
  assert.equal(dryReport.anomalies.orphanAppointments.length, 1);
  assert.ok(dryReport.anomalies.counterDrift.some((d) => d.counterId === "2026-12-17__doc__doc-1" && d.healedLastQueueNumber === 2));
  assert.ok(dryReport.checksums["clinic:clinic-1"]);
  assert.ok(dryReport.checksums["authUser:owner-1"]);

  const clinicCountBefore = await d1.prepare("SELECT COUNT(*) AS count FROM clinics").first();
  assert.equal(clinicCountBefore.count, 0);

  // 2. Execute run
  const execMigrator = new FirestoreD1Migrator({ dryRun: false, d1Adapter: d1 });
  const execReport = await execMigrator.migrateDataset(mockFirestoreExport);
  assert.equal(execReport.dryRun, false);
  assert.ok(execReport.totalMigratedRecords >= 16);

  // Verify every table populated accurately
  const authOwner = await d1.prepare("SELECT email, role, status FROM auth_users WHERE uid = 'owner-1'").first();
  assert.equal(authOwner.email, "owner1@example.com");
  assert.equal(authOwner.status, "PENDING_CLAIM");

  const mediaRows = await d1.prepare("SELECT entity_type, entity_id FROM clinic_media WHERE clinic_id = 'clinic-1'").all();
  assert.equal(mediaRows.results.length, 3);

  const memOwner = await d1
    .prepare("SELECT is_owner, is_staff FROM clinic_memberships WHERE clinic_id = 'clinic-1' AND uid = 'owner-1'")
    .first();
  assert.equal(memOwner.is_owner, 1);
  assert.equal(memOwner.is_staff, 1);

  const recRow = await d1.prepare("SELECT name FROM receptionists WHERE clinic_id = 'clinic-1'").first();
  assert.equal(recRow.name, "Meena Frontdesk");

  const healedCounter = await d1
    .prepare("SELECT last_queue_number FROM queue_counters WHERE clinic_id = 'clinic-1' AND counter_id = '2026-12-17__doc__doc-1'")
    .first();
  assert.equal(healedCounter.last_queue_number, 2);

  const closure = await d1
    .prepare("SELECT net_verified_inr, audit_log_id FROM daily_register_closures WHERE clinic_id = 'clinic-1'")
    .first();
  assert.equal(closure.net_verified_inr, 200);
  assert.equal(closure.audit_log_id, "audit-close-missing");

  // 3. Re-execute same dataset idempotently under PRAGMA foreign_keys = ON without FK errors or duplicate rows
  const rerunReport = await execMigrator.migrateDataset(mockFirestoreExport);
  assert.equal(rerunReport.errors.length, 1); // only the invalid clinic
  const apptCountAfter = await d1.prepare("SELECT COUNT(*) AS count FROM appointments WHERE clinic_id = 'clinic-1'").first();
  assert.equal(apptCountAfter.count, 2);
});
