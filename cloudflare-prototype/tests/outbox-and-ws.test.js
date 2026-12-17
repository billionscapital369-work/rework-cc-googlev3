import test from "node:test";
import assert from "node:assert/strict";
import { ClinicQueueRoom } from "../src/clinic-queue-room.js";
import { D1OutboxConsumer, closeDailyRegister } from "../src/d1-outbox-consumer.js";
import {
  D1SqliteAdapter,
  applyMigrationsToD1,
  createDoCtxHarness,
  createMockWebSocket,
  seedClinicInD1
} from "./helpers/sqlite-harness.js";

test("Outbox handles transient D1 failure, prevents daily close while pending, recovers via alarm(), and deduplicates duplicate replays", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-beta" });

  const { ctx, alarms } = createDoCtxHarness();
  const consumer = new D1OutboxConsumer(d1);
  const room = new ClinicQueueRoom(ctx, { OUTBOX_CONSUMER: consumer });
  await room.hydrateFromD1(d1, "clinic-beta");

  // Simulate D1 outage during walk-in booking
  d1.injectNextFailure("SIMULATED_D1_TRANSIENT_OUTAGE");

  const booking = await room.bookWalkIn(
    { uid: "recep-1" },
    {
      clinicId: "clinic-beta",
      doctorId: "dr-sharma",
      patientName: "Outage Recovery Patient",
      mobileNumber: "9876544444",
      villageOrTown: "Hubli",
      operatingDate: "2026-12-18",
      paymentVerifiedNow: true,
      paymentMethod: "UPI",
      paidAmountInr: 100
    }
  );

  // Authoritative DO transaction committed cleanly even though D1 flush failed
  assert.equal(booking.bookingConfirmed, true);
  assert.equal(booking.queueNumber, 1);
  assert.equal(room.getPendingOutboxCount(), 1);
  assert.equal(alarms.length, 1);

  // D1 doesn't have the appointment yet
  const beforeAlarm = await d1
    .prepare("SELECT * FROM appointments WHERE clinic_id = ? AND id = ?")
    .bind("clinic-beta", booking.appointmentId)
    .first();
  assert.equal(beforeAlarm, null);

  // Attempting to close daily register while outbox cannot flush MUST reject
  d1.injectNextFailure("SIMULATED_D1_TRANSIENT_OUTAGE");
  await assert.rejects(
    closeDailyRegister(d1, room, {
      clinicId: "clinic-beta",
      operatingDate: "2026-12-18",
      actorUid: "recep-1"
    }),
    /OUTBOX_PENDING_FOR_DAILY_CLOSE/
  );

  // Now D1 is healthy again; capture pending events BEFORE alarm to test duplicate delivery afterwards
  const snapshotPending = room.getPendingOutboxEvents();
  assert.equal(snapshotPending.length, 1);

  // Alarm replays outbox cleanly into D1
  const alarmResult = await room.alarm();
  assert.equal(alarmResult.delivered, 1);
  assert.equal(alarmResult.pending, 0);

  const afterAlarm = await d1
    .prepare("SELECT * FROM appointments WHERE clinic_id = ? AND id = ?")
    .bind("clinic-beta", booking.appointmentId)
    .first();
  assert.ok(afterAlarm);
  assert.equal(afterAlarm.queue_number, 1);
  assert.equal(afterAlarm.paid_amount_inr, 100);

  // Simulate duplicate outbox delivery replay -> delivered_outbox_events deduplicates!
  const replay = await consumer.applyBatch(snapshotPending);
  assert.equal(replay.appliedCount, 0);
  assert.equal(replay.deduplicatedCount, 1);

  // Verify counter was NOT double-incremented on replay
  const cap = await d1
    .prepare("SELECT total_issued_count FROM queue_counters WHERE clinic_id = ? AND counter_id = ?")
    .bind("clinic-beta", "2026-12-18")
    .first();
  assert.equal(cap.total_issued_count, 1);

  // Daily register closure succeeds once outbox is empty
  const closed = await closeDailyRegister(d1, room, {
    clinicId: "clinic-beta",
    operatingDate: "2026-12-18",
    actorUid: "recep-1"
  });
  assert.equal(closed.alreadyClosed, false);
  assert.equal(closed.closure.total_appointments, 1);
  assert.equal(closed.closure.verified_upi_inr, 100);
  assert.equal(closed.closure.net_verified_inr, 100);
});

test("DO eviction / restart cold-hydrates from D1 without queue counter drift or duplicate numbers", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-gamma" });
  const consumer = new D1OutboxConsumer(d1);

  // Instance 1 books queue #1 and #2
  const h1 = createDoCtxHarness();
  const room1 = new ClinicQueueRoom(h1.ctx, { OUTBOX_CONSUMER: consumer });
  await room1.hydrateFromD1(d1, "clinic-gamma");

  const b1 = await room1.bookOnline(
    { uid: "u1" },
    {
      clinicId: "clinic-gamma",
      doctorId: "dr-sharma",
      patientName: "First Patient",
      mobileNumber: "9876555551",
      villageOrTown: "Dharwad",
      operatingDate: "2026-12-18",
      requestId: "req_restart_00000001"
    }
  );
  const b2 = await room1.bookOnline(
    { uid: "u2" },
    {
      clinicId: "clinic-gamma",
      doctorId: "dr-sharma",
      patientName: "Second Patient",
      mobileNumber: "9876555552",
      villageOrTown: "Dharwad",
      operatingDate: "2026-12-18",
      requestId: "req_restart_00000002"
    }
  );
  assert.equal(b1.queueNumber, 1);
  assert.equal(b2.queueNumber, 2);

  // Simulate brand-new cold DO instance (e.g., after eviction or isolate restart) hydrating from D1
  const h2 = createDoCtxHarness();
  const room2 = new ClinicQueueRoom(h2.ctx, { OUTBOX_CONSUMER: consumer });
  const hydrated = await room2.hydrateFromD1(d1, "clinic-gamma");
  assert.equal(hydrated.hydrated, true);
  assert.equal(hydrated.hydratedAppointments, 2);

  // Next booking on restarted DO MUST get #3, and duplicate of b1 MUST still be deduplicated!
  const b1Retry = await room2.bookOnline(
    { uid: "u1" },
    {
      clinicId: "clinic-gamma",
      doctorId: "dr-sharma",
      patientName: "First Patient",
      mobileNumber: "9876555551",
      villageOrTown: "Dharwad",
      operatingDate: "2026-12-18",
      requestId: "req_restart_00000001_retry"
    }
  );
  assert.equal(b1Retry.reused, true);
  assert.equal(b1Retry.queueNumber, 1);

  const b3 = await room2.bookOnline(
    { uid: "u3" },
    {
      clinicId: "clinic-gamma",
      doctorId: "dr-sharma",
      patientName: "Third Patient",
      mobileNumber: "9876555553",
      villageOrTown: "Dharwad",
      operatingDate: "2026-12-18",
      requestId: "req_restart_00000003"
    }
  );
  assert.equal(b3.bookingConfirmed, true);
  assert.equal(b3.queueNumber, 3);
  assert.equal(b3.queueLabel, "D-dr-sharma-003");
});

test("Hibernated WebSockets broadcast PII-free updates to patients, full delta to staff, and prune dead sockets", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-ws" });
  const { ctx } = createDoCtxHarness();
  const room = new ClinicQueueRoom(ctx, { OUTBOX_CONSUMER: new D1OutboxConsumer(d1) });
  await room.hydrateFromD1(d1, "clinic-ws");

  const patientWs = createMockWebSocket();
  const staffWs = createMockWebSocket();
  const brokenWs = createMockWebSocket({ failOnSend: true });

  room.handleWebSocketUpgrade(patientWs, {
    role: "PATIENT",
    doctorId: "dr-sharma",
    operatingDate: "2026-12-18"
  });
  room.handleWebSocketUpgrade(staffWs, {
    role: "RECEPTIONIST",
    doctorId: "dr-sharma",
    operatingDate: "2026-12-18"
  });
  room.handleWebSocketUpgrade(brokenWs, {
    role: "PATIENT",
    doctorId: "dr-sharma",
    operatingDate: "2026-12-18"
  });

  // PING/PONG heartbeat works cleanly
  room.webSocketMessage(patientWs, "PING");
  assert.equal(patientWs.sent[0].type, "PONG");

  // Booking triggers broadcast
  await room.bookOnline(
    { uid: "u-ws" },
    {
      clinicId: "clinic-ws",
      doctorId: "dr-sharma",
      patientName: "Priya Hegde",
      mobileNumber: "9876566666",
      villageOrTown: "Sirsi",
      operatingDate: "2026-12-18",
      requestId: "req_ws_test_00000001"
    }
  );

  const patientMsg = patientWs.sent.find((m) => m.type === "BOOKING_CREATED");
  assert.ok(patientMsg);
  assert.equal(patientMsg.waitingCount, 1);
  assert.equal(patientMsg.patientName, undefined);
  assert.equal(patientMsg.mobileNumber, undefined);

  const staffMsg = staffWs.sent.find((m) => m.type === "BOOKING_CREATED");
  assert.ok(staffMsg);
  assert.equal(staffMsg.snapshot.waitingCount, 1);
  assert.deepEqual(staffMsg.snapshot.queueLabelsWaiting, ["D-dr-sharma-001"]);

  // Broken socket was closed & pruned
  assert.equal(brokenWs.closed, true);
  assert.equal(ctx.getWebSockets().length, 2);
});
