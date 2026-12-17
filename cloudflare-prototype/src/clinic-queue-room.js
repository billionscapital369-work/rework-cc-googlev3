import { randomUUID } from "node:crypto";
import { verifyAccessToken } from "./auth/token-manager.js";
import { D1OutboxConsumer } from "./d1-outbox-consumer.js";
import {
  clinicIssuedCount,
  currentIstDateKey,
  doctorQueueCounterDocumentId,
  formatDoctorQueueLabel,
  isBookableAvailabilityStatus,
  isDoctorScheduledOnDate,
  isSundayDateKey,
  legacyWalkInIdempotencyKey,
  NON_RESCHEDULABLE_STATUSES,
  onlineIdempotencyKey,
  reassignmentIdempotencyKey,
  resolveDoctorDateAvailability,
  sortActiveQueue,
  validateAppointmentReassignment,
  validateOnlineBooking,
  validateWalkInBooking,
  walkInIdempotencyKey
} from "./booking-rules.js";

const VALID_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const VALID_DATE_RE = /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MAX_WS_MESSAGE_BYTES = 4096;
const STAFF_ROLES = new Set(["OWNER", "ADMIN", "DOCTOR", "RECEPTIONIST"]);

/**
 * ClinicQueueRoom — Isolated Phase 2 Durable Object Prototype (1 instance per clinicId).
 *
 * Authoritative owner of:
 *   - Per-doctor sequential queue allocation (`D-<doctorId>-<000>`)
 *   - Clinic-wide daily capacity counters
 *   - Online & walk-in booking idempotency deduplication
 *   - Appointment reassignment with preserved history
 *   - Live queue state transitions (IN_CONSULTATION / WAITING / ABSENT / COMPLETED / CANCELLED)
 *   - Durable SQLite outbox (`do_outbox`) for asynchronous idempotent D1 projection
 *   - Hibernated WebSocket broadcasts (PII-scrubbed for patients, full operational delta for staff)
 */
export class ClinicQueueRoom {
  constructor(ctx, env = {}) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.schemaReady = false;
    this.outboxConsumer = env.OUTBOX_CONSUMER || (env.DB ? new D1OutboxConsumer(env.DB) : null);
    this.maxPendingOutbox = Number(env.MAX_PENDING_OUTBOX || 500);
  }

  ensureSchema() {
    if (this.schemaReady) return;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS do_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        clinic_id TEXT NOT NULL DEFAULT '',
        initialized INTEGER NOT NULL DEFAULT 0,
        next_seq INTEGER NOT NULL DEFAULT 1,
        last_hydrated_at TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS do_clinic_state (
        clinic_id TEXT PRIMARY KEY,
        owner_uid TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        clinic_name TEXT NOT NULL,
        doctor_name TEXT NOT NULL DEFAULT '',
        doctor_specialization TEXT NOT NULL DEFAULT '',
        daily_capacity INTEGER NOT NULL DEFAULT 40,
        sunday_closed INTEGER NOT NULL DEFAULT 1,
        min_advance_inr INTEGER NOT NULL DEFAULT 100,
        active_operating_date TEXT NOT NULL DEFAULT '',
        current_queue_number INTEGER NOT NULL DEFAULT 0,
        current_appointment_id TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS do_memberships (
        uid TEXT PRIMARY KEY,
        is_owner INTEGER NOT NULL DEFAULT 0,
        is_staff INTEGER NOT NULL DEFAULT 0,
        is_doctor INTEGER NOT NULL DEFAULT 0,
        is_receptionist INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS do_doctors (
        doctor_id TEXT PRIMARY KEY,
        uid TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        specialization TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        is_removed INTEGER NOT NULL DEFAULT 0,
        working_days_json TEXT NOT NULL DEFAULT '[1,2,3,4,5,6]',
        current_location_status TEXT NOT NULL DEFAULT 'IN_CLINIC',
        consultation_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
        active_operating_date TEXT NOT NULL DEFAULT '',
        current_queue_number INTEGER NOT NULL DEFAULT 0,
        current_appointment_id TEXT NOT NULL DEFAULT '',
        extended_hours_note TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS do_clinic_availability (
        date_key TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        return_date TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS do_doctor_availability (
        doctor_id TEXT NOT NULL,
        date_key TEXT NOT NULL,
        status TEXT NOT NULL,
        return_date TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (doctor_id, date_key)
      );

      CREATE TABLE IF NOT EXISTS do_queue_counters (
        counter_id TEXT PRIMARY KEY,
        doctor_id TEXT NOT NULL DEFAULT '',
        date_key TEXT NOT NULL,
        last_queue_number INTEGER NOT NULL DEFAULT 0,
        total_issued_count INTEGER NOT NULL DEFAULT 0,
        last_appointment_id TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS do_idempotency (
        idempotency_key TEXT PRIMARY KEY,
        request_type TEXT NOT NULL,
        date_key TEXT NOT NULL,
        doctor_id TEXT NOT NULL DEFAULT '',
        appointment_id TEXT NOT NULL,
        queue_number INTEGER NOT NULL,
        queue_label TEXT NOT NULL DEFAULT '',
        booking_ref TEXT NOT NULL DEFAULT '',
        booked_by_uid TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS do_appointments (
        id TEXT PRIMARY KEY,
        clinic_id TEXT NOT NULL,
        booked_by_uid TEXT NOT NULL,
        doctor_id TEXT NOT NULL DEFAULT '',
        doctor_uid TEXT NOT NULL DEFAULT '',
        doctor_name TEXT NOT NULL DEFAULT '',
        doctor_specialization TEXT NOT NULL DEFAULT '',
        operating_date TEXT NOT NULL,
        queue_number INTEGER NOT NULL,
        queue_label TEXT NOT NULL DEFAULT '',
        booking_ref TEXT NOT NULL,
        booking_source TEXT NOT NULL,
        patient_name TEXT NOT NULL,
        mobile_number TEXT NOT NULL,
        village_or_town TEXT NOT NULL,
        mobile_ownership TEXT NOT NULL,
        queue_status TEXT NOT NULL,
        payment_status TEXT NOT NULL,
        payment_method TEXT NOT NULL,
        advance_amount_inr INTEGER NOT NULL DEFAULT 0,
        paid_amount_inr INTEGER NOT NULL DEFAULT 0,
        refunded_amount_inr INTEGER NOT NULL DEFAULT 0,
        payment_reference TEXT NOT NULL DEFAULT '',
        payment_updated_by_uid TEXT NOT NULL DEFAULT '',
        payment_updated_at TEXT,
        arrived INTEGER NOT NULL DEFAULT 0,
        emergency_priority INTEGER NOT NULL DEFAULT 0,
        absent_return_priority INTEGER NOT NULL DEFAULT 0,
        override_used INTEGER NOT NULL DEFAULT 0,
        override_type TEXT NOT NULL DEFAULT 'NONE',
        override_reason TEXT NOT NULL DEFAULT '',
        override_by_uid TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL,
        reassignment_history_json TEXT NOT NULL DEFAULT '[]',
        called_at TEXT,
        started_at TEXT,
        completed_at TEXT,
        cancelled_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        do_seq INTEGER NOT NULL,
        UNIQUE (operating_date, doctor_id, queue_number)
      );

      CREATE TABLE IF NOT EXISTS do_outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT NOT NULL UNIQUE,
        op_type TEXT NOT NULL,
        do_seq INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        delivered_at TEXT
      );
    `);
    this.schemaReady = true;
  }

  nextDoSeq() {
    const meta = this.sql.exec("SELECT next_seq FROM do_meta WHERE id = 1").one();
    const seq = meta ? Number(meta.next_seq) : 1;
    if (meta) {
      this.sql.exec("UPDATE do_meta SET next_seq = ? WHERE id = 1", seq + 1);
    } else {
      this.sql.exec(
        "INSERT INTO do_meta (id, clinic_id, initialized, next_seq, last_hydrated_at) VALUES (1, '', 1, 2, ?)",
        new Date().toISOString()
      );
    }
    return seq;
  }

  enqueueOutbox(opType, doSeq, payload) {
    const opId = `op_${doSeq}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    this.sql.exec(
      "INSERT INTO do_outbox (op_id, op_type, do_seq, payload_json, attempts, next_retry_at) VALUES (?, ?, ?, ?, 0, '')",
      opId,
      opType,
      doSeq,
      JSON.stringify(payload)
    );
    return opId;
  }

  getPendingOutboxCount() {
    this.ensureSchema();
    const row = this.sql.exec("SELECT COUNT(*) AS cnt FROM do_outbox WHERE delivered_at IS NULL").one();
    return Number(row?.cnt || 0);
  }

  getPendingOutboxEvents() {
    this.ensureSchema();
    return this.sql
      .exec("SELECT seq, op_id, op_type, do_seq, payload_json, attempts, next_retry_at, last_error FROM do_outbox WHERE delivered_at IS NULL ORDER BY seq ASC")
      .toArray()
      .map((row) => ({
        seq: row.seq,
        opId: row.op_id,
        opType: row.op_type,
        doSeq: row.do_seq,
        payload: JSON.parse(row.payload_json),
        attempts: row.attempts,
        nextRetryAt: row.next_retry_at,
        lastError: row.last_error
      }));
  }

  /**
   * Hydrates DO SQLite state from D1 on cold start / eviction recovery.
   * Never overwrites already-initialized DO state unless forceReload=true.
   */
  async hydrateFromD1(d1, clinicId, { forceReload = false } = {}) {
    this.ensureSchema();
    const existingMeta = this.sql.exec("SELECT initialized, clinic_id FROM do_meta WHERE id = 1").one();
    if (!forceReload && existingMeta && existingMeta.initialized === 1 && existingMeta.clinic_id === clinicId) {
      return { hydrated: false, reason: "ALREADY_INITIALIZED" };
    }

    const clinic = await d1.prepare("SELECT * FROM clinics WHERE id = ?").bind(clinicId).first();
    if (!clinic) {
      throw new Error("CLINIC_NOT_FOUND");
    }
    const [memberships, doctors, clinicAvail, doctorAvail, counters, idems, appointments, reassignments] = await Promise.all([
      d1.prepare("SELECT * FROM clinic_memberships WHERE clinic_id = ?").bind(clinicId).all(),
      d1.prepare("SELECT * FROM doctors WHERE clinic_id = ?").bind(clinicId).all(),
      d1.prepare("SELECT * FROM clinic_availability_plans WHERE clinic_id = ?").bind(clinicId).all(),
      d1.prepare("SELECT * FROM doctor_availability_plans WHERE clinic_id = ?").bind(clinicId).all(),
      d1.prepare("SELECT * FROM queue_counters WHERE clinic_id = ?").bind(clinicId).all(),
      d1.prepare("SELECT * FROM booking_idempotency WHERE clinic_id = ?").bind(clinicId).all(),
      d1.prepare("SELECT * FROM appointments WHERE clinic_id = ?").bind(clinicId).all(),
      d1.prepare("SELECT * FROM appointment_reassignments WHERE clinic_id = ? ORDER BY changed_at ASC").bind(clinicId).all()
    ]);

    const reassignByAppt = new Map();
    for (const r of reassignments.results) {
      const list = reassignByAppt.get(r.appointment_id) || [];
      list.push({
        fromDoctorId: r.from_doctor_id,
        fromDoctorName: r.from_doctor_name,
        fromOperatingDate: r.from_operating_date,
        fromQueueNumber: r.from_queue_number,
        fromQueueLabel: r.from_queue_label,
        toDoctorId: r.to_doctor_id,
        toDoctorName: r.to_doctor_name,
        toOperatingDate: r.to_operating_date,
        toQueueNumber: r.to_queue_number,
        toQueueLabel: r.to_queue_label,
        reason: r.reason,
        actorUid: r.actor_uid,
        requestId: r.request_id,
        changedAt: r.changed_at
      });
      reassignByAppt.set(r.appointment_id, list);
    }

    const now = new Date().toISOString();
    this.ctx.storage.transactionSync(() => {
      if (forceReload) {
        this.sql.exec("DELETE FROM do_clinic_state");
        this.sql.exec("DELETE FROM do_memberships");
        this.sql.exec("DELETE FROM do_doctors");
        this.sql.exec("DELETE FROM do_clinic_availability");
        this.sql.exec("DELETE FROM do_doctor_availability");
        this.sql.exec("DELETE FROM do_queue_counters");
        this.sql.exec("DELETE FROM do_idempotency");
        this.sql.exec("DELETE FROM do_appointments");
      }

      this.sql.exec(
        `INSERT OR REPLACE INTO do_clinic_state (
          clinic_id, owner_uid, active, clinic_name, doctor_name, doctor_specialization,
          daily_capacity, sunday_closed, min_advance_inr, active_operating_date,
          current_queue_number, current_appointment_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        clinic.id,
        clinic.owner_uid,
        clinic.active,
        clinic.clinic_name,
        clinic.doctor_name,
        clinic.doctor_specialization,
        clinic.daily_capacity,
        clinic.sunday_closed,
        clinic.min_advance_inr,
        clinic.active_operating_date || "",
        clinic.current_queue_number || 0,
        clinic.current_appointment_id || "",
        clinic.updated_at
      );

      for (const m of memberships.results) {
        this.sql.exec(
          `INSERT OR REPLACE INTO do_memberships (uid, is_owner, is_staff, is_doctor, is_receptionist, active)
           VALUES (?, ?, ?, ?, ?, ?)`,
          m.uid,
          m.is_owner,
          m.is_staff,
          m.is_doctor,
          m.is_receptionist,
          m.active
        );
      }

      for (const doc of doctors.results) {
        this.sql.exec(
          `INSERT OR REPLACE INTO do_doctors (
            doctor_id, uid, name, specialization, active, is_removed, working_days_json,
            current_location_status, consultation_status, active_operating_date,
            current_queue_number, current_appointment_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          doc.doctor_id,
          doc.uid || "",
          doc.name,
          doc.specialization || "",
          doc.active,
          doc.is_removed,
          doc.working_days_json || "[1,2,3,4,5,6]",
          doc.current_location_status || "IN_CLINIC",
          doc.consultation_status || "NOT_STARTED",
          doc.active_operating_date || "",
          doc.current_queue_number || 0,
          doc.current_appointment_id || "",
          doc.updated_at
        );
      }

      for (const ca of clinicAvail.results) {
        this.sql.exec(
          "INSERT OR REPLACE INTO do_clinic_availability (date_key, status, return_date, note) VALUES (?, ?, ?, ?)",
          ca.date_key,
          ca.status,
          ca.return_date || "",
          ca.note || ""
        );
      }

      for (const da of doctorAvail.results) {
        this.sql.exec(
          "INSERT OR REPLACE INTO do_doctor_availability (doctor_id, date_key, status, return_date, note) VALUES (?, ?, ?, ?, ?)",
          da.doctor_id,
          da.date_key,
          da.status,
          da.return_date || "",
          da.note || ""
        );
      }

      for (const c of counters.results) {
        this.sql.exec(
          `INSERT OR REPLACE INTO do_queue_counters (
            counter_id, doctor_id, date_key, last_queue_number, total_issued_count, last_appointment_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          c.counter_id,
          c.doctor_id || "",
          c.date_key,
          c.last_queue_number || 0,
          c.total_issued_count || 0,
          c.last_appointment_id || "",
          c.updated_at
        );
      }

      for (const i of idems.results) {
        this.sql.exec(
          `INSERT OR REPLACE INTO do_idempotency (
            idempotency_key, request_type, date_key, doctor_id, appointment_id,
            queue_number, queue_label, booking_ref, booked_by_uid, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          i.idempotency_key,
          i.request_type,
          i.date_key,
          i.doctor_id || "",
          i.appointment_id,
          i.queue_number,
          i.queue_label || "",
          i.booking_ref || "",
          i.booked_by_uid,
          i.created_at
        );
      }

      let maxDoSeq = 0;
      for (const a of appointments.results) {
        if (Number(a.do_seq || 0) > maxDoSeq) maxDoSeq = Number(a.do_seq || 0);
        const history = reassignByAppt.get(a.id) || [];
        this.sql.exec(
          `INSERT OR REPLACE INTO do_appointments (
            id, clinic_id, booked_by_uid, doctor_id, doctor_uid, doctor_name, doctor_specialization,
            operating_date, queue_number, queue_label, booking_ref, booking_source,
            patient_name, mobile_number, village_or_town, mobile_ownership,
            queue_status, payment_status, payment_method, advance_amount_inr, paid_amount_inr, refunded_amount_inr,
            payment_reference, payment_updated_by_uid, payment_updated_at,
            arrived, emergency_priority, absent_return_priority,
            override_used, override_type, override_reason, override_by_uid,
            idempotency_key, reassignment_history_json, called_at, started_at, completed_at, cancelled_at,
            created_at, updated_at, do_seq
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          a.id,
          a.clinic_id,
          a.booked_by_uid,
          a.doctor_id || "",
          a.doctor_uid || "",
          a.doctor_name || "",
          a.doctor_specialization || "",
          a.operating_date,
          a.queue_number,
          a.queue_label || "",
          a.booking_ref,
          a.booking_source,
          a.patient_name,
          a.mobile_number,
          a.village_or_town,
          a.mobile_ownership,
          a.queue_status,
          a.payment_status,
          a.payment_method,
          a.advance_amount_inr || 0,
          a.paid_amount_inr || 0,
          a.refunded_amount_inr || 0,
          a.payment_reference || "",
          a.payment_updated_by_uid || "",
          a.payment_updated_at || null,
          a.arrived || 0,
          a.emergency_priority || 0,
          a.absent_return_priority || 0,
          a.override_used || 0,
          a.override_type || "NONE",
          a.override_reason || "",
          a.override_by_uid || "",
          a.idempotency_key,
          JSON.stringify(history),
          a.called_at || null,
          a.started_at || null,
          a.completed_at || null,
          a.cancelled_at || null,
          a.created_at,
          a.updated_at,
          a.do_seq || 0
        );
      }

      this.sql.exec(
        "INSERT OR REPLACE INTO do_meta (id, clinic_id, initialized, next_seq, last_hydrated_at) VALUES (1, ?, 1, ?, ?)",
        clinicId,
        maxDoSeq + 1,
        now
      );
    });

    return { hydrated: true, clinicId, hydratedAppointments: appointments.results.length };
  }

  getTransactionalDoctor(doctorId, clinic) {
    const doc = this.sql.exec("SELECT * FROM do_doctors WHERE doctor_id = ?", doctorId).one();
    if (doc) return doc;
    if (doctorId === "legacy-primary" && clinic?.doctor_name) {
      return {
        doctor_id: "legacy-primary",
        uid: "",
        name: clinic.doctor_name,
        specialization: clinic.doctor_specialization || "",
        active: 1,
        is_removed: 0,
        working_days_json: "[0,1,2,3,4,5,6]",
        current_location_status: "IN_CLINIC"
      };
    }
    return null;
  }

  resolveMemberRole(clinic, actorUid) {
    if (!actorUid) return null;
    if (clinic && clinic.owner_uid === actorUid) return "OWNER";
    const membership = this.sql
      .exec("SELECT is_owner, is_staff, is_doctor, is_receptionist, active FROM do_memberships WHERE uid = ?", actorUid)
      .one();
    if (membership && membership.active === 1) {
      if (membership.is_owner === 1) return "OWNER";
      if (membership.is_receptionist === 1) return "RECEPTIONIST";
      if (membership.is_doctor === 1) return "DOCTOR";
      if (membership.is_staff === 1) return "STAFF";
    }
    const doctorMatch = this.sql
      .exec("SELECT doctor_id FROM do_doctors WHERE uid = ? AND active = 1 AND is_removed = 0", actorUid)
      .one();
    if (doctorMatch) return "DOCTOR";
    return null;
  }

  requireReceptionistOrOwner(clinic, actorUid) {
    if (!actorUid) throw new Error("UNAUTHENTICATED");
    if (clinic.owner_uid === actorUid) return "OWNER";
    const membership = this.sql
      .exec("SELECT is_owner, is_receptionist, active FROM do_memberships WHERE uid = ?", actorUid)
      .one();
    if (membership && membership.active === 1 && (membership.is_owner === 1 || membership.is_receptionist === 1)) {
      return membership.is_owner === 1 ? "OWNER" : "RECEPTIONIST";
    }
    throw new Error("FORBIDDEN");
  }

  requireDoctorOrReceptionistOrOwner(clinic, doctor, actorUid) {
    if (!actorUid) throw new Error("UNAUTHENTICATED");
    if (clinic.owner_uid === actorUid) return "OWNER";
    const membership = this.sql
      .exec("SELECT is_owner, is_receptionist, is_doctor, active FROM do_memberships WHERE uid = ?", actorUid)
      .one();
    if (membership && membership.active === 1 && (membership.is_owner === 1 || membership.is_receptionist === 1)) {
      return membership.is_owner === 1 ? "OWNER" : "RECEPTIONIST";
    }
    if (doctor && doctor.uid && doctor.uid === actorUid && doctor.active === 1 && doctor.is_removed === 0) {
      return "DOCTOR";
    }
    if (membership && membership.active === 1 && membership.is_doctor === 1 && doctor && !doctor.uid) {
      return "DOCTOR";
    }
    throw new Error("FORBIDDEN");
  }

  assertOutboxHealthy() {
    if (this.getPendingOutboxCount() >= this.maxPendingOutbox) {
      throw new Error("OUTBOX_BACKPRESSURE_RETRY_LATER");
    }
  }

  async ensureHydrated(clinicId) {
    this.ensureSchema();
    if (!clinicId || !this.env?.DB) return;
    const meta = this.sql.exec("SELECT initialized, clinic_id FROM do_meta WHERE id = 1").one();
    if (!meta || meta.initialized !== 1 || meta.clinic_id !== clinicId) {
      await this.hydrateFromD1(this.env.DB, clinicId);
    }
  }

  async bookOnline(identity, input, options = {}) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    const booking = validateOnlineBooking(input);
    await this.ensureHydrated(booking.clinicId);
    const todayKey = options.todayKey || currentIstDateKey();
    const now = options.nowIso || new Date().toISOString();
    const idemKey = onlineIdempotencyKey(booking.clinicId, booking);

    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", booking.clinicId).one();
        if (!clinic) throw new Error("CLINIC_NOT_FOUND");
        if (clinic.active !== 1) throw new Error("CLINIC_UNAVAILABLE");

        const doctor = this.getTransactionalDoctor(booking.doctorId, clinic);
        if (!doctor || doctor.active !== 1 || doctor.is_removed === 1) {
          throw new Error("DOCTOR_UNAVAILABLE");
        }
        if (!isDoctorScheduledOnDate(doctor, booking.operatingDate)) {
          throw new Error("DOCTOR_NOT_SCHEDULED");
        }

        const existingIdem = this.sql
          .exec("SELECT * FROM do_idempotency WHERE idempotency_key = ?", idemKey)
          .one();
        if (existingIdem) {
          const prior = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", existingIdem.appointment_id).one();
          if (!prior) throw new Error("IDEMPOTENCY_RECORD_INCOMPLETE");
          return {
            bookingConfirmed: true,
            appointmentId: prior.id,
            queueNumber: prior.queue_number,
            queueLabel: prior.queue_label || formatDoctorQueueLabel(prior.queue_number, prior.doctor_id),
            bookingRef: prior.booking_ref,
            doctorId: prior.doctor_id,
            doctorName: prior.doctor_name,
            doctorSpecialization: prior.doctor_specialization,
            operatingDate: prior.operating_date,
            reused: true
          };
        }

        this.assertOutboxHealthy();

        const clinicAvailability = this.sql
          .exec("SELECT * FROM do_clinic_availability WHERE date_key = ?", booking.operatingDate)
          .one();
        const doctorAvailability = this.sql
          .exec(
            "SELECT * FROM do_doctor_availability WHERE doctor_id = ? AND date_key = ?",
            booking.doctorId,
            booking.operatingDate
          )
          .one();
        const resolved = resolveDoctorDateAvailability({
          clinic,
          doctor,
          doctorAvailability,
          clinicAvailability,
          operatingDate: booking.operatingDate,
          todayKey
        });
        if (!resolved.bookable) {
          if (resolved.status === "HOSPITAL_CLOSED" && clinic.sunday_closed === 1 && isSundayDateKey(booking.operatingDate)) {
            throw new Error("CLINIC_CLOSED_SUNDAY");
          }
          throw new Error("DATE_UNAVAILABLE");
        }

        const capacityCounterId = booking.operatingDate;
        const doctorCounterId = doctorQueueCounterDocumentId(booking.operatingDate, booking.doctorId);
        const legacyCounter = this.sql.exec("SELECT * FROM do_queue_counters WHERE counter_id = ?", capacityCounterId).one();
        const doctorCounter = this.sql.exec("SELECT * FROM do_queue_counters WHERE counter_id = ?", doctorCounterId).one();

        const clinicLegacyQueue =
          clinic.active_operating_date === booking.operatingDate ? Number(clinic.current_queue_number || 0) : 0;
        const issuedCount = clinicIssuedCount(legacyCounter, clinicLegacyQueue);
        if (issuedCount >= Number(clinic.daily_capacity || 0)) {
          throw new Error("DAILY_CAPACITY_FULL");
        }

        const nextQueue = Number(doctorCounter?.last_queue_number || 0) + 1;
        const queueLabel = formatDoctorQueueLabel(nextQueue, doctor.doctor_id);
        const appointmentId = options.appointmentId || randomUUID().replace(/-/g, "");
        const bookingRef = options.bookingRef || `CQ-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
        const doSeq = this.nextDoSeq();

        const appointmentRow = {
          id: appointmentId,
          clinic_id: booking.clinicId,
          booked_by_uid: identity.uid,
          doctor_id: doctor.doctor_id,
          doctor_uid: doctor.uid || "",
          doctor_name: doctor.name,
          doctor_specialization: doctor.specialization || "",
          operating_date: booking.operatingDate,
          queue_number: nextQueue,
          queue_label: queueLabel,
          booking_ref: bookingRef,
          booking_source: "ONLINE",
          patient_name: booking.patientName,
          mobile_number: booking.mobileNumber,
          village_or_town: booking.villageOrTown,
          mobile_ownership: booking.mobileOwnership,
          queue_status: "WAITING",
          payment_status: "PENDING",
          payment_method: "NONE",
          advance_amount_inr: Number(clinic.min_advance_inr || 0),
          paid_amount_inr: 0,
          refunded_amount_inr: 0,
          payment_reference: "",
          payment_updated_by_uid: "",
          payment_updated_at: null,
          arrived: 0,
          emergency_priority: 0,
          absent_return_priority: 0,
          override_used: 0,
          override_type: "NONE",
          override_reason: "",
          override_by_uid: "",
          idempotency_key: idemKey,
          created_at: now,
          updated_at: now,
          do_seq: doSeq
        };

        this.sql.exec(
          `INSERT INTO do_appointments (
            id, clinic_id, booked_by_uid, doctor_id, doctor_uid, doctor_name, doctor_specialization,
            operating_date, queue_number, queue_label, booking_ref, booking_source,
            patient_name, mobile_number, village_or_town, mobile_ownership,
            queue_status, payment_status, payment_method, advance_amount_inr, paid_amount_inr, refunded_amount_inr,
            arrived, emergency_priority, absent_return_priority,
            override_used, override_type, override_reason, override_by_uid,
            idempotency_key, reassignment_history_json, created_at, updated_at, do_seq
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`,
          appointmentRow.id,
          appointmentRow.clinic_id,
          appointmentRow.booked_by_uid,
          appointmentRow.doctor_id,
          appointmentRow.doctor_uid,
          appointmentRow.doctor_name,
          appointmentRow.doctor_specialization,
          appointmentRow.operating_date,
          appointmentRow.queue_number,
          appointmentRow.queue_label,
          appointmentRow.booking_ref,
          appointmentRow.booking_source,
          appointmentRow.patient_name,
          appointmentRow.mobile_number,
          appointmentRow.village_or_town,
          appointmentRow.mobile_ownership,
          appointmentRow.queue_status,
          appointmentRow.payment_status,
          appointmentRow.payment_method,
          appointmentRow.advance_amount_inr,
          appointmentRow.paid_amount_inr,
          appointmentRow.refunded_amount_inr,
          appointmentRow.arrived,
          appointmentRow.emergency_priority,
          appointmentRow.absent_return_priority,
          appointmentRow.override_used,
          appointmentRow.override_type,
          appointmentRow.override_reason,
          appointmentRow.override_by_uid,
          appointmentRow.idempotency_key,
          appointmentRow.created_at,
          appointmentRow.updated_at,
          appointmentRow.do_seq
        );

        const nextDoctorCounter = {
          counter_id: doctorCounterId,
          clinic_id: booking.clinicId,
          doctor_id: doctor.doctor_id,
          date_key: booking.operatingDate,
          last_queue_number: nextQueue,
          total_issued_count: Number(doctorCounter?.total_issued_count || 0) + 1,
          last_appointment_id: appointmentId,
          updated_at: now
        };
        const nextCapacityCounter = {
          counter_id: capacityCounterId,
          clinic_id: booking.clinicId,
          doctor_id: "",
          date_key: booking.operatingDate,
          last_queue_number: Number(legacyCounter?.last_queue_number || 0),
          total_issued_count: issuedCount + 1,
          last_appointment_id: legacyCounter?.last_appointment_id || "",
          updated_at: now
        };

        for (const c of [nextDoctorCounter, nextCapacityCounter]) {
          this.sql.exec(
            `INSERT OR REPLACE INTO do_queue_counters (
              counter_id, doctor_id, date_key, last_queue_number, total_issued_count, last_appointment_id, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            c.counter_id,
            c.doctor_id,
            c.date_key,
            c.last_queue_number,
            c.total_issued_count,
            c.last_appointment_id,
            c.updated_at
          );
        }

        const idemRow = {
          clinic_id: booking.clinicId,
          idempotency_key: idemKey,
          request_type: "ONLINE",
          date_key: booking.operatingDate,
          doctor_id: doctor.doctor_id,
          appointment_id: appointmentId,
          queue_number: nextQueue,
          queue_label: queueLabel,
          booking_ref: bookingRef,
          booked_by_uid: identity.uid,
          created_at: now
        };
        this.sql.exec(
          `INSERT INTO do_idempotency (
            idempotency_key, request_type, date_key, doctor_id, appointment_id,
            queue_number, queue_label, booking_ref, booked_by_uid, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          idemRow.idempotency_key,
          idemRow.request_type,
          idemRow.date_key,
          idemRow.doctor_id,
          idemRow.appointment_id,
          idemRow.queue_number,
          idemRow.queue_label,
          idemRow.booking_ref,
          idemRow.booked_by_uid,
          idemRow.created_at
        );

        if (options.simulatePreCommitFailure) {
          throw new Error("SIMULATED_DO_SQLITE_PRECOMMIT_FAILURE");
        }

        this.enqueueOutbox("BOOKING_CREATED", doSeq, {
          clinicId: booking.clinicId,
          appointment: appointmentRow,
          counters: [nextDoctorCounter, nextCapacityCounter],
          idempotency: idemRow,
          auditLog: null
        });

        return {
          bookingConfirmed: true,
          appointmentId,
          queueNumber: nextQueue,
          queueLabel,
          bookingRef,
          doctorId: doctor.doctor_id,
          doctorName: doctor.name,
          doctorSpecialization: doctor.specialization || "",
          operatingDate: booking.operatingDate,
          reused: false
        };
      });
    } catch (error) {
      return {
        bookingConfirmed: false,
        reused: false,
        error: error.message || "BOOKING_FAILED"
      };
    }

    if (!result.reused) {
      await this.flushOutboxBestEffort();
      this.broadcastQueueUpdate(booking.clinicId, booking.operatingDate, booking.doctorId, "BOOKING_CREATED", {
        appointmentId: result.appointmentId,
        queueNumber: result.queueNumber,
        queueLabel: result.queueLabel
      });
    }
    return result;
  }

  async bookWalkIn(identity, input, options = {}) {
    this.ensureSchema();
    const booking = validateWalkInBooking(input);
    await this.ensureHydrated(booking.clinicId);
    const now = options.nowIso || new Date().toISOString();
    const onlineKey = onlineIdempotencyKey(booking.clinicId, booking);
    const idemKey = walkInIdempotencyKey(booking);
    const legacyKey = legacyWalkInIdempotencyKey(booking);

    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", booking.clinicId).one();
        if (!clinic) throw new Error("CLINIC_NOT_FOUND");
        if (clinic.active !== 1) throw new Error("CLINIC_UNAVAILABLE");
        const actorRole = this.requireReceptionistOrOwner(clinic, identity.uid);

        const doctor = this.getTransactionalDoctor(booking.doctorId, clinic);
        if (!doctor || doctor.active !== 1 || doctor.is_removed === 1) {
          throw new Error("DOCTOR_UNAVAILABLE");
        }
        if (!isDoctorScheduledOnDate(doctor, booking.operatingDate)) {
          throw new Error("DOCTOR_NOT_SCHEDULED");
        }

        const existingIdem =
          this.sql.exec("SELECT * FROM do_idempotency WHERE idempotency_key = ?", onlineKey).one() ||
          this.sql.exec("SELECT * FROM do_idempotency WHERE idempotency_key = ?", idemKey).one() ||
          this.sql.exec("SELECT * FROM do_idempotency WHERE idempotency_key = ?", legacyKey).one();

        if (existingIdem) {
          const prior = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", existingIdem.appointment_id).one();
          if (!prior) throw new Error("IDEMPOTENCY_RECORD_INCOMPLETE");
          return {
            bookingConfirmed: true,
            appointmentId: prior.id,
            queueNumber: prior.queue_number,
            queueLabel: prior.queue_label || formatDoctorQueueLabel(prior.queue_number, prior.doctor_id),
            bookingRef: prior.booking_ref,
            doctorId: prior.doctor_id,
            doctorName: prior.doctor_name,
            doctorSpecialization: prior.doctor_specialization,
            operatingDate: prior.operating_date,
            bookingSource: prior.booking_source,
            queueStatus: prior.queue_status,
            paymentStatus: prior.payment_status,
            paymentMethod: prior.payment_method,
            paidAmountInr: prior.paid_amount_inr,
            arrived: prior.arrived === 1,
            overrideUsed: prior.override_used === 1,
            overrideType: prior.override_type,
            overrideReason: prior.override_reason,
            overrideByUid: prior.override_by_uid,
            reused: true
          };
        }

        this.assertOutboxHealthy();

        const clinicAvailability = this.sql
          .exec("SELECT * FROM do_clinic_availability WHERE date_key = ?", booking.operatingDate)
          .one();
        const doctorAvailability = this.sql
          .exec(
            "SELECT * FROM do_doctor_availability WHERE doctor_id = ? AND date_key = ?",
            booking.doctorId,
            booking.operatingDate
          )
          .one();
        const effectiveStatus = doctorAvailability?.status || clinicAvailability?.status || null;

        const capacityCounterId = booking.operatingDate;
        const doctorCounterId = doctorQueueCounterDocumentId(booking.operatingDate, booking.doctorId);
        const legacyCounter = this.sql.exec("SELECT * FROM do_queue_counters WHERE counter_id = ?", capacityCounterId).one();
        const doctorCounter = this.sql.exec("SELECT * FROM do_queue_counters WHERE counter_id = ?", doctorCounterId).one();
        const clinicQueue =
          clinic.active_operating_date === booking.operatingDate ? Number(clinic.current_queue_number || 0) : 0;
        const issued = clinicIssuedCount(legacyCounter, clinicQueue);

        const requiredOverride = ["OUT_OF_TOWN", "ON_LEAVE", "UNAVAILABLE", "TEMPORARILY_UNAVAILABLE"].includes(
          effectiveStatus
        )
          ? "OUT_OF_TOWN_EXCEPTION"
          : effectiveStatus === "HOSPITAL_CLOSED"
            ? "SUNDAY_HOLIDAY"
            : clinic.sunday_closed === 1 &&
                isSundayDateKey(booking.operatingDate) &&
                !isBookableAvailabilityStatus(effectiveStatus)
              ? "SUNDAY_HOLIDAY"
              : issued >= Number(clinic.daily_capacity || 0)
                ? "WEEKDAY_CAPACITY"
                : "NONE";

        if (booking.overrideType !== requiredOverride) {
          throw new Error(requiredOverride === "NONE" ? "UNNECESSARY_OVERRIDE" : "WALK_IN_OVERRIDE_REQUIRED");
        }

        const nextQueue = Number(doctorCounter?.last_queue_number || 0) + 1;
        const queueLabel = formatDoctorQueueLabel(nextQueue, doctor.doctor_id);
        const appointmentId = options.appointmentId || randomUUID().replace(/-/g, "");
        const bookingRef = options.bookingRef || `CQ-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
        const doSeq = this.nextDoSeq();

        const appointmentRow = {
          id: appointmentId,
          clinic_id: booking.clinicId,
          booked_by_uid: identity.uid,
          doctor_id: doctor.doctor_id,
          doctor_uid: doctor.uid || "",
          doctor_name: doctor.name,
          doctor_specialization: doctor.specialization || "",
          operating_date: booking.operatingDate,
          queue_number: nextQueue,
          queue_label: queueLabel,
          booking_ref: bookingRef,
          booking_source: "WALK_IN",
          patient_name: booking.patientName,
          mobile_number: booking.mobileNumber,
          village_or_town: booking.villageOrTown,
          mobile_ownership: booking.mobileOwnership,
          queue_status: "WAITING",
          payment_status: booking.paymentVerifiedNow ? "VERIFIED" : "PENDING",
          payment_method: booking.paymentVerifiedNow ? booking.paymentMethod : "NONE",
          advance_amount_inr: Number(clinic.min_advance_inr || 0),
          paid_amount_inr: booking.paymentVerifiedNow ? booking.paidAmountInr : 0,
          refunded_amount_inr: 0,
          payment_reference: "",
          payment_updated_by_uid: booking.paymentVerifiedNow ? identity.uid : "",
          payment_updated_at: booking.paymentVerifiedNow ? now : null,
          arrived: 1,
          emergency_priority: 0,
          absent_return_priority: 0,
          override_used: requiredOverride !== "NONE" ? 1 : 0,
          override_type: requiredOverride,
          override_reason: requiredOverride === "NONE" ? "" : booking.overrideReason,
          override_by_uid: requiredOverride === "NONE" ? "" : identity.uid,
          idempotency_key: idemKey,
          created_at: now,
          updated_at: now,
          do_seq: doSeq
        };

        this.sql.exec(
          `INSERT INTO do_appointments (
            id, clinic_id, booked_by_uid, doctor_id, doctor_uid, doctor_name, doctor_specialization,
            operating_date, queue_number, queue_label, booking_ref, booking_source,
            patient_name, mobile_number, village_or_town, mobile_ownership,
            queue_status, payment_status, payment_method, advance_amount_inr, paid_amount_inr, refunded_amount_inr,
            payment_updated_by_uid, payment_updated_at,
            arrived, emergency_priority, absent_return_priority,
            override_used, override_type, override_reason, override_by_uid,
            idempotency_key, reassignment_history_json, created_at, updated_at, do_seq
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`,
          appointmentRow.id,
          appointmentRow.clinic_id,
          appointmentRow.booked_by_uid,
          appointmentRow.doctor_id,
          appointmentRow.doctor_uid,
          appointmentRow.doctor_name,
          appointmentRow.doctor_specialization,
          appointmentRow.operating_date,
          appointmentRow.queue_number,
          appointmentRow.queue_label,
          appointmentRow.booking_ref,
          appointmentRow.booking_source,
          appointmentRow.patient_name,
          appointmentRow.mobile_number,
          appointmentRow.village_or_town,
          appointmentRow.mobile_ownership,
          appointmentRow.queue_status,
          appointmentRow.payment_status,
          appointmentRow.payment_method,
          appointmentRow.advance_amount_inr,
          appointmentRow.paid_amount_inr,
          appointmentRow.refunded_amount_inr,
          appointmentRow.payment_updated_by_uid,
          appointmentRow.payment_updated_at,
          appointmentRow.arrived,
          appointmentRow.emergency_priority,
          appointmentRow.absent_return_priority,
          appointmentRow.override_used,
          appointmentRow.override_type,
          appointmentRow.override_reason,
          appointmentRow.override_by_uid,
          appointmentRow.idempotency_key,
          appointmentRow.created_at,
          appointmentRow.updated_at,
          appointmentRow.do_seq
        );

        const nextDoctorCounter = {
          counter_id: doctorCounterId,
          clinic_id: booking.clinicId,
          doctor_id: doctor.doctor_id,
          date_key: booking.operatingDate,
          last_queue_number: nextQueue,
          total_issued_count: Number(doctorCounter?.total_issued_count || 0) + 1,
          last_appointment_id: appointmentId,
          updated_at: now
        };
        const nextCapacityCounter = {
          counter_id: capacityCounterId,
          clinic_id: booking.clinicId,
          doctor_id: "",
          date_key: booking.operatingDate,
          last_queue_number: Number(legacyCounter?.last_queue_number || 0),
          total_issued_count: issued + 1,
          last_appointment_id: legacyCounter?.last_appointment_id || "",
          updated_at: now
        };
        for (const c of [nextDoctorCounter, nextCapacityCounter]) {
          this.sql.exec(
            `INSERT OR REPLACE INTO do_queue_counters (
              counter_id, doctor_id, date_key, last_queue_number, total_issued_count, last_appointment_id, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            c.counter_id,
            c.doctor_id,
            c.date_key,
            c.last_queue_number,
            c.total_issued_count,
            c.last_appointment_id,
            c.updated_at
          );
        }

        const idemRow = {
          clinic_id: booking.clinicId,
          idempotency_key: idemKey,
          request_type: "WALK_IN",
          date_key: booking.operatingDate,
          doctor_id: doctor.doctor_id,
          appointment_id: appointmentId,
          queue_number: nextQueue,
          queue_label: queueLabel,
          booking_ref: bookingRef,
          booked_by_uid: identity.uid,
          created_at: now
        };
        this.sql.exec(
          `INSERT INTO do_idempotency (
            idempotency_key, request_type, date_key, doctor_id, appointment_id,
            queue_number, queue_label, booking_ref, booked_by_uid, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          idemRow.idempotency_key,
          idemRow.request_type,
          idemRow.date_key,
          idemRow.doctor_id,
          idemRow.appointment_id,
          idemRow.queue_number,
          idemRow.queue_label,
          idemRow.booking_ref,
          idemRow.booked_by_uid,
          idemRow.created_at
        );

        let auditLog = null;
        if (requiredOverride !== "NONE" || booking.paymentVerifiedNow) {
          const detailParts = [];
          if (requiredOverride !== "NONE") {
            detailParts.push(`OVERRIDE_WALK_IN ${requiredOverride}: ${booking.overrideReason}`);
          }
          if (booking.paymentVerifiedNow) {
            detailParts.push(`PAYMENT_VERIFIED ${booking.paymentMethod} INR ${booking.paidAmountInr}`);
          }
          auditLog = {
            clinic_id: booking.clinicId,
            id: randomUUID().replace(/-/g, ""),
            actor_uid: identity.uid,
            actor_role: actorRole,
            action: booking.paymentVerifiedNow ? "REGISTER_WALK_IN_AND_VERIFY_PAYMENT" : "OVERRIDE_WALK_IN",
            target_id: appointmentId,
            details: detailParts.join("; "),
            created_at: now
          };
        }

        if (options.simulatePreCommitFailure) {
          throw new Error("SIMULATED_DO_SQLITE_PRECOMMIT_FAILURE");
        }

        this.enqueueOutbox("BOOKING_CREATED", doSeq, {
          clinicId: booking.clinicId,
          appointment: appointmentRow,
          counters: [nextDoctorCounter, nextCapacityCounter],
          idempotency: idemRow,
          auditLog
        });

        return {
          bookingConfirmed: true,
          appointmentId,
          queueNumber: nextQueue,
          queueLabel,
          bookingRef,
          doctorId: doctor.doctor_id,
          doctorName: doctor.name,
          doctorSpecialization: doctor.specialization || "",
          operatingDate: booking.operatingDate,
          bookingSource: "WALK_IN",
          queueStatus: "WAITING",
          paymentStatus: appointmentRow.payment_status,
          paymentMethod: appointmentRow.payment_method,
          paidAmountInr: appointmentRow.paid_amount_inr,
          arrived: true,
          overrideUsed: requiredOverride !== "NONE",
          overrideType: requiredOverride,
          overrideReason: appointmentRow.override_reason,
          overrideByUid: appointmentRow.override_by_uid,
          reused: false
        };
      });
    } catch (error) {
      return {
        bookingConfirmed: false,
        reused: false,
        error: error.message || "WALK_IN_BOOKING_FAILED"
      };
    }

    if (!result.reused) {
      await this.flushOutboxBestEffort();
      this.broadcastQueueUpdate(booking.clinicId, booking.operatingDate, booking.doctorId, "BOOKING_CREATED", {
        appointmentId: result.appointmentId,
        queueNumber: result.queueNumber,
        queueLabel: result.queueLabel
      });
    }
    return result;
  }

  async reassignAppointment(identity, clinicId, input, options = {}) {
    this.ensureSchema();
    const request = validateAppointmentReassignment(input);
    await this.ensureHydrated(clinicId);
    const todayKey = options.todayKey || currentIstDateKey();
    const now = options.nowIso || new Date().toISOString();
    const idemKey = reassignmentIdempotencyKey(clinicId, request.requestId);

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      if (clinic.active !== 1) throw new Error("CLINIC_UNAVAILABLE");
      const actorRole = this.requireReceptionistOrOwner(clinic, identity.uid);

      const existingIdem = this.sql.exec("SELECT * FROM do_idempotency WHERE idempotency_key = ?", idemKey).one();
      if (existingIdem) {
        const prior = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", request.appointmentId).one();
        if (
          !prior ||
          existingIdem.appointment_id !== request.appointmentId ||
          existingIdem.doctor_id !== request.doctorId ||
          existingIdem.date_key !== request.operatingDate
        ) {
          throw new Error("IDEMPOTENCY_CONFLICT");
        }
        return {
          appointmentId: request.appointmentId,
          queueNumber: existingIdem.queue_number,
          queueLabel: existingIdem.queue_label,
          doctorId: existingIdem.doctor_id,
          doctorName: prior.doctor_name,
          operatingDate: existingIdem.date_key,
          reused: true
        };
      }

      this.assertOutboxHealthy();

      const appointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", request.appointmentId).one();
      if (!appointment || appointment.clinic_id !== clinicId) throw new Error("APPOINTMENT_NOT_FOUND");
      if (!appointment.doctor_id) throw new Error("APPOINTMENT_UNASSIGNED");
      if (NON_RESCHEDULABLE_STATUSES.has(appointment.queue_status)) {
        throw new Error("APPOINTMENT_NOT_RESCHEDULABLE");
      }

      const doctor = this.getTransactionalDoctor(request.doctorId, clinic);
      if (!doctor || doctor.active !== 1 || doctor.is_removed === 1) throw new Error("DOCTOR_UNAVAILABLE");
      if (!isDoctorScheduledOnDate(doctor, request.operatingDate)) throw new Error("DOCTOR_NOT_SCHEDULED");

      const clinicAvailability = this.sql
        .exec("SELECT * FROM do_clinic_availability WHERE date_key = ?", request.operatingDate)
        .one();
      const doctorAvailability = this.sql
        .exec(
          "SELECT * FROM do_doctor_availability WHERE doctor_id = ? AND date_key = ?",
          request.doctorId,
          request.operatingDate
        )
        .one();
      const resolved = resolveDoctorDateAvailability({
        clinic,
        doctor,
        doctorAvailability,
        clinicAvailability,
        operatingDate: request.operatingDate,
        todayKey
      });
      if (!resolved.bookable) {
        if (resolved.status === "HOSPITAL_CLOSED" && clinic.sunday_closed === 1 && isSundayDateKey(request.operatingDate)) {
          throw new Error("CLINIC_CLOSED_SUNDAY");
        }
        throw new Error("DATE_UNAVAILABLE");
      }

      const sameOperatingDate = appointment.operating_date === request.operatingDate;
      if (sameOperatingDate && appointment.doctor_id === request.doctorId) {
        throw new Error("APPOINTMENT_ALREADY_IN_DESTINATION_QUEUE");
      }

      const capacityCounterId = request.operatingDate;
      const capacityCounter = this.sql.exec("SELECT * FROM do_queue_counters WHERE counter_id = ?", capacityCounterId).one();
      const currentClinicQueue =
        clinic.active_operating_date === request.operatingDate ? Number(clinic.current_queue_number || 0) : 0;
      const issuedOnDestDate = clinicIssuedCount(capacityCounter, currentClinicQueue);
      if (!sameOperatingDate && issuedOnDestDate >= Number(clinic.daily_capacity || 0)) {
        throw new Error("DAILY_CAPACITY_FULL");
      }

      const destCounterId = doctorQueueCounterDocumentId(request.operatingDate, doctor.doctor_id);
      const destCounter = this.sql.exec("SELECT * FROM do_queue_counters WHERE counter_id = ?", destCounterId).one();
      const nextQueue = Number(destCounter?.last_queue_number || 0) + 1;
      const queueLabel = formatDoctorQueueLabel(nextQueue, doctor.doctor_id);
      const doSeq = this.nextDoSeq();

      const fromQueueLabel =
        appointment.queue_label || formatDoctorQueueLabel(appointment.queue_number, appointment.doctor_id);
      const history = JSON.parse(appointment.reassignment_history_json || "[]");
      const historyEntry = {
        id: randomUUID().replace(/-/g, ""),
        clinic_id: clinicId,
        appointment_id: appointment.id,
        from_doctor_id: appointment.doctor_id,
        from_doctor_name: appointment.doctor_name || "",
        from_operating_date: appointment.operating_date,
        from_queue_number: appointment.queue_number,
        from_queue_label: fromQueueLabel,
        to_doctor_id: doctor.doctor_id,
        to_doctor_name: doctor.name,
        to_operating_date: request.operatingDate,
        to_queue_number: nextQueue,
        to_queue_label: queueLabel,
        reason: request.reason,
        actor_uid: identity.uid,
        request_id: request.requestId,
        changed_at: now
      };
      const updatedHistory = [...history, historyEntry];

      this.sql.exec(
        `UPDATE do_appointments SET
          doctor_id = ?, doctor_uid = ?, doctor_name = ?, doctor_specialization = ?,
          operating_date = ?, queue_number = ?, queue_label = ?,
          reassignment_history_json = ?, updated_at = ?, do_seq = ?
         WHERE id = ?`,
        doctor.doctor_id,
        doctor.uid || "",
        doctor.name,
        doctor.specialization || "",
        request.operatingDate,
        nextQueue,
        queueLabel,
        JSON.stringify(updatedHistory),
        now,
        doSeq,
        appointment.id
      );

      const nextDestCounter = {
        counter_id: destCounterId,
        clinic_id: clinicId,
        doctor_id: doctor.doctor_id,
        date_key: request.operatingDate,
        last_queue_number: nextQueue,
        total_issued_count: Number(destCounter?.total_issued_count || 0) + 1,
        last_appointment_id: appointment.id,
        updated_at: now
      };
      const countersToSync = [nextDestCounter];
      if (!sameOperatingDate) {
        countersToSync.push({
          counter_id: capacityCounterId,
          clinic_id: clinicId,
          doctor_id: "",
          date_key: request.operatingDate,
          last_queue_number: Number(capacityCounter?.last_queue_number || 0),
          total_issued_count: issuedOnDestDate + 1,
          last_appointment_id: capacityCounter?.last_appointment_id || "",
          updated_at: now
        });
      }

      for (const c of countersToSync) {
        this.sql.exec(
          `INSERT OR REPLACE INTO do_queue_counters (
            counter_id, doctor_id, date_key, last_queue_number, total_issued_count, last_appointment_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          c.counter_id,
          c.doctor_id,
          c.date_key,
          c.last_queue_number,
          c.total_issued_count,
          c.last_appointment_id,
          c.updated_at
        );
      }

      const idemRow = {
        clinic_id: clinicId,
        idempotency_key: idemKey,
        request_type: "REASSIGN",
        date_key: request.operatingDate,
        doctor_id: doctor.doctor_id,
        appointment_id: appointment.id,
        queue_number: nextQueue,
        queue_label: queueLabel,
        booking_ref: appointment.booking_ref,
        booked_by_uid: identity.uid,
        created_at: now
      };
      this.sql.exec(
        `INSERT INTO do_idempotency (
          idempotency_key, request_type, date_key, doctor_id, appointment_id,
          queue_number, queue_label, booking_ref, booked_by_uid, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        idemRow.idempotency_key,
        idemRow.request_type,
        idemRow.date_key,
        idemRow.doctor_id,
        idemRow.appointment_id,
        idemRow.queue_number,
        idemRow.queue_label,
        idemRow.booking_ref,
        idemRow.booked_by_uid,
        idemRow.created_at
      );

      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: "REASSIGN_APPOINTMENT",
        target_id: appointment.id,
        details: request.reason,
        from_doctor_id: appointment.doctor_id,
        to_doctor_id: doctor.doctor_id,
        from_operating_date: appointment.operating_date,
        to_operating_date: request.operatingDate,
        from_queue_label: fromQueueLabel,
        to_queue_label: queueLabel,
        created_at: now
      };

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", appointment.id).one();
      this.enqueueOutbox("APPOINTMENT_REASSIGNED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        reassignment: historyEntry,
        counters: countersToSync,
        idempotency: idemRow,
        auditLog
      });

      return {
        appointmentId: appointment.id,
        queueNumber: nextQueue,
        queueLabel,
        doctorId: doctor.doctor_id,
        doctorName: doctor.name,
        doctorSpecialization: doctor.specialization || "",
        operatingDate: request.operatingDate,
        fromDoctorId: appointment.doctor_id,
        fromOperatingDate: appointment.operating_date,
        fromQueueNumber: appointment.queue_number,
        reassignmentHistoryCount: updatedHistory.length,
        reused: false
      };
    });

    if (!result.reused) {
      await this.flushOutboxBestEffort();
      this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "APPOINTMENT_REASSIGNED", {
        appointmentId: result.appointmentId,
        fromDoctorId: result.fromDoctorId,
        toDoctorId: result.doctorId,
        queueLabel: result.queueLabel
      });
    }
    return result;
  }

  async callNextPatient(identity, { clinicId, doctorId, operatingDate, nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();
    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const doctor = this.getTransactionalDoctor(doctorId, clinic);
      if (!doctor) throw new Error("DOCTOR_UNAVAILABLE");
      const actorRole = this.requireDoctorOrReceptionistOrOwner(clinic, doctor, identity.uid);

      // Enforce single IN_CONSULTATION per doctor per operatingDate
      const inConsult = this.sql
        .exec(
          "SELECT id FROM do_appointments WHERE operating_date = ? AND doctor_id = ? AND queue_status = 'IN_CONSULTATION'",
          operatingDate,
          doctorId
        )
        .one();
      if (inConsult) {
        throw new Error("DOCTOR_ALREADY_IN_CONSULTATION");
      }

      const candidates = this.sql
        .exec(
          "SELECT * FROM do_appointments WHERE operating_date = ? AND doctor_id = ? AND queue_status = 'WAITING'",
          operatingDate,
          doctorId
        )
        .toArray();
      if (candidates.length === 0) {
        throw new Error("NO_WAITING_PATIENTS");
      }

      const ordered = sortActiveQueue(candidates);
      const next = ordered[0];
      const doSeq = this.nextDoSeq();

      this.sql.exec(
        "UPDATE do_appointments SET queue_status = 'IN_CONSULTATION', called_at = COALESCE(called_at, ?), started_at = ?, updated_at = ?, do_seq = ? WHERE id = ?",
        now,
        now,
        now,
        doSeq,
        next.id
      );

      this.sql.exec(
        "UPDATE do_doctors SET consultation_status = 'IN_PROGRESS', active_operating_date = ?, current_queue_number = ?, current_appointment_id = ?, updated_at = ? WHERE doctor_id = ?",
        operatingDate,
        next.queue_number,
        next.id,
        now,
        doctorId
      );

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", next.id).one();
      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: "CALL_NEXT_PATIENT",
        target_id: next.id,
        details: `Called ${next.queue_label} for ${doctor.name}`,
        created_at: now
      };

      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        doctorPatch: {
          doctor_id: doctorId,
          consultation_status: "IN_PROGRESS",
          active_operating_date: operatingDate,
          current_queue_number: next.queue_number,
          current_appointment_id: next.id,
          updated_at: now
        },
        auditLog
      });

      return {
        appointmentId: next.id,
        queueNumber: next.queue_number,
        queueLabel: next.queue_label,
        doctorId,
        operatingDate
      };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, operatingDate, doctorId, "PATIENT_CALLED", result);
    return result;
  }

  async startConsultation(identity, { clinicId, appointmentId, previousAppointmentId = "", doctorId = "", nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();
    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const target = this.sql.exec("SELECT * FROM do_appointments WHERE id = ? AND clinic_id = ?", appointmentId, clinicId).one();
      if (!target) throw new Error("APPOINTMENT_NOT_FOUND");
      if (target.queue_status === "COMPLETED" || target.queue_status === "CANCELLED") {
        throw new Error("APPOINTMENT_NOT_ACTIVE");
      }

      const effectiveDoctorId = doctorId || target.doctor_id || "legacy-primary";
      const doctor = this.getTransactionalDoctor(effectiveDoctorId, clinic);
      const actorRole = this.requireDoctorOrReceptionistOrOwner(clinic, doctor, identity.uid);
      this.assertOutboxHealthy();

      let previousAppointment = null;
      const existingInChamber = this.sql
        .exec(
          "SELECT * FROM do_appointments WHERE operating_date = ? AND doctor_id = ? AND queue_status = 'IN_CONSULTATION' AND id != ?",
          target.operating_date,
          effectiveDoctorId,
          target.id
        )
        .one();

      if (existingInChamber) {
        if (previousAppointmentId && existingInChamber.id === previousAppointmentId) {
          const prevSeq = this.nextDoSeq();
          this.sql.exec(
            "UPDATE do_appointments SET queue_status = 'COMPLETED', completed_at = ?, updated_at = ?, do_seq = ? WHERE id = ?",
            now,
            now,
            prevSeq,
            existingInChamber.id
          );
          previousAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", existingInChamber.id).one();
        } else {
          throw new Error("DOCTOR_ALREADY_IN_CONSULTATION");
        }
      }

      const doSeq = this.nextDoSeq();
      this.sql.exec(
        "UPDATE do_appointments SET queue_status = 'IN_CONSULTATION', arrived = 1, called_at = COALESCE(called_at, ?), started_at = ?, updated_at = ?, do_seq = ? WHERE id = ?",
        now,
        now,
        now,
        doSeq,
        target.id
      );

      let doctorPatch = null;
      if (doctor && effectiveDoctorId !== "legacy-primary") {
        this.sql.exec(
          "UPDATE do_doctors SET consultation_status = 'IN_PROGRESS', active_operating_date = ?, current_queue_number = ?, current_appointment_id = ?, updated_at = ? WHERE doctor_id = ?",
          target.operating_date,
          target.queue_number,
          target.id,
          now,
          effectiveDoctorId
        );
        doctorPatch = {
          doctor_id: effectiveDoctorId,
          consultation_status: "IN_PROGRESS",
          active_operating_date: target.operating_date,
          current_queue_number: target.queue_number,
          current_appointment_id: target.id,
          updated_at: now
        };
      }

      let clinicPatch = null;
      const docCountRow = this.sql.exec("SELECT COUNT(*) AS cnt FROM do_doctors WHERE is_removed = 0").one();
      if (effectiveDoctorId === "legacy-primary" || Number(docCountRow?.cnt || 0) <= 1 || doctor?.doctor_id === "DR001") {
        this.sql.exec(
          "UPDATE do_clinic_state SET active_operating_date = ?, current_queue_number = ?, current_appointment_id = ?, updated_at = ? WHERE clinic_id = ?",
          target.operating_date,
          target.queue_number,
          target.id,
          now,
          clinicId
        );
        clinicPatch = {
          consultation_status: "IN_PROGRESS",
          active_operating_date: target.operating_date,
          current_queue_number: target.queue_number,
          current_appointment_id: target.id,
          updated_at: now
        };
      }

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", target.id).one();
      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: "CONSULTATION_STARTED",
        target_id: target.id,
        details: `Started ${target.queue_label} for ${doctor?.name || target.doctor_name || "Doctor"} (${target.operating_date})`.slice(0, 300),
        created_at: now
      };

      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        previousAppointment,
        appointment: updatedAppointment,
        doctorPatch,
        clinicPatch,
        auditLog
      });

      return {
        appointmentId: target.id,
        queueNumber: target.queue_number,
        queueLabel: target.queue_label,
        doctorId: effectiveDoctorId,
        operatingDate: target.operating_date
      };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "PATIENT_CALLED", result);
    return result;
  }

  async completeConsultation(identity, { clinicId, appointmentId, doctorId = "", nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();
    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const target = this.sql.exec("SELECT * FROM do_appointments WHERE id = ? AND clinic_id = ?", appointmentId, clinicId).one();
      if (!target) throw new Error("APPOINTMENT_NOT_FOUND");
      const effectiveDoctorId = doctorId || target.doctor_id || "legacy-primary";
      const doctor = this.getTransactionalDoctor(effectiveDoctorId, clinic);
      const actorRole = this.requireDoctorOrReceptionistOrOwner(clinic, doctor, identity.uid);
      this.assertOutboxHealthy();

      const doSeq = this.nextDoSeq();
      this.sql.exec(
        "UPDATE do_appointments SET queue_status = 'COMPLETED', completed_at = ?, updated_at = ?, do_seq = ? WHERE id = ?",
        now,
        now,
        doSeq,
        target.id
      );

      let doctorPatch = null;
      if (doctor && doctor.current_appointment_id === target.id && effectiveDoctorId !== "legacy-primary") {
        this.sql.exec(
          "UPDATE do_doctors SET current_queue_number = 0, current_appointment_id = '', updated_at = ? WHERE doctor_id = ?",
          now,
          effectiveDoctorId
        );
        doctorPatch = {
          doctor_id: effectiveDoctorId,
          current_queue_number: 0,
          current_appointment_id: "",
          updated_at: now
        };
      }

      let clinicPatch = null;
      if (clinic.current_appointment_id === target.id) {
        this.sql.exec(
          "UPDATE do_clinic_state SET current_queue_number = 0, current_appointment_id = '', updated_at = ? WHERE clinic_id = ?",
          now,
          clinicId
        );
        clinicPatch = {
          current_queue_number: 0,
          current_appointment_id: "",
          updated_at: now
        };
      }

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", target.id).one();
      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: "CONSULTATION_COMPLETED",
        target_id: target.id,
        details: `Completed consultation for ${target.queue_label}`,
        created_at: now
      };

      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        doctorPatch,
        clinicPatch,
        auditLog
      });

      return {
        appointmentId: target.id,
        queueNumber: target.queue_number,
        queueLabel: target.queue_label,
        doctorId: effectiveDoctorId,
        operatingDate: target.operating_date
      };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "CONSULTATION_COMPLETED", result);
    return result;
  }

  async updateSessionState(identity, { clinicId, doctorId = "", consultationStatus, operatingDate, extendedNote = null, nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    if (!["NOT_STARTED", "IN_PROGRESS", "PAUSED", "FINISHED"].includes(String(consultationStatus || ""))) {
      throw new Error("INVALID_PARAMS");
    }
    if (!VALID_DATE_RE.test(String(operatingDate || ""))) {
      throw new Error("INVALID_DATE");
    }
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const effectiveDoctorId = doctorId || "legacy-primary";
      const doctor = this.getTransactionalDoctor(effectiveDoctorId, clinic);
      const actorRole = this.requireDoctorOrReceptionistOrOwner(clinic, doctor, identity.uid);
      this.assertOutboxHealthy();

      const doSeq = this.nextDoSeq();
      const resetCurrent = consultationStatus === "FINISHED" || consultationStatus === "NOT_STARTED";
      const cleanNote = extendedNote !== null && extendedNote !== undefined ? String(extendedNote).trim().slice(0, 120) : null;

      let doctorPatch = null;
      if (doctor && effectiveDoctorId !== "legacy-primary") {
        this.sql.exec(
          `UPDATE do_doctors SET
            consultation_status = ?, active_operating_date = ?,
            current_queue_number = CASE WHEN ? = 1 THEN 0 ELSE current_queue_number END,
            current_appointment_id = CASE WHEN ? = 1 THEN '' ELSE current_appointment_id END,
            extended_hours_note = COALESCE(?, extended_hours_note),
            updated_at = ?
           WHERE doctor_id = ?`,
          consultationStatus,
          operatingDate,
          resetCurrent ? 1 : 0,
          resetCurrent ? 1 : 0,
          cleanNote,
          now,
          effectiveDoctorId
        );
        const updatedDoc = this.sql.exec("SELECT * FROM do_doctors WHERE doctor_id = ?", effectiveDoctorId).one();
        doctorPatch = {
          doctor_id: effectiveDoctorId,
          consultation_status: consultationStatus,
          active_operating_date: operatingDate,
          current_queue_number: updatedDoc?.current_queue_number || 0,
          current_appointment_id: updatedDoc?.current_appointment_id || "",
          extended_hours_note: updatedDoc?.extended_hours_note || "",
          updated_at: now
        };
      }

      let clinicPatch = null;
      const docCountRow = this.sql.exec("SELECT COUNT(*) AS cnt FROM do_doctors WHERE is_removed = 0").one();
      if (effectiveDoctorId === "legacy-primary" || Number(docCountRow?.cnt || 0) <= 1 || doctor?.doctor_id === "DR001") {
        this.sql.exec(
          `UPDATE do_clinic_state SET
            active_operating_date = ?,
            current_queue_number = CASE WHEN ? = 1 THEN 0 ELSE current_queue_number END,
            current_appointment_id = CASE WHEN ? = 1 THEN '' ELSE current_appointment_id END,
            updated_at = ?
           WHERE clinic_id = ?`,
          operatingDate,
          resetCurrent ? 1 : 0,
          resetCurrent ? 1 : 0,
          now,
          clinicId
        );
        const updatedClinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
        clinicPatch = {
          consultation_status: consultationStatus,
          active_operating_date: operatingDate,
          current_queue_number: updatedClinic?.current_queue_number || 0,
          current_appointment_id: updatedClinic?.current_appointment_id || "",
          extended_hours_note: cleanNote,
          updated_at: now
        };
      }

      const action =
        consultationStatus === "PAUSED"
          ? "CONSULTATION_PAUSED"
          : consultationStatus === "IN_PROGRESS"
            ? "CONSULTATION_RESUMED"
            : consultationStatus === "FINISHED"
              ? "CONSULTATION_FINISHED"
              : "CONSULTATION_RESET";

      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action,
        target_id: effectiveDoctorId !== "legacy-primary" ? effectiveDoctorId : operatingDate,
        details: `${doctor?.name || "Session"} -> ${consultationStatus}${cleanNote ? ` (${cleanNote})` : ""}`.slice(0, 300),
        created_at: now
      };

      this.enqueueOutbox("DOCTOR_UPDATED", doSeq, {
        clinicId,
        doctorPatch,
        clinicPatch,
        auditLog
      });

      return { doctorId: effectiveDoctorId, operatingDate, consultationStatus, extendedNote: cleanNote || "" };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, operatingDate, result.doctorId, "SESSION_STATE_UPDATED", result);
    return result;
  }

  async markAbsent(identity, { clinicId, appointmentId, doctorId = "", nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const target = this.sql.exec("SELECT * FROM do_appointments WHERE id = ? AND clinic_id = ?", appointmentId, clinicId).one();
      if (!target) throw new Error("APPOINTMENT_NOT_FOUND");
      const effectiveDoctorId = doctorId || target.doctor_id || "legacy-primary";
      const doctor = this.getTransactionalDoctor(effectiveDoctorId, clinic);
      const actorRole = this.requireDoctorOrReceptionistOrOwner(clinic, doctor, identity.uid);
      this.assertOutboxHealthy();

      const doSeq = this.nextDoSeq();
      this.sql.exec(
        "UPDATE do_appointments SET queue_status = 'ABSENT', updated_at = ?, do_seq = ? WHERE id = ?",
        now,
        doSeq,
        target.id
      );

      let doctorPatch = null;
      if (doctor && doctor.current_appointment_id === target.id && effectiveDoctorId !== "legacy-primary") {
        this.sql.exec(
          "UPDATE do_doctors SET current_queue_number = 0, current_appointment_id = '', updated_at = ? WHERE doctor_id = ?",
          now,
          effectiveDoctorId
        );
        doctorPatch = { doctor_id: effectiveDoctorId, current_queue_number: 0, current_appointment_id: "", updated_at: now };
      }

      let clinicPatch = null;
      if (clinic.current_appointment_id === target.id) {
        this.sql.exec(
          "UPDATE do_clinic_state SET current_queue_number = 0, current_appointment_id = '', updated_at = ? WHERE clinic_id = ?",
          now,
          clinicId
        );
        clinicPatch = { current_queue_number: 0, current_appointment_id: "", updated_at: now };
      }

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", target.id).one();
      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: "ABSENT_MARKED",
        target_id: target.id,
        details: `${target.queue_label} marked absent / missed turn`,
        created_at: now
      };

      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        doctorPatch,
        clinicPatch,
        auditLog
      });

      return { appointmentId: target.id, doctorId: effectiveDoctorId, operatingDate: target.operating_date, queueLabel: target.queue_label };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "PATIENT_ABSENT", result);
    return result;
  }

  async markAbsentReturned(identity, { clinicId, appointmentId, nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const target = this.sql.exec("SELECT * FROM do_appointments WHERE id = ? AND clinic_id = ?", appointmentId, clinicId).one();
      if (!target) throw new Error("APPOINTMENT_NOT_FOUND");
      const doctor = this.getTransactionalDoctor(target.doctor_id, clinic);
      const actorRole = this.requireDoctorOrReceptionistOrOwner(clinic, doctor, identity.uid);
      this.assertOutboxHealthy();

      const doSeq = this.nextDoSeq();
      this.sql.exec(
        "UPDATE do_appointments SET queue_status = 'WAITING', arrived = 1, absent_return_priority = 1, updated_at = ?, do_seq = ? WHERE id = ?",
        now,
        doSeq,
        target.id
      );

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", target.id).one();
      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: "ABSENT_RETURNED",
        target_id: target.id,
        details: `${target.queue_label} returned and re-queued with return priority`,
        created_at: now
      };

      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        auditLog
      });

      return { appointmentId: target.id, doctorId: target.doctor_id, operatingDate: target.operating_date, queueLabel: target.queue_label };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "ABSENT_RETURNED", result);
    return result;
  }

  async toggleEmergencyPriority(identity, { clinicId, appointmentId, nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const target = this.sql.exec("SELECT * FROM do_appointments WHERE id = ? AND clinic_id = ?", appointmentId, clinicId).one();
      if (!target) throw new Error("APPOINTMENT_NOT_FOUND");
      const doctor = this.getTransactionalDoctor(target.doctor_id, clinic);
      const actorRole = this.requireDoctorOrReceptionistOrOwner(clinic, doctor, identity.uid);
      this.assertOutboxHealthy();

      const nextFlag = target.emergency_priority === 1 ? 0 : 1;
      const doSeq = this.nextDoSeq();
      this.sql.exec(
        "UPDATE do_appointments SET emergency_priority = ?, updated_at = ?, do_seq = ? WHERE id = ?",
        nextFlag,
        now,
        doSeq,
        target.id
      );

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", target.id).one();
      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: "EMERGENCY_TOGGLED",
        target_id: target.id,
        details: `${target.queue_label} emergencyPriority=${nextFlag === 1}`,
        created_at: now
      };

      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        auditLog
      });

      return {
        appointmentId: target.id,
        emergencyPriority: nextFlag === 1,
        doctorId: target.doctor_id,
        operatingDate: target.operating_date
      };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "EMERGENCY_TOGGLED", result);
    return result;
  }

  async updateDoctorLocation(identity, { clinicId, doctorId = "", locationStatus, nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    const validLocs = new Set([
      "IN_CLINIC",
      "IN_TOWN",
      "AVAILABLE_FOR_BOOKINGS",
      "OUT_OF_TOWN",
      "UNAVAILABLE",
      "ON_LEAVE",
      "TEMPORARILY_UNAVAILABLE",
      "NOT_UPDATED"
    ]);
    if (!validLocs.has(String(locationStatus || ""))) {
      throw new Error("INVALID_PARAMS");
    }
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const effectiveDoctorId = doctorId || "legacy-primary";
      const doctor = this.getTransactionalDoctor(effectiveDoctorId, clinic);
      const actorRole = this.requireDoctorOrReceptionistOrOwner(clinic, doctor, identity.uid);
      this.assertOutboxHealthy();

      const doSeq = this.nextDoSeq();
      let doctorPatch = null;
      if (doctor && effectiveDoctorId !== "legacy-primary") {
        this.sql.exec(
          "UPDATE do_doctors SET current_location_status = ?, updated_at = ? WHERE doctor_id = ?",
          locationStatus,
          now,
          effectiveDoctorId
        );
        doctorPatch = { doctor_id: effectiveDoctorId, current_location_status: locationStatus, updated_at: now };
      }

      let clinicPatch = null;
      const docCountRow = this.sql.exec("SELECT COUNT(*) AS cnt FROM do_doctors WHERE is_removed = 0").one();
      if (effectiveDoctorId === "legacy-primary" || Number(docCountRow?.cnt || 0) <= 1 || doctor?.doctor_id === "DR001") {
        clinicPatch = { doctor_location_status: locationStatus, updated_at: now };
      }

      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: "DOCTOR_LOCATION_UPDATED",
        target_id: effectiveDoctorId !== "legacy-primary" ? effectiveDoctorId : clinicId,
        details: `${doctor?.name || "Doctor"} -> ${locationStatus}`.slice(0, 300),
        created_at: now
      };

      this.enqueueOutbox("DOCTOR_UPDATED", doSeq, {
        clinicId,
        doctorPatch,
        clinicPatch,
        auditLog
      });

      return { doctorId: effectiveDoctorId, locationStatus, operatingDate: currentIstDateKey() };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "DOCTOR_LOCATION_UPDATED", result);
    return result;
  }

  async verifyArrivalAndPayment(
    identity,
    { clinicId, appointmentId, markArrived, paymentStatus, paymentMethod, paidAmountInr, refundedAmountInr = 0, paymentReference = "", nowIso }
  ) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    if (!["PENDING", "INITIATED", "VERIFIED", "NOT_RECEIVED", "REFUNDED", "REVERSED"].includes(String(paymentStatus || ""))) {
      throw new Error("INVALID_PAYMENT");
    }
    if (!["NONE", "UPI", "CASH"].includes(String(paymentMethod || ""))) {
      throw new Error("INVALID_PAYMENT");
    }
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();

    const cleanPaid = Math.max(0, Math.min(50000, Math.trunc(Number(paidAmountInr || 0))));
    const cleanRefund =
      paymentStatus === "REFUNDED" || paymentStatus === "REVERSED"
        ? Math.max(0, Math.min(50000, Math.trunc(Number(refundedAmountInr || 0))))
        : 0;
    const cleanRef = String(paymentReference || "").trim().slice(0, 80);

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const actorRole = this.requireReceptionistOrOwner(clinic, identity.uid);
      const target = this.sql.exec("SELECT * FROM do_appointments WHERE id = ? AND clinic_id = ?", appointmentId, clinicId).one();
      if (!target) throw new Error("APPOINTMENT_NOT_FOUND");
      this.assertOutboxHealthy();

      const nextArrived =
        target.queue_status !== "COMPLETED" && target.queue_status !== "CANCELLED"
          ? markArrived
            ? 1
            : 0
          : target.arrived;
      const doSeq = this.nextDoSeq();

      this.sql.exec(
        `UPDATE do_appointments SET
          payment_status = ?, payment_method = ?, paid_amount_inr = ?, refunded_amount_inr = ?,
          payment_reference = ?, payment_updated_by_uid = ?, payment_updated_at = ?,
          arrived = ?, updated_at = ?, do_seq = ?
         WHERE id = ?`,
        paymentStatus,
        paymentMethod,
        cleanPaid,
        cleanRefund,
        cleanRef,
        identity.uid,
        now,
        nextArrived,
        now,
        doSeq,
        target.id
      );

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", target.id).one();
      const auditAction =
        paymentStatus === "REFUNDED"
          ? "PAYMENT_REFUNDED"
          : paymentStatus === "REVERSED"
            ? "PAYMENT_REVERSED"
            : "PAYMENT_VERIFIED";
      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: actorRole,
        action: auditAction,
        target_id: target.id,
        details: `${target.queue_label} pay=${paymentStatus}/${paymentMethod} paid=INR ${cleanPaid} refund=INR ${cleanRefund}${cleanRef ? ` ref=${cleanRef}` : ""}`.slice(0, 300),
        created_at: now
      };

      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        auditLog
      });

      return {
        appointmentId: target.id,
        paymentStatus,
        paymentMethod,
        paidAmountInr: cleanPaid,
        refundedAmountInr: cleanRefund,
        arrived: nextArrived === 1,
        doctorId: target.doctor_id,
        operatingDate: target.operating_date
      };
    });

    await this.flushOutboxBestEffort();
    this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "PAYMENT_UPDATED", result);
    return result;
  }

  async markUpiPaymentInitiated(identity, { clinicId, appointmentId, nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const target = this.sql.exec("SELECT * FROM do_appointments WHERE id = ? AND clinic_id = ?", appointmentId, clinicId).one();
      if (!target) throw new Error("APPOINTMENT_NOT_FOUND");

      const memberRole = this.resolveMemberRole(clinic, identity.uid);
      if (target.booked_by_uid !== identity.uid && !memberRole) {
        throw new Error("FORBIDDEN");
      }

      if (target.payment_status !== "PENDING") {
        return {
          appointmentId: target.id,
          paymentStatus: target.payment_status,
          doctorId: target.doctor_id,
          operatingDate: target.operating_date,
          unchanged: true
        };
      }

      this.assertOutboxHealthy();
      const doSeq = this.nextDoSeq();
      this.sql.exec(
        "UPDATE do_appointments SET payment_status = 'INITIATED', payment_method = 'UPI', updated_at = ?, do_seq = ? WHERE id = ?",
        now,
        doSeq,
        target.id
      );

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", target.id).one();
      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        auditLog: null
      });

      return {
        appointmentId: target.id,
        paymentStatus: "INITIATED",
        doctorId: target.doctor_id,
        operatingDate: target.operating_date,
        unchanged: false
      };
    });

    if (!result.unchanged) {
      await this.flushOutboxBestEffort();
      this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "PAYMENT_UPDATED", result);
    }
    return result;
  }

  async cancelAppointment(identity, { clinicId, appointmentId, nowIso }) {
    this.ensureSchema();
    if (!identity || !identity.uid) throw new Error("UNAUTHENTICATED");
    await this.ensureHydrated(clinicId);
    const now = nowIso || new Date().toISOString();

    const result = this.ctx.storage.transactionSync(() => {
      const clinic = this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one();
      if (!clinic) throw new Error("CLINIC_NOT_FOUND");
      const target = this.sql.exec("SELECT * FROM do_appointments WHERE id = ? AND clinic_id = ?", appointmentId, clinicId).one();
      if (!target) throw new Error("APPOINTMENT_NOT_FOUND");

      const memberRole = this.resolveMemberRole(clinic, identity.uid);
      if (target.booked_by_uid !== identity.uid && !memberRole) {
        throw new Error("FORBIDDEN");
      }
      if (target.queue_status === "COMPLETED") {
        throw new Error("APPOINTMENT_ALREADY_COMPLETED");
      }
      if (target.queue_status === "CANCELLED") {
        return {
          appointmentId: target.id,
          queueStatus: "CANCELLED",
          doctorId: target.doctor_id,
          operatingDate: target.operating_date,
          unchanged: true
        };
      }

      this.assertOutboxHealthy();
      const doSeq = this.nextDoSeq();
      this.sql.exec(
        "UPDATE do_appointments SET queue_status = 'CANCELLED', cancelled_at = ?, updated_at = ?, do_seq = ? WHERE id = ?",
        now,
        now,
        doSeq,
        target.id
      );

      let doctorPatch = null;
      if (target.doctor_id && target.doctor_id !== "legacy-primary") {
        const doc = this.getTransactionalDoctor(target.doctor_id, clinic);
        if (doc && doc.current_appointment_id === target.id) {
          this.sql.exec(
            "UPDATE do_doctors SET current_queue_number = 0, current_appointment_id = '', updated_at = ? WHERE doctor_id = ?",
            now,
            target.doctor_id
          );
          doctorPatch = { doctor_id: target.doctor_id, current_queue_number: 0, current_appointment_id: "", updated_at: now };
        }
      }

      let clinicPatch = null;
      if (clinic.current_appointment_id === target.id) {
        this.sql.exec(
          "UPDATE do_clinic_state SET current_queue_number = 0, current_appointment_id = '', updated_at = ? WHERE clinic_id = ?",
          now,
          clinicId
        );
        clinicPatch = { current_queue_number: 0, current_appointment_id: "", updated_at: now };
      }

      const updatedAppointment = this.sql.exec("SELECT * FROM do_appointments WHERE id = ?", target.id).one();
      const auditLog = {
        clinic_id: clinicId,
        id: randomUUID().replace(/-/g, ""),
        actor_uid: identity.uid,
        actor_role: memberRole || "PATIENT",
        action: "APPOINTMENT_CANCELLED",
        target_id: target.id,
        details: `${target.queue_label} cancelled by ${memberRole || "PATIENT"}`,
        created_at: now
      };

      this.enqueueOutbox("APPOINTMENT_STATUS_UPDATED", doSeq, {
        clinicId,
        appointment: updatedAppointment,
        doctorPatch,
        clinicPatch,
        auditLog
      });

      return {
        appointmentId: target.id,
        queueStatus: "CANCELLED",
        doctorId: target.doctor_id,
        operatingDate: target.operating_date,
        unchanged: false
      };
    });

    if (!result.unchanged) {
      await this.flushOutboxBestEffort();
      this.broadcastQueueUpdate(clinicId, result.operatingDate, result.doctorId, "APPOINTMENT_CANCELLED", result);
    }
    return result;
  }

  getDoctorQueueSnapshot(operatingDate, doctorId) {
    this.ensureSchema();
    const rows = this.sql
      .exec(
        "SELECT * FROM do_appointments WHERE operating_date = ? AND doctor_id = ?",
        operatingDate,
        doctorId
      )
      .toArray();
    const ordered = sortActiveQueue(rows);
    const inConsultation = ordered.find((a) => a.queue_status === "IN_CONSULTATION") || null;
    const waiting = ordered.filter((a) => a.queue_status === "WAITING");
    return {
      operatingDate,
      doctorId,
      currentQueueNumber: inConsultation ? inConsultation.queue_number : 0,
      currentQueueLabel: inConsultation ? inConsultation.queue_label : "",
      waitingCount: waiting.length,
      queueLabelsWaiting: waiting.map((w) => w.queue_label)
    };
  }

  async flushOutboxBestEffort() {
    if (!this.outboxConsumer) return { delivered: 0, pending: this.getPendingOutboxCount() };
    if (this._flushInFlight) {
      await this._flushInFlight;
      if (this.getPendingOutboxCount() === 0) {
        return { delivered: 0, pending: 0 };
      }
    }

    const runFlush = async () => {
      let totalDelivered = 0;
      while (true) {
        const pending = this.getPendingOutboxEvents();
        if (pending.length === 0) {
          return { delivered: totalDelivered, pending: 0 };
        }

        try {
          const result = await this.outboxConsumer.applyBatch(pending);
          const now = new Date().toISOString();
          this.ctx.storage.transactionSync(() => {
            for (const opId of result.ackedOpIds) {
              this.sql.exec("UPDATE do_outbox SET delivered_at = ?, last_error = '' WHERE op_id = ?", now, opId);
            }
          });
          totalDelivered += result.ackedOpIds.length;
        } catch (error) {
          const nowMs = Date.now();
          this.ctx.storage.transactionSync(() => {
            for (const evt of pending) {
              const attempts = Number(evt.attempts || 0) + 1;
              const backoffMs = Math.min(60_000, 1000 * Math.pow(2, Math.min(attempts, 6)));
              const nextRetryAt = new Date(nowMs + backoffMs).toISOString();
              this.sql.exec(
                "UPDATE do_outbox SET attempts = ?, next_retry_at = ?, last_error = ? WHERE op_id = ?",
                attempts,
                nextRetryAt,
                error.message || "D1_OUTBOX_FAILED",
                evt.opId
              );
            }
          });
          if (typeof this.ctx.storage.setAlarm === "function") {
            await this.ctx.storage.setAlarm(nowMs + 2000);
          }
          return { delivered: totalDelivered, pending: this.getPendingOutboxCount(), error: error.message };
        }
      }
    };

    const promise = runFlush().finally(() => {
      if (this._flushInFlight === promise) {
        this._flushInFlight = null;
      }
    });
    this._flushInFlight = promise;
    return promise;
  }

  async alarm() {
    this.ensureSchema();
    const res = await this.flushOutboxBestEffort();
    if (res.pending > 0 && typeof this.ctx.storage.setAlarm === "function") {
      await this.ctx.storage.setAlarm(Date.now() + 5000);
    }
    return res;
  }

  isSocketTokenExpired(meta) {
    if (!meta || meta.tokenExp === null || meta.tokenExp === undefined) return false;
    const expNum = Number(meta.tokenExp);
    if (!Number.isFinite(expNum)) return true;
    return expNum <= Math.floor(Date.now() / 1000);
  }

  /**
   * WebSocket Hibernation support:
   * Patients receive non-PII queue state updates (no mobileNumber, no village, no patientName).
   * Staff sockets receive full queue snapshot updates.
   */
  handleWebSocketUpgrade(
    ws,
    { uid = "", clinicId = "", role = "PATIENT", doctorId = "", operatingDate = "", tokenExp = null } = {}
  ) {
    if (typeof this.ctx.acceptWebSocket === "function") {
      this.ctx.acceptWebSocket(ws);
    }
    if (typeof ws.serializeAttachment === "function") {
      ws.serializeAttachment({
        uid,
        clinicId,
        role,
        doctorId,
        operatingDate,
        tokenExp,
        connectedAt: new Date().toISOString()
      });
    }
    return ws;
  }

  async _handleWsReauthenticate(ws, parsed, meta) {
    try {
      const jwtSecret = this.env?.SESSION_JWT_SECRET;
      if (!jwtSecret || typeof parsed.accessToken !== "string" || !parsed.accessToken) {
        throw new Error("UNAUTHENTICATED");
      }
      const claims = await verifyAccessToken(parsed.accessToken, jwtSecret);
      if (meta?.uid && claims.uid !== meta.uid) {
        throw new Error("TOKEN_UID_MISMATCH");
      }
      const clinic = meta?.clinicId
        ? this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", meta.clinicId).one()
        : this.sql.exec("SELECT * FROM do_clinic_state LIMIT 1").one();
      const memberRole = clinic ? this.resolveMemberRole(clinic, claims.uid) : null;
      const effectiveRole = memberRole || "PATIENT";

      if (typeof ws.serializeAttachment === "function") {
        ws.serializeAttachment({
          ...(meta || {}),
          uid: claims.uid,
          role: effectiveRole,
          tokenExp: claims.exp
        });
      }
      ws.send(JSON.stringify({ type: "REAUTHENTICATED", role: effectiveRole, exp: claims.exp }));
      return { reauthenticated: true, role: effectiveRole, exp: claims.exp };
    } catch {
      try {
        ws.send(JSON.stringify({ type: "ERROR", error: "TOKEN_EXPIRED" }));
      } catch {}
      try {
        ws.close(4001, "TOKEN_EXPIRED");
      } catch {}
      return { reauthenticated: false, error: "TOKEN_EXPIRED" };
    }
  }

  webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > MAX_WS_MESSAGE_BYTES) {
      try {
        ws.send(JSON.stringify({ type: "ERROR", error: "INVALID_WS_MESSAGE" }));
      } catch {}
      return;
    }

    const meta = typeof ws.deserializeAttachment === "function" ? ws.deserializeAttachment() : {};

    if (message === "PING") {
      if (this.isSocketTokenExpired(meta)) {
        try {
          ws.send(JSON.stringify({ type: "ERROR", error: "TOKEN_EXPIRED" }));
        } catch {}
        try {
          ws.close(4001, "TOKEN_EXPIRED");
        } catch {}
        return;
      }
      ws.send(JSON.stringify({ type: "PONG", ts: Date.now() }));
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(message);
    } catch {
      try {
        ws.send(JSON.stringify({ type: "ERROR", error: "INVALID_WS_MESSAGE" }));
      } catch {}
      return;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }

    if (parsed.type === "REAUTHENTICATE") {
      return this._handleWsReauthenticate(ws, parsed, meta);
    }

    if (this.isSocketTokenExpired(meta)) {
      try {
        ws.send(JSON.stringify({ type: "ERROR", error: "TOKEN_EXPIRED" }));
      } catch {}
      try {
        ws.close(4001, "TOKEN_EXPIRED");
      } catch {}
      return;
    }

    if (parsed.type === "SUBSCRIBE" && typeof ws.serializeAttachment === "function") {
      const nextDoctorId = parsed.doctorId === undefined ? meta.doctorId || "" : String(parsed.doctorId || "");
      const nextOperatingDate =
        parsed.operatingDate === undefined ? meta.operatingDate || "" : String(parsed.operatingDate || "");
      if ((nextDoctorId && !VALID_ID_RE.test(nextDoctorId)) || (nextOperatingDate && !VALID_DATE_RE.test(nextOperatingDate))) {
        ws.send(JSON.stringify({ type: "ERROR", error: "INVALID_SUBSCRIBE_PARAMS" }));
        return;
      }
      ws.serializeAttachment({
        ...meta,
        doctorId: nextDoctorId,
        operatingDate: nextOperatingDate
      });
      ws.send(JSON.stringify({ type: "SUBSCRIBED", doctorId: nextDoctorId, operatingDate: nextOperatingDate }));
    }
  }

  webSocketClose(ws) {
    try {
      ws.close(1000, "Normal closure");
    } catch {
      // Already closed
    }
  }

  broadcastQueueUpdate(clinicId, operatingDate, doctorId, eventType, summary = {}) {
    const sockets = typeof this.ctx.getWebSockets === "function" ? this.ctx.getWebSockets() : [];
    if (sockets.length === 0) return { sent: 0, pruned: 0 };

    const snapshot = this.getDoctorQueueSnapshot(operatingDate, doctorId);
    let sent = 0;
    let pruned = 0;

    for (const ws of sockets) {
      const meta = typeof ws.deserializeAttachment === "function" ? ws.deserializeAttachment() : { role: "PATIENT" };
      if (this.isSocketTokenExpired(meta)) {
        pruned += 1;
        try {
          ws.send(JSON.stringify({ type: "ERROR", error: "TOKEN_EXPIRED" }));
        } catch {}
        try {
          ws.close(4001, "TOKEN_EXPIRED");
        } catch {}
        continue;
      }

      if (meta?.operatingDate && meta.operatingDate !== operatingDate) continue;
      if (meta?.doctorId && meta.doctorId !== doctorId) continue;

      const isStaff = STAFF_ROLES.has(meta?.role);
      const payload = isStaff
        ? {
            type: eventType,
            clinicId,
            operatingDate,
            doctorId,
            snapshot,
            summary
          }
        : {
            // Strict PII minimization on public/patient sockets
            type: eventType,
            clinicId,
            operatingDate,
            doctorId,
            currentQueueNumber: snapshot.currentQueueNumber,
            currentQueueLabel: snapshot.currentQueueLabel,
            waitingCount: snapshot.waitingCount
          };

      try {
        ws.send(JSON.stringify(payload));
        sent += 1;
      } catch {
        pruned += 1;
        try {
          ws.close(1011, "Send failed");
        } catch {}
      }
    }

    return { sent, pruned };
  }

  async fetch(request) {
    this.ensureSchema();
    const url = new URL(request.url);
    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });

    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      // Fail closed: require authenticated user identity and token expiration
      const authHeader = request.headers.get("Authorization") || "";
      const bearerMatch = /^Bearer\s+([A-Za-z0-9._~-]+)$/i.exec(authHeader);
      let verifiedUid = request.headers.get("X-Verified-Uid") || "";
      let verifiedRoleHeader = request.headers.get("X-Verified-Role") || "";
      let tokenExpRaw = request.headers.get("X-Verified-Token-Exp");
      let tokenExp = tokenExpRaw ? Number(tokenExpRaw) : NaN;

      if (bearerMatch && this.env?.SESSION_JWT_SECRET) {
        try {
          const claims = await verifyAccessToken(bearerMatch[1], this.env.SESSION_JWT_SECRET);
          verifiedUid = claims.uid;
          verifiedRoleHeader = claims.role || "PATIENT";
          tokenExp = Number(claims.exp);
        } catch (err) {
          return json({ error: err.message || "UNAUTHENTICATED" }, 401);
        }
      }

      if (!verifiedUid || !Number.isFinite(tokenExp)) {
        return json({ error: "UNAUTHENTICATED" }, 401);
      }
      if (tokenExp <= Math.floor(Date.now() / 1000)) {
        return json({ error: "TOKEN_EXPIRED" }, 401);
      }

      const clinicId = url.searchParams.get("clinicId") || "";
      const doctorId = url.searchParams.get("doctorId") || "";
      const operatingDate = url.searchParams.get("operatingDate") || "";
      if ((doctorId && !VALID_ID_RE.test(doctorId)) || (operatingDate && !VALID_DATE_RE.test(operatingDate))) {
        return json({ error: "INVALID_PARAMS" }, 400);
      }

      if (clinicId) {
        await this.ensureHydrated(clinicId);
      }

      const clinic = clinicId
        ? this.sql.exec("SELECT * FROM do_clinic_state WHERE clinic_id = ?", clinicId).one()
        : this.sql.exec("SELECT * FROM do_clinic_state LIMIT 1").one();

      let effectiveRole = "PATIENT";
      if (clinic) {
        const memberRole = this.resolveMemberRole(clinic, verifiedUid);
        const requestedStaffRole = STAFF_ROLES.has(request.headers.get("X-Role") || "") || STAFF_ROLES.has(verifiedRoleHeader);
        if (requestedStaffRole && !memberRole) {
          return json({ error: "FORBIDDEN" }, 403);
        }
        effectiveRole = memberRole || "PATIENT";
      } else if (STAFF_ROLES.has(verifiedRoleHeader)) {
        effectiveRole = verifiedRoleHeader;
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.handleWebSocketUpgrade(server, {
        uid: verifiedUid,
        clinicId: clinic?.clinic_id || clinicId,
        role: effectiveRole,
        doctorId,
        operatingDate,
        tokenExp
      });
      return new Response(null, { status: 101, webSocket: client });
    }

    try {
      const clinicIdParam = url.searchParams.get("clinicId") || "";
      if (clinicIdParam && url.pathname === "/snapshot" && request.method === "GET") {
        await this.ensureHydrated(clinicIdParam);
        const operatingDate = url.searchParams.get("operatingDate") || "";
        const doctorId = url.searchParams.get("doctorId") || "";
        const snapshot = this.getDoctorQueueSnapshot(operatingDate, doctorId);
        return json({ snapshot });
      }

      if (url.pathname === "/snapshot" && request.method === "GET") {
        const operatingDate = url.searchParams.get("operatingDate") || "";
        const doctorId = url.searchParams.get("doctorId") || "";
        const snapshot = this.getDoctorQueueSnapshot(operatingDate, doctorId);
        return json({ snapshot });
      }

      if (url.pathname === "/sync-membership" && request.method === "POST") {
        const body = await request.json();
        if (!body?.uid) return json({ error: "INVALID_PARAMS" }, 400);
        if (body.clinicId) await this.ensureHydrated(body.clinicId);
        this.sql.exec(
          `INSERT OR REPLACE INTO do_memberships (uid, is_owner, is_staff, is_doctor, is_receptionist, active)
           VALUES (?, ?, ?, ?, ?, ?)`,
          body.uid,
          body.isOwner ? 1 : 0,
          body.isStaff ? 1 : 0,
          body.isDoctor ? 1 : 0,
          body.isReceptionist ? 1 : 0,
          body.active === false ? 0 : 1
        );
        return json({ synced: true });
      }

      if (url.pathname === "/sync-from-d1" && request.method === "POST") {
        const body = await request.json();
        if (!body?.clinicId || !this.env?.DB) return json({ error: "INVALID_PARAMS" }, 400);
        const hydrated = await this.hydrateFromD1(this.env.DB, body.clinicId, { forceReload: true });
        return json({ synced: true, hydrated });
      }

      if (url.pathname === "/broadcast" && request.method === "POST") {
        const body = await request.json();
        if (body?.clinicId) {
          this.broadcastQueueUpdate(
            body.clinicId,
            body.operatingDate || currentIstDateKey(),
            body.doctorId || "",
            body.eventType || "CLINIC_STATE_UPDATED",
            body.summary || {}
          );
        }
        return json({ ok: true });
      }

      if (url.pathname === "/book-online" && request.method === "POST") {
        const body = await request.json();
        const result = await this.bookOnline(body.identity, body.input, body.options || {});
        if (!result.bookingConfirmed) {
          const status =
            result.error === "CLINIC_NOT_FOUND" ? 404 :
            result.error === "DAILY_CAPACITY_FULL" ? 409 :
            result.error === "UNAUTHENTICATED" ? 401 : 400;
          return json({ error: result.error, booking: result }, status);
        }
        return json({ booking: result, result }, 201);
      }

      if (url.pathname === "/book-walk-in" && request.method === "POST") {
        const body = await request.json();
        const result = await this.bookWalkIn(body.identity, body.input, body.options || {});
        if (!result.bookingConfirmed) {
          const status =
            result.error === "CLINIC_NOT_FOUND" ? 404 :
            result.error === "FORBIDDEN" ? 403 :
            result.error === "UNAUTHENTICATED" ? 401 :
            result.error === "DAILY_CAPACITY_FULL" ? 409 : 400;
          return json({ error: result.error, booking: result }, status);
        }
        return json({ booking: result, result }, 201);
      }

      if (url.pathname === "/reassign" && request.method === "POST") {
        const body = await request.json();
        const result = await this.reassignAppointment(body.identity, body.clinicId, body.input, body.options || {});
        return json({ reassignment: result, result });
      }

      if (url.pathname === "/call-next" && request.method === "POST") {
        const body = await request.json();
        const result = await this.callNextPatient(body.identity, body);
        return json({ called: result, result });
      }

      if (url.pathname === "/start-consultation" && request.method === "POST") {
        const body = await request.json();
        const result = await this.startConsultation(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/complete-consultation" && request.method === "POST") {
        const body = await request.json();
        const result = await this.completeConsultation(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/session-state" && request.method === "POST") {
        const body = await request.json();
        const result = await this.updateSessionState(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/mark-absent" && request.method === "POST") {
        const body = await request.json();
        const result = await this.markAbsent(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/mark-absent-returned" && request.method === "POST") {
        const body = await request.json();
        const result = await this.markAbsentReturned(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/toggle-emergency" && request.method === "POST") {
        const body = await request.json();
        const result = await this.toggleEmergencyPriority(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/doctor-location" && request.method === "POST") {
        const body = await request.json();
        const result = await this.updateDoctorLocation(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/verify-payment" && request.method === "POST") {
        const body = await request.json();
        const result = await this.verifyArrivalAndPayment(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/mark-upi-initiated" && request.method === "POST") {
        const body = await request.json();
        const result = await this.markUpiPaymentInitiated(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/cancel-appointment" && request.method === "POST") {
        const body = await request.json();
        const result = await this.cancelAppointment(body.identity, body);
        return json({ result });
      }

      if (url.pathname === "/flush-outbox" && request.method === "POST") {
        const result = await this.flushOutboxBestEffort();
        return json({ result });
      }

      return json({ error: "DO_ROUTE_NOT_FOUND" }, 404);
    } catch (err) {
      const code = err?.message || "DO_REQUEST_FAILED";
      const status =
        code === "UNAUTHENTICATED" ? 401 :
        code === "FORBIDDEN" ? 403 :
        code === "CLINIC_NOT_FOUND" || code === "APPOINTMENT_NOT_FOUND" ? 404 :
        code === "DOCTOR_ALREADY_IN_CONSULTATION" || code === "DAILY_CAPACITY_FULL" ? 409 : 400;
      return json({ error: code }, status);
    }
  }
}

