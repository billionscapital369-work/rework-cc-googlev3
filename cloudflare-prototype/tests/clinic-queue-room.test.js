import test from "node:test";
import assert from "node:assert/strict";
import { ClinicQueueRoom } from "../src/clinic-queue-room.js";
import { D1OutboxConsumer } from "../src/d1-outbox-consumer.js";
import {
  D1SqliteAdapter,
  applyMigrationsToD1,
  createDoCtxHarness,
  seedClinicInD1
} from "./helpers/sqlite-harness.js";

async function setupRoom(opts = {}) {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, opts);
  const { ctx, alarms, sockets, doDb } = createDoCtxHarness();
  const consumer = new D1OutboxConsumer(d1);
  const room = new ClinicQueueRoom(ctx, { OUTBOX_CONSUMER: consumer });
  await room.hydrateFromD1(d1, opts.clinicId || "clinic-alpha");
  return { d1, ctx, alarms, sockets, doDb, consumer, room };
}

test("Multi-doctor independent sequential queue numbers, idempotency, and concurrent race protection", async () => {
  const { room, d1 } = await setupRoom({ clinicId: "clinic-alpha", dailyCapacity: 20 });
  const opDate = "2026-12-18"; // Friday

  // Concurrent online bookings for two doctors
  const bookings = await Promise.all([
    room.bookOnline(
      { uid: "pat-1" },
      {
        clinicId: "clinic-alpha",
        doctorId: "dr-sharma",
        patientName: "Asha Kulkarni",
        mobileNumber: "9876543210",
        villageOrTown: "Dharwad",
        operatingDate: opDate,
        requestId: "req_online_00000001"
      }
    ),
    room.bookOnline(
      { uid: "pat-2" },
      {
        clinicId: "clinic-alpha",
        doctorId: "dr-sharma",
        patientName: "Manoj Desai",
        mobileNumber: "9876543211",
        villageOrTown: "Hubli",
        operatingDate: opDate,
        requestId: "req_online_00000002"
      }
    ),
    room.bookOnline(
      { uid: "pat-3" },
      {
        clinicId: "clinic-alpha",
        doctorId: "dr-patel",
        patientName: "Kiran Joshi",
        mobileNumber: "9876543212",
        villageOrTown: "Belagavi",
        operatingDate: opDate,
        requestId: "req_online_00000003"
      }
    )
  ]);

  assert.equal(bookings[0].bookingConfirmed, true);
  assert.equal(bookings[0].queueNumber, 1);
  assert.equal(bookings[0].queueLabel, "D-dr-sharma-001");

  assert.equal(bookings[1].bookingConfirmed, true);
  assert.equal(bookings[1].queueNumber, 2);
  assert.equal(bookings[1].queueLabel, "D-dr-sharma-002");

  assert.equal(bookings[2].bookingConfirmed, true);
  assert.equal(bookings[2].queueNumber, 1);
  assert.equal(bookings[2].queueLabel, "D-dr-patel-001");

  // Duplicate retry for same (clinicId, doctorId, date, mobile, patientName) reuses original slot
  const duplicate = await room.bookOnline(
    { uid: "pat-1" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Asha Kulkarni",
      mobileNumber: "9876543210",
      villageOrTown: "Dharwad",
      operatingDate: opDate,
      requestId: "req_online_00000001_retry"
    }
  );
  assert.equal(duplicate.reused, true);
  assert.equal(duplicate.appointmentId, bookings[0].appointmentId);
  assert.equal(duplicate.queueNumber, 1);

  // Clinic capacity counter should be 3 (not 4!)
  const capCounter = await d1
    .prepare("SELECT total_issued_count FROM queue_counters WHERE clinic_id = ? AND counter_id = ?")
    .bind("clinic-alpha", opDate)
    .first();
  assert.equal(capCounter.total_issued_count, 3);
});

test("Capacity limit, Sunday holiday rule, doctor schedule, and receptionist walk-in overrides", async () => {
  const { room } = await setupRoom({
    clinicId: "clinic-alpha",
    dailyCapacity: 1,
    sundayClosed: 1,
    doctors: [
      { doctorId: "dr-sharma", name: "Dr. Sharma", specialization: "General", workingDays: [0, 1, 2, 3, 4, 5, 6] }
    ]
  });

  const friday = "2026-12-18";
  const sunday = "2026-12-20";

  // 1st online booking succeeds
  const first = await room.bookOnline(
    { uid: "pat-1" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Patient One",
      mobileNumber: "9876500001",
      villageOrTown: "Hubli",
      operatingDate: friday,
      requestId: "req_cap_test_0000001"
    }
  );
  assert.equal(first.bookingConfirmed, true);

  // 2nd online booking fails with DAILY_CAPACITY_FULL
  const secondOnline = await room.bookOnline(
    { uid: "pat-2" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Patient Two",
      mobileNumber: "9876500002",
      villageOrTown: "Hubli",
      operatingDate: friday,
      requestId: "req_cap_test_0000002"
    }
  );
  assert.equal(secondOnline.bookingConfirmed, false);
  assert.equal(secondOnline.error, "DAILY_CAPACITY_FULL");

  // Receptionist walk-in without override fails with WALK_IN_OVERRIDE_REQUIRED
  const walkInNoOverride = await room.bookWalkIn(
    { uid: "recep-1" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Walkin Patient",
      mobileNumber: "9876500003",
      villageOrTown: "Dharwad",
      operatingDate: friday
    }
  );
  assert.equal(walkInNoOverride.bookingConfirmed, false);
  assert.equal(walkInNoOverride.error, "WALK_IN_OVERRIDE_REQUIRED");

  // Receptionist walk-in WITH WEEKDAY_CAPACITY override + cash payment verification succeeds
  const walkInOverride = await room.bookWalkIn(
    { uid: "recep-1" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Walkin Patient",
      mobileNumber: "9876500003",
      villageOrTown: "Dharwad",
      operatingDate: friday,
      overrideType: "WEEKDAY_CAPACITY",
      overrideReason: "Emergency fever walk-in",
      paymentVerifiedNow: true,
      paymentMethod: "CASH",
      paidAmountInr: 150
    }
  );
  assert.equal(walkInOverride.bookingConfirmed, true);
  assert.equal(walkInOverride.queueNumber, 2);
  assert.equal(walkInOverride.overrideType, "WEEKDAY_CAPACITY");
  assert.equal(walkInOverride.paymentStatus, "VERIFIED");

  // Online booking on Sunday fails with CLINIC_CLOSED_SUNDAY
  const sundayOnline = await room.bookOnline(
    { uid: "pat-4" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Sunday Patient",
      mobileNumber: "9876500004",
      villageOrTown: "Hubli",
      operatingDate: sunday,
      requestId: "req_sun_test_0000001"
    }
  );
  assert.equal(sundayOnline.bookingConfirmed, false);
  assert.equal(sundayOnline.error, "CLINIC_CLOSED_SUNDAY");

  // Walk-in on Sunday succeeds with SUNDAY_HOLIDAY override
  const sundayWalkIn = await room.bookWalkIn(
    { uid: "recep-1" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Sunday Emergency",
      mobileNumber: "9876500005",
      villageOrTown: "Hubli",
      operatingDate: sunday,
      overrideType: "SUNDAY_HOLIDAY",
      overrideReason: "Urgent consultation"
    }
  );
  assert.equal(sundayWalkIn.bookingConfirmed, true);
  assert.equal(sundayWalkIn.overrideType, "SUNDAY_HOLIDAY");
});

test("Appointment reassignment moves doctor/date, allocates destination queue, preserves history, and blocks active IN_CONSULTATION", async () => {
  const { room, d1 } = await setupRoom({ clinicId: "clinic-alpha", dailyCapacity: 10 });
  const date1 = "2026-12-18";
  const date2 = "2026-12-19";

  const b1 = await room.bookOnline(
    { uid: "pat-1" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Sita Verma",
      mobileNumber: "9876511111",
      villageOrTown: "Hubli",
      operatingDate: date1,
      requestId: "req_reassign_seed_001"
    }
  );

  // Reassign from dr-sharma (date1) -> dr-patel (date2)
  const reassigned = await room.reassignAppointment(
    { uid: "recep-1" },
    "clinic-alpha",
    {
      appointmentId: b1.appointmentId,
      doctorId: "dr-patel",
      operatingDate: date2,
      reason: "Doctor requested pediatric review tomorrow",
      requestId: "req_reassign_op_0001"
    }
  );
  assert.equal(reassigned.reused, false);
  assert.equal(reassigned.doctorId, "dr-patel");
  assert.equal(reassigned.operatingDate, date2);
  assert.equal(reassigned.queueNumber, 1);
  assert.equal(reassigned.queueLabel, "D-dr-patel-001");
  assert.equal(reassigned.reassignmentHistoryCount, 1);

  // Reassignment history persisted in D1 table
  const histRows = await d1
    .prepare("SELECT * FROM appointment_reassignments WHERE clinic_id = ? AND appointment_id = ?")
    .bind("clinic-alpha", b1.appointmentId)
    .all();
  assert.equal(histRows.results.length, 1);
  assert.equal(histRows.results[0].from_doctor_id, "dr-sharma");
  assert.equal(histRows.results[0].to_doctor_id, "dr-patel");

  // Call patient into IN_CONSULTATION -> subsequent reassignment must fail
  await room.callNextPatient(
    { uid: "doc-u2" },
    { clinicId: "clinic-alpha", doctorId: "dr-patel", operatingDate: date2 }
  );
  await assert.rejects(
    room.reassignAppointment(
      { uid: "recep-1" },
      "clinic-alpha",
      {
        appointmentId: b1.appointmentId,
        doctorId: "dr-sharma",
        operatingDate: date2,
        reason: "Attempt while in chamber",
        requestId: "req_reassign_op_0002"
      }
    ),
    /APPOINTMENT_NOT_RESCHEDULABLE/
  );
});

test("Pre-commit SQLite failure rolls back transaction completely: no false confirmation, no skipped counter", async () => {
  const { room } = await setupRoom({ clinicId: "clinic-alpha", dailyCapacity: 10 });
  const opDate = "2026-12-18";

  const failed = await room.bookOnline(
    { uid: "pat-fail" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Rollback Patient",
      mobileNumber: "9876522222",
      villageOrTown: "Gadag",
      operatingDate: opDate,
      requestId: "req_rollback_0000001"
    },
    { simulatePreCommitFailure: true }
  );
  assert.equal(failed.bookingConfirmed, false);
  assert.match(failed.error, /SIMULATED_DO_SQLITE_PRECOMMIT_FAILURE/);
  assert.equal(room.getPendingOutboxCount(), 0);

  // Next booking MUST still receive queue #1 (zero skipped numbers!)
  const next = await room.bookOnline(
    { uid: "pat-ok" },
    {
      clinicId: "clinic-alpha",
      doctorId: "dr-sharma",
      patientName: "Subsequent Patient",
      mobileNumber: "9876533333",
      villageOrTown: "Gadag",
      operatingDate: opDate,
      requestId: "req_rollback_0000002"
    }
  );
  assert.equal(next.bookingConfirmed, true);
  assert.equal(next.queueNumber, 1);
  assert.equal(next.queueLabel, "D-dr-sharma-001");
});
