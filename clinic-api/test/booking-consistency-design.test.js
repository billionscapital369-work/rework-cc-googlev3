import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  resolveMasterLicenseResult,
  fetchAndVerifyMasterLicense,
  LicenseRejectionError,
} from "../src/license-core.js";

/**
 * Executable verification model for ClinicQueue Phase-1 Architecture:
 * - Single-writer Durable Object SQLite (`ClinicQueueRoom`) owns authoritative
 *   queue allocation, idempotency, active-day appointments, and transactional outbox.
 * - Cloudflare D1 acts as the synchronised durable reporting & query projection.
 *
 * Runs strictly offline in unit tests with zero Cloudflare deployment or D1/DO creation.
 */
class SimulatedD1Projection {
  constructor() {
    this.appointments = new Map(); // id -> row
    this.counters = new Map(); // counterKey -> last_queue_number
    this.closures = new Map(); // `${clinicId}::${date}` -> closure
    this.failMode = null; // null | "TRANSIENT_ERROR" | "PARTIAL_BATCH"
    this.writeCount = 0;
  }

  applyBatch(ops) {
    if (this.failMode === "TRANSIENT_ERROR") {
      throw new Error("D1_ERROR: transient write timeout");
    }
    if (this.failMode === "PARTIAL_BATCH") {
      // Apply first statement, then fail mid-batch to simulate partial network failure
      if (ops.length > 0) {
        this.#applyOne(ops[0]);
      }
      this.failMode = null; // transient partial failure clears after fault
      throw new Error("D1_ERROR: partial batch interruption before ack");
    }
    for (const op of ops) {
      this.#applyOne(op);
    }
  }

  #applyOne(op) {
    if (op.type === "UPSERT_APPOINTMENT") {
      const existing = this.appointments.get(op.row.id);
      // Monotonic sequence guard: stale replays never overwrite newer status
      if (!existing || op.row.doSeq >= existing.doSeq) {
        this.appointments.set(op.row.id, { ...op.row, syncState: "SYNCED" });
        this.writeCount += 1;
      }
    } else if (op.type === "UPSERT_COUNTER") {
      const prev = this.counters.get(op.counterKey) ?? 0;
      if (op.value >= prev) {
        this.counters.set(op.counterKey, op.value);
        this.writeCount += 1;
      }
    }
  }

  queryByDate(clinicId, operatingDate) {
    return [...this.appointments.values()]
      .filter((r) => r.clinicId === clinicId && r.operatingDate === operatingDate)
      .sort((a, b) => a.queueNumber - b.queueNumber);
  }
}

class SimulatedClinicQueueRoom {
  constructor(clinicId, d1, config = {}) {
    this.clinicId = clinicId;
    this.d1 = d1;
    this.dailyCapacity = config.dailyCapacity ?? 50;
    this.sundayClosed = config.sundayClosed ?? true;
    this.activeDoctors = new Set(config.activeDoctors ?? ["DR001"]);
    this.d1QuotaExhausted = false;

    // Durable DO SQLite persisted tables (survive DO eviction/restart)
    this.sqlite = {
      counters: new Map(), // `${date}__${doctorId}` -> number
      dailyTotals: new Map(), // date -> number
      idempotency: new Map(), // key -> ticket
      appointments: new Map(), // id -> row
      outbox: [], // { opId, doSeq, status: 'PENDING'|'SYNCED', attempts, ops, lastError }
      seq: 0,
    };

    // Volatile in-memory state (wiped on DO eviction/restart)
    this.hydratedDates = new Set();
    this.scheduledAlarmAt = null;
    this.inFlight = Promise.resolve();
  }

  evictMemory() {
    // Simulates DO eviction: volatile RAM state cleared, DO SQLite preserved
    this.hydratedDates.clear();
    this.scheduledAlarmAt = null;
  }

  #hydrateFromD1IfNeeded(operatingDate) {
    if (this.hydratedDates.has(operatingDate)) return;
    // Merge D1 rows missing from DO SQLite without clobbering uncommitted DO rows
    for (const row of this.d1.queryByDate(this.clinicId, operatingDate)) {
      if (!this.sqlite.appointments.has(row.id)) {
        this.sqlite.appointments.set(row.id, { ...row });
      }
      const key = `${operatingDate}__${row.doctorId}`;
      const curDoc = this.sqlite.counters.get(key) ?? 0;
      if (row.queueNumber > curDoc) {
        this.sqlite.counters.set(key, row.queueNumber);
      }
      const curTotal = this.sqlite.dailyTotals.get(operatingDate) ?? 0;
      this.sqlite.dailyTotals.set(operatingDate, Math.max(curTotal, row.queueNumber));
      if (row.idempotencyKey && !this.sqlite.idempotency.has(row.idempotencyKey)) {
        this.sqlite.idempotency.set(row.idempotencyKey, {
          appointmentId: row.id,
          queueNumber: row.queueNumber,
          queueLabel: `Q-${row.queueNumber}`,
          bookingRef: row.bookingRef,
        });
      }
    }
    this.hydratedDates.add(operatingDate);
  }

  #runSerialized(fn) {
    const next = this.inFlight.then(() => fn());
    this.inFlight = next.catch(() => {});
    return next;
  }

  async bookOnline(input, opts = {}) {
    return this.#runSerialized(async () => {
      if (this.d1QuotaExhausted) {
        const err = new Error("FREE_PLAN_CAPACITY_LIMIT");
        err.status = 503;
        err.bookingConfirmed = false;
        throw err;
      }

      this.#hydrateFromD1IfNeeded(input.operatingDate);

      // Single atomic DO SQLite transactionSync block
      let txResult;
      try {
        txResult = this.#transactionSyncBook(input, opts.simulateDoFailureBeforeCommit === true);
      } catch (err) {
        // Pre-commit rejection guarantees zero counter mutation and bookingConfirmed=false
        err.bookingConfirmed = false;
        throw err;
      }

      if (opts.simulateResponseTimeoutAfterCommit) {
        throw new Error("GATEWAY_TIMEOUT_AFTER_DO_COMMIT");
      }

      const flush = this.flushOutboxToD1();
      return {
        ...txResult,
        bookingConfirmed: true,
        d1Synced: flush.pendingCount === 0,
        syncState: flush.pendingCount === 0 ? "SYNCED" : "PENDING_D1",
      };
    });
  }

  #transactionSyncBook(input, failInsideTx) {
    const normalizedName = input.patientName.trim().toLowerCase().replace(/\s+/g, " ");
    const idemHash = crypto
      .createHash("sha256")
      .update(`${this.clinicId}|${input.doctorId}|${input.operatingDate}|${input.mobile}|${normalizedName}`)
      .digest("hex");

    const existing = this.sqlite.idempotency.get(idemHash);
    if (existing) {
      return { ...existing, reused: true };
    }

    if (!this.activeDoctors.has(input.doctorId)) {
      throw Object.assign(new Error("DOCTOR_UNAVAILABLE"), { status: 409 });
    }
    const dayOfWeek = new Date(`${input.operatingDate}T00:00:00Z`).getUTCDay();
    if (this.sundayClosed && dayOfWeek === 0) {
      throw Object.assign(new Error("CLINIC_CLOSED_SUNDAY"), { status: 409 });
    }
    const currentTotal = this.sqlite.dailyTotals.get(input.operatingDate) ?? 0;
    if (currentTotal >= this.dailyCapacity) {
      throw Object.assign(new Error("DAILY_CAPACITY_REACHED"), { status: 409 });
    }

    const docCounterKey = `${input.operatingDate}__${input.doctorId}`;
    const nextQueueNumber = (this.sqlite.counters.get(docCounterKey) ?? 0) + 1;
    const appointmentId = `apt_${input.operatingDate}_${input.doctorId}_${nextQueueNumber}`;
    const bookingRef = `CQ-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

    if (failInsideTx) {
      // Simulate rollback: no SQLite tables modified yet
      throw Object.assign(new Error("DO_SQLITE_WRITE_ABORTED"), { status: 500 });
    }

    this.sqlite.seq += 1;
    const row = {
      id: appointmentId,
      clinicId: this.clinicId,
      doctorId: input.doctorId,
      operatingDate: input.operatingDate,
      patientName: input.patientName.trim(),
      mobile: input.mobile,
      queueNumber: nextQueueNumber,
      queueLabel: `Q-${nextQueueNumber}`,
      bookingRef,
      status: "WAITING",
      doSeq: this.sqlite.seq,
      idempotencyKey: idemHash,
    };

    this.sqlite.counters.set(docCounterKey, nextQueueNumber);
    this.sqlite.dailyTotals.set(input.operatingDate, currentTotal + 1);
    this.sqlite.appointments.set(appointmentId, row);
    const ticket = {
      appointmentId,
      queueNumber: nextQueueNumber,
      queueLabel: row.queueLabel,
      bookingRef,
    };
    this.sqlite.idempotency.set(idemHash, ticket);
    this.sqlite.outbox.push({
      opId: `op_${this.sqlite.seq}`,
      doSeq: this.sqlite.seq,
      status: "PENDING",
      attempts: 0,
      lastError: null,
      ops: [
        { type: "UPSERT_APPOINTMENT", row },
        { type: "UPSERT_COUNTER", counterKey: docCounterKey, value: nextQueueNumber },
      ],
    });

    return { ...ticket, reused: false };
  }

  async updateStatus(appointmentId, newStatus) {
    return this.#runSerialized(async () => {
      const existing = this.sqlite.appointments.get(appointmentId);
      if (!existing) throw new Error("APPOINTMENT_NOT_FOUND");
      this.sqlite.seq += 1;
      const updated = { ...existing, status: newStatus, doSeq: this.sqlite.seq };
      this.sqlite.appointments.set(appointmentId, updated);
      this.sqlite.outbox.push({
        opId: `op_${this.sqlite.seq}`,
        doSeq: this.sqlite.seq,
        status: "PENDING",
        attempts: 0,
        lastError: null,
        ops: [{ type: "UPSERT_APPOINTMENT", row: updated }],
      });
      this.flushOutboxToD1();
      return updated;
    });
  }

  flushOutboxToD1(now = Date.now()) {
    const pending = this.sqlite.outbox.filter((item) => item.status === "PENDING");
    for (const entry of pending) {
      try {
        entry.attempts += 1;
        this.d1.applyBatch(entry.ops);
        entry.status = "SYNCED";
        entry.lastError = null;
      } catch (err) {
        entry.lastError = err.message;
        const backoffMs = Math.min(60_000, 2_000 * 2 ** (entry.attempts - 1));
        this.scheduledAlarmAt = now + backoffMs;
        break;
      }
    }
    const remaining = this.sqlite.outbox.filter((item) => item.status === "PENDING").length;
    if (remaining === 0) this.scheduledAlarmAt = null;
    return { pendingCount: remaining };
  }

  onAlarm(now = Date.now()) {
    return this.flushOutboxToD1(now);
  }

  // Per-role read semantics defined in Section 2.2 of the architecture audit
  readPatientTicket(appointmentId, operatingDate, today) {
    if (operatingDate === today) {
      this.#hydrateFromD1IfNeeded(operatingDate);
      const row = this.sqlite.appointments.get(appointmentId);
      if (!row) return null;
      const hasPending = this.sqlite.outbox.some(
        (o) => o.status === "PENDING" && o.ops.some((op) => op.row?.id === appointmentId),
      );
      return { ...row, source: "DO_SQLITE", syncState: hasPending ? "PENDING_D1" : "SYNCED" };
    }
    const row = this.d1.appointments.get(appointmentId) ?? null;
    return row ? { ...row, source: "D1", syncState: "SYNCED" } : null;
  }

  readDoctorQueue(doctorId, operatingDate, today) {
    if (operatingDate === today) {
      this.#hydrateFromD1IfNeeded(operatingDate);
      return [...this.sqlite.appointments.values()]
        .filter((r) => r.operatingDate === operatingDate && r.doctorId === doctorId)
        .sort((a, b) => a.queueNumber - b.queueNumber)
        .map((r) => ({ ...r, source: "DO_SQLITE" }));
    }
    return this.d1
      .queryByDate(this.clinicId, operatingDate)
      .filter((r) => r.doctorId === doctorId)
      .map((r) => ({ ...r, source: "D1" }));
  }

  readReceptionistQueue(operatingDate, today) {
    if (operatingDate === today) {
      this.#hydrateFromD1IfNeeded(operatingDate);
      return [...this.sqlite.appointments.values()]
        .filter((r) => r.operatingDate === operatingDate)
        .sort((a, b) => a.queueNumber - b.queueNumber)
        .map((r) => ({ ...r, source: "DO_SQLITE" }));
    }
    return this.d1.queryByDate(this.clinicId, operatingDate).map((r) => ({ ...r, source: "D1" }));
  }

  closeDailyRegister(operatingDate) {
    const flush = this.flushOutboxToD1();
    if (flush.pendingCount > 0) {
      throw Object.assign(new Error("OUTBOX_PENDING_RECONCILIATION"), {
        status: 503,
        pendingCount: flush.pendingCount,
      });
    }
    const rows = this.d1.queryByDate(this.clinicId, operatingDate);
    this.d1.closures.set(`${this.clinicId}::${operatingDate}`, {
      operatingDate,
      totalAppointments: rows.length,
    });
    return { closed: true, totalAppointments: rows.length, consistencyState: "SYNCHRONISED" };
  }

  readAdminReport(operatingDate) {
    const flush = this.flushOutboxToD1();
    const d1Rows = this.d1.queryByDate(this.clinicId, operatingDate);
    return {
      rows: d1Rows,
      consistencyState: flush.pendingCount === 0 ? "SYNCHRONISED" : "PARTIAL_DO_PENDING",
      pendingOutboxCount: flush.pendingCount,
    };
  }
}

test("pre-commit rejection (capacity, closed day, DO abort, quota breaker) never allocates queue number or confirms", async () => {
  const d1 = new SimulatedD1Projection();
  const room = new SimulatedClinicQueueRoom("clinic-1", d1, { dailyCapacity: 1 });

  const ok = await room.bookOnline({
    doctorId: "DR001",
    operatingDate: "2026-12-18",
    patientName: "Asha Patil",
    mobile: "9876543210",
  });
  assert.equal(ok.bookingConfirmed, true);
  assert.equal(ok.queueNumber, 1);

  // Capacity exceeded
  await assert.rejects(
    () =>
      room.bookOnline({
        doctorId: "DR001",
        operatingDate: "2026-12-18",
        patientName: "Ravi Kumar",
        mobile: "9876543211",
      }),
    (err) => err.message === "DAILY_CAPACITY_REACHED" && err.bookingConfirmed === false,
  );

  // Pre-flight D1 quota circuit breaker
  const room2 = new SimulatedClinicQueueRoom("clinic-2", d1, { dailyCapacity: 10 });
  room2.d1QuotaExhausted = true;
  await assert.rejects(
    () =>
      room2.bookOnline({
        doctorId: "DR001",
        operatingDate: "2026-12-18",
        patientName: "Ravi Kumar",
        mobile: "9876543211",
      }),
    (err) => err.status === 503 && err.message === "FREE_PLAN_CAPACITY_LIMIT" && err.bookingConfirmed === false,
  );
  assert.equal(room2.sqlite.appointments.size, 0);

  // Internal DO SQLite tx failure -> nothing allocated
  room2.d1QuotaExhausted = false;
  await assert.rejects(
    () =>
      room2.bookOnline(
        { doctorId: "DR001", operatingDate: "2026-12-18", patientName: "Ravi Kumar", mobile: "9876543211" },
        { simulateDoFailureBeforeCommit: true },
      ),
    (err) => err.bookingConfirmed === false,
  );
  assert.equal(room2.sqlite.appointments.size, 0);
  assert.equal(room2.sqlite.dailyTotals.get("2026-12-18") ?? 0, 0);
});

test("concurrent duplicate retries and post-commit response timeouts return exact original queue number", async () => {
  const d1 = new SimulatedD1Projection();
  const room = new SimulatedClinicQueueRoom("clinic-1", d1);

  const payload = {
    doctorId: "DR001",
    operatingDate: "2026-12-18",
    patientName: "  Sita   Devi ",
    mobile: "9876500001",
  };

  // Race two concurrent identical online booking calls + 1 whitespace variant
  const [r1, r2, r3] = await Promise.all([
    room.bookOnline(payload),
    room.bookOnline({ ...payload, patientName: "sita devi" }),
    room.bookOnline(payload),
  ]);

  assert.equal(r1.queueNumber, 1);
  assert.equal(r2.queueNumber, 1);
  assert.equal(r3.queueNumber, 1);
  assert.equal(r1.bookingRef, r2.bookingRef);
  assert.equal(r2.reused, true);
  assert.equal(room.sqlite.dailyTotals.get("2026-12-18"), 1);

  // Post-commit response timeout followed by client retry
  await assert.rejects(
    () =>
      room.bookOnline(
        { doctorId: "DR001", operatingDate: "2026-12-18", patientName: "Mohan Rao", mobile: "9876500002" },
        { simulateResponseTimeoutAfterCommit: true },
      ),
    /GATEWAY_TIMEOUT_AFTER_DO_COMMIT/,
  );

  const retried = await room.bookOnline({
    doctorId: "DR001",
    operatingDate: "2026-12-18",
    patientName: "Mohan Rao",
    mobile: "9876500002",
  });
  assert.equal(retried.bookingConfirmed, true);
  assert.equal(retried.reused, true);
  assert.equal(retried.queueNumber, 2);
  assert.equal(room.sqlite.dailyTotals.get("2026-12-18"), 2);
});

test("D1 transient failure schedules backoff alarm, keeps DO authoritative, and recovers cleanly", async () => {
  const d1 = new SimulatedD1Projection();
  const room = new SimulatedClinicQueueRoom("clinic-1", d1);
  const today = "2026-12-18";

  d1.failMode = "TRANSIENT_ERROR";
  const booking = await room.bookOnline({
    doctorId: "DR001",
    operatingDate: today,
    patientName: "Kavita Joshi",
    mobile: "9876500003",
  });

  // DO committed & issued token even though D1 is down; marked PENDING_D1
  assert.equal(booking.bookingConfirmed, true);
  assert.equal(booking.queueNumber, 1);
  assert.equal(booking.d1Synced, false);
  assert.equal(booking.syncState, "PENDING_D1");
  assert.ok(room.scheduledAlarmAt > 0);
  assert.equal(d1.queryByDate("clinic-1", today).length, 0);

  // Role reads during D1 outage: Patient, Doctor, Receptionist read DO authoritative state
  const pTicket = room.readPatientTicket(booking.appointmentId, today, today);
  assert.equal(pTicket.queueNumber, 1);
  assert.equal(pTicket.syncState, "PENDING_D1");
  assert.equal(room.readDoctorQueue("DR001", today, today).length, 1);
  assert.equal(room.readReceptionistQueue(today, today).length, 1);

  // Daily register closure refuses incomplete reconciliation while D1 is unreachable
  assert.throws(() => room.closeDailyRegister(today), /OUTBOX_PENDING_RECONCILIATION/);

  // Admin report flags PARTIAL_DO_PENDING instead of pretending full sync
  const partialReport = room.readAdminReport(today);
  assert.equal(partialReport.consistencyState, "PARTIAL_DO_PENDING");
  assert.equal(partialReport.pendingOutboxCount, 1);

  // D1 recovers and DO alarm runs
  d1.failMode = null;
  const alarmResult = room.onAlarm();
  assert.equal(alarmResult.pendingCount, 0);
  assert.equal(room.scheduledAlarmAt, null);
  assert.equal(d1.queryByDate("clinic-1", today).length, 1);

  const closure = room.closeDailyRegister(today);
  assert.equal(closure.closed, true);
  assert.equal(closure.totalAppointments, 1);
  assert.equal(closure.consistencyState, "SYNCHRONISED");
});

test("partial batch failure and DO eviction recovery preserve monotonic state and counter continuity", async () => {
  const d1 = new SimulatedD1Projection();
  const room = new SimulatedClinicQueueRoom("clinic-1", d1);
  const today = "2026-12-18";

  const b1 = await room.bookOnline({
    doctorId: "DR001",
    operatingDate: today,
    patientName: "Patient One",
    mobile: "9876500010",
  });
  await room.updateStatus(b1.appointmentId, "COMPLETED");

  // Simulate partial batch interruption on second booking
  d1.failMode = "PARTIAL_BATCH";
  const b2 = await room.bookOnline({
    doctorId: "DR001",
    operatingDate: today,
    patientName: "Patient Two",
    mobile: "9876500011",
  });
  assert.equal(b2.queueNumber, 2);
  assert.equal(b2.d1Synced, false);

  // Simulate DO eviction/restart before alarm fires
  room.evictMemory();

  // Next booking after restart hydrates and continues sequentially at Q-3 (never duplicates Q-1/Q-2)
  const b3 = await room.bookOnline({
    doctorId: "DR001",
    operatingDate: today,
    patientName: "Patient Three",
    mobile: "9876500012",
  });
  assert.equal(b3.queueNumber, 3);
  assert.equal(b3.d1Synced, true);

  // Verify D1 now has all 3 rows, with b1 remaining COMPLETED (never regressed)
  const d1Rows = d1.queryByDate("clinic-1", today);
  assert.equal(d1Rows.length, 3);
  assert.equal(d1Rows[0].status, "COMPLETED");
  assert.deepEqual(
    d1Rows.map((r) => r.queueNumber),
    [1, 2, 3],
  );
});

test("Master Licence contract verification across ACTIVE, PAUSED, EXPIRED, NOT_FOUND, and INVALID_REQUEST", async () => {
  const env = {
    CLINIC_PROJECT_ID: "gen-lang-client-0473210133",
    MASTER_LICENSE_API_URL: "https://clinicqueue-license-api.billionscapital369.workers.dev",
  };

  // ACTIVE LIFETIME
  const lifetime = resolveMasterLicenseResult({
    valid: true,
    status: "ACTIVE",
    licenseType: "LIFETIME",
    expiresAt: null,
  });
  assert.equal(lifetime.licensed, true);
  assert.equal(lifetime.status, "ACTIVE");
  assert.equal(lifetime.expiresAt, null);

  // INVALID_REQUEST response handled fail-closed
  const invalidReq = resolveMasterLicenseResult({
    valid: false,
    status: "INVALID_REQUEST",
  });
  assert.equal(invalidReq.licensed, false);
  assert.equal(invalidReq.status, "INVALID_REQUEST");
  assert.equal(invalidReq.code, "LICENSE_NOT_ACTIVE");

  // End-to-end Worker gate check for PAUSED, EXPIRED, NOT_FOUND
  for (const [status, expectedCode] of [
    ["PAUSED", "LICENSE_PAUSED"],
    ["EXPIRED", "LICENSE_EXPIRED"],
    ["NOT_FOUND", "LICENSE_NOT_FOUND"],
  ]) {
    await assert.rejects(
      () =>
        fetchAndVerifyMasterLicense(env, {
          fetchImpl: async () => new Response(JSON.stringify({ valid: false, status }), { status: 200 }),
        }),
      (err) => err instanceof LicenseRejectionError && err.message === expectedCode,
    );
  }
});
