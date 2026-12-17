/**
 * D1 Outbox Consumer & Daily Register Closure Projection.
 *
 * Consumes ordered events from `ClinicQueueRoom`'s `do_outbox` inside real SQLite
 * transactions and deduplicates via `delivered_outbox_events(clinic_id, op_id)`
 * so duplicate delivery / retries / crash replays never double-apply counters or rows.
 */

export class D1OutboxConsumer {
  /**
   * @param {import('../tests/helpers/sqlite-harness.js').D1SqliteAdapter | any} d1
   * @param {{ runInTransaction: (fn: () => void) => void }} txRunner
   */
  constructor(d1, txRunner = null) {
    this.d1 = d1;
    this.txRunner = txRunner;
  }

  async applyBatch(events) {
    if (!Array.isArray(events) || events.length === 0) {
      return { ackedOpIds: [], appliedCount: 0, deduplicatedCount: 0 };
    }

    const execute = async () => {
      const ackedOpIds = [];
      let appliedCount = 0;
      let deduplicatedCount = 0;

      for (const evt of events) {
        const now = new Date().toISOString();
        const clinicId = evt.payload?.clinicId;
        if (!clinicId) throw new Error(`OUTBOX_EVENT_MISSING_CLINIC_ID:${evt.opId}`);

        const dedupInsert = await this.d1
          .prepare(
            `INSERT OR IGNORE INTO delivered_outbox_events (clinic_id, op_id, op_type, do_seq, applied_at)
             VALUES (?, ?, ?, ?, ?)`
          )
          .bind(clinicId, evt.opId, evt.opType, evt.doSeq, now)
          .run();

        if (dedupInsert.meta?.changes === 0) {
          ackedOpIds.push(evt.opId);
          deduplicatedCount += 1;
          continue;
        }

        if (evt.opType === "BOOKING_CREATED") {
          await this.applyBookingCreated(evt.payload);
        } else if (evt.opType === "APPOINTMENT_REASSIGNED") {
          await this.applyAppointmentReassigned(evt.payload);
        } else if (evt.opType === "APPOINTMENT_STATUS_UPDATED") {
          await this.applyAppointmentStatusUpdated(evt.payload);
        } else if (evt.opType === "DOCTOR_UPDATED") {
          await this.applyDoctorUpdated(evt.payload);
        } else {
          throw new Error(`UNKNOWN_OUTBOX_OP_TYPE:${evt.opType}`);
        }

        ackedOpIds.push(evt.opId);
        appliedCount += 1;
      }

      return { ackedOpIds, appliedCount, deduplicatedCount };
    };

    if (this.txRunner) {
      let txResult;
      this.txRunner.runInTransaction(() => {
        // Note: D1SqliteAdapter statements run synchronously under the hood in node:sqlite;
        // for async Cloudflare D1 batching we also support `d1.batch`.
        throw new Error("SYNC_TX_RUNNER_REQUIRES_SYNC");
      });
      return txResult;
    }

    // Use native D1 transaction / SQLite BEGIN IMMEDIATE when supported by adapter
    if (typeof this.d1.withTransaction === "function") {
      return this.d1.withTransaction(execute);
    }
    return execute();
  }

  async upsertAppointment(appt) {
    await this.d1
      .prepare(
        `INSERT INTO appointments (
          clinic_id, id, booked_by_uid, doctor_id, doctor_uid, doctor_name, doctor_specialization,
          operating_date, queue_number, queue_label, booking_ref, booking_source,
          patient_name, mobile_number, village_or_town, mobile_ownership,
          queue_status, payment_status, payment_method, advance_amount_inr, paid_amount_inr, refunded_amount_inr,
          payment_reference, payment_updated_by_uid, payment_updated_at,
          arrived, emergency_priority, absent_return_priority,
          override_used, override_type, override_reason, override_by_uid,
          idempotency_key, called_at, started_at, completed_at, cancelled_at,
          created_at, updated_at, do_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(clinic_id, id) DO UPDATE SET
          doctor_id = excluded.doctor_id,
          doctor_uid = excluded.doctor_uid,
          doctor_name = excluded.doctor_name,
          doctor_specialization = excluded.doctor_specialization,
          operating_date = excluded.operating_date,
          queue_number = excluded.queue_number,
          queue_label = excluded.queue_label,
          queue_status = excluded.queue_status,
          payment_status = excluded.payment_status,
          payment_method = excluded.payment_method,
          paid_amount_inr = excluded.paid_amount_inr,
          refunded_amount_inr = excluded.refunded_amount_inr,
          payment_reference = excluded.payment_reference,
          payment_updated_by_uid = excluded.payment_updated_by_uid,
          payment_updated_at = excluded.payment_updated_at,
          arrived = excluded.arrived,
          emergency_priority = excluded.emergency_priority,
          absent_return_priority = excluded.absent_return_priority,
          called_at = excluded.called_at,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at,
          cancelled_at = excluded.cancelled_at,
          updated_at = excluded.updated_at,
          do_seq = excluded.do_seq
        WHERE excluded.do_seq >= appointments.do_seq`
      )
      .bind(
        appt.clinic_id,
        appt.id,
        appt.booked_by_uid,
        appt.doctor_id || "",
        appt.doctor_uid || "",
        appt.doctor_name || "",
        appt.doctor_specialization || "",
        appt.operating_date,
        appt.queue_number,
        appt.queue_label || "",
        appt.booking_ref,
        appt.booking_source,
        appt.patient_name,
        appt.mobile_number,
        appt.village_or_town,
        appt.mobile_ownership,
        appt.queue_status,
        appt.payment_status,
        appt.payment_method,
        appt.advance_amount_inr || 0,
        appt.paid_amount_inr || 0,
        appt.refunded_amount_inr || 0,
        appt.payment_reference || "",
        appt.payment_updated_by_uid || "",
        appt.payment_updated_at || null,
        appt.arrived || 0,
        appt.emergency_priority || 0,
        appt.absent_return_priority || 0,
        appt.override_used || 0,
        appt.override_type || "NONE",
        appt.override_reason || "",
        appt.override_by_uid || "",
        appt.idempotency_key,
        appt.called_at || null,
        appt.started_at || null,
        appt.completed_at || null,
        appt.cancelled_at || null,
        appt.created_at,
        appt.updated_at,
        appt.do_seq || 0
      )
      .run();
  }

  async syncCounters(counters) {
    for (const c of counters || []) {
      await this.d1
        .prepare(
          `INSERT INTO queue_counters (
            clinic_id, counter_id, doctor_id, date_key, last_queue_number, total_issued_count, last_appointment_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(clinic_id, counter_id) DO UPDATE SET
            last_queue_number = MAX(queue_counters.last_queue_number, excluded.last_queue_number),
            total_issued_count = MAX(queue_counters.total_issued_count, excluded.total_issued_count),
            last_appointment_id = CASE
              WHEN excluded.last_queue_number >= queue_counters.last_queue_number AND excluded.last_appointment_id != ''
              THEN excluded.last_appointment_id
              ELSE queue_counters.last_appointment_id
            END,
            updated_at = excluded.updated_at`
        )
        .bind(
          c.clinic_id,
          c.counter_id,
          c.doctor_id || "",
          c.date_key,
          c.last_queue_number || 0,
          c.total_issued_count || 0,
          c.last_appointment_id || "",
          c.updated_at
        )
        .run();
    }
  }

  async insertIdempotency(idem) {
    if (!idem) return;
    await this.d1
      .prepare(
        `INSERT OR IGNORE INTO booking_idempotency (
          clinic_id, idempotency_key, date_key, doctor_id, appointment_id,
          queue_number, queue_label, booking_ref, booked_by_uid, request_type, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        idem.clinic_id,
        idem.idempotency_key,
        idem.date_key,
        idem.doctor_id || "",
        idem.appointment_id,
        idem.queue_number,
        idem.queue_label || "",
        idem.booking_ref || "",
        idem.booked_by_uid,
        idem.request_type,
        idem.created_at
      )
      .run();
  }

  async insertAuditLog(auditLog) {
    if (!auditLog) return;
    await this.d1
      .prepare(
        `INSERT OR IGNORE INTO audit_logs (
          clinic_id, id, actor_uid, actor_role, action, target_id, details,
          from_doctor_id, to_doctor_id, from_operating_date, to_operating_date,
          from_queue_label, to_queue_label, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        auditLog.clinic_id,
        auditLog.id,
        auditLog.actor_uid,
        auditLog.actor_role,
        auditLog.action,
        auditLog.target_id,
        auditLog.details,
        auditLog.from_doctor_id || null,
        auditLog.to_doctor_id || null,
        auditLog.from_operating_date || null,
        auditLog.to_operating_date || null,
        auditLog.from_queue_label || null,
        auditLog.to_queue_label || null,
        auditLog.created_at
      )
      .run();
  }

  async applyBookingCreated(payload) {
    await this.upsertAppointment(payload.appointment);
    await this.syncCounters(payload.counters);
    await this.insertIdempotency(payload.idempotency);
    await this.insertAuditLog(payload.auditLog);
  }

  async applyAppointmentReassigned(payload) {
    await this.upsertAppointment(payload.appointment);
    const r = payload.reassignment;
    await this.d1
      .prepare(
        `INSERT OR IGNORE INTO appointment_reassignments (
          id, clinic_id, appointment_id,
          from_doctor_id, from_doctor_name, from_operating_date, from_queue_number, from_queue_label,
          to_doctor_id, to_doctor_name, to_operating_date, to_queue_number, to_queue_label,
          reason, actor_uid, request_id, changed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        r.id,
        r.clinic_id,
        r.appointment_id,
        r.from_doctor_id,
        r.from_doctor_name,
        r.from_operating_date,
        r.from_queue_number,
        r.from_queue_label,
        r.to_doctor_id,
        r.to_doctor_name,
        r.to_operating_date,
        r.to_queue_number,
        r.to_queue_label,
        r.reason,
        r.actor_uid,
        r.request_id,
        r.changed_at
      )
      .run();
    await this.syncCounters(payload.counters);
    await this.insertIdempotency(payload.idempotency);
    await this.insertAuditLog(payload.auditLog);
  }

  async applyClinicPatch(clinicId, p) {
    if (!p || !clinicId) return;
    await this.d1
      .prepare(
        `UPDATE clinics SET
          consultation_status = COALESCE(?, consultation_status),
          active_operating_date = COALESCE(?, active_operating_date),
          current_queue_number = COALESCE(?, current_queue_number),
          current_appointment_id = COALESCE(?, current_appointment_id),
          extended_hours_note = COALESCE(?, extended_hours_note),
          doctor_location_status = COALESCE(?, doctor_location_status),
          updated_at = COALESCE(?, updated_at)
         WHERE id = ?`
      )
      .bind(
        p.consultation_status ?? null,
        p.active_operating_date ?? null,
        p.current_queue_number ?? null,
        p.current_appointment_id ?? null,
        p.extended_hours_note ?? null,
        p.doctor_location_status ?? null,
        p.updated_at ?? null,
        clinicId
      )
      .run();
  }

  async applyDoctorPatch(clinicId, p) {
    if (!p || !clinicId || !p.doctor_id) return;
    await this.d1
      .prepare(
        `UPDATE doctors SET
          current_location_status = COALESCE(?, current_location_status),
          consultation_status = COALESCE(?, consultation_status),
          active_operating_date = COALESCE(?, active_operating_date),
          current_queue_number = COALESCE(?, current_queue_number),
          current_appointment_id = COALESCE(?, current_appointment_id),
          extended_hours_note = COALESCE(?, extended_hours_note),
          updated_at = COALESCE(?, updated_at)
         WHERE clinic_id = ? AND doctor_id = ?`
      )
      .bind(
        p.current_location_status ?? null,
        p.consultation_status ?? null,
        p.active_operating_date ?? null,
        p.current_queue_number ?? null,
        p.current_appointment_id ?? null,
        p.extended_hours_note ?? null,
        p.updated_at ?? null,
        clinicId,
        p.doctor_id
      )
      .run();
  }

  async applyAppointmentStatusUpdated(payload) {
    if (payload.previousAppointment) {
      await this.upsertAppointment(payload.previousAppointment);
    }
    if (payload.appointment) {
      await this.upsertAppointment(payload.appointment);
    }
    if (payload.doctorPatch) {
      await this.applyDoctorPatch(payload.clinicId, payload.doctorPatch);
    }
    if (payload.clinicPatch) {
      await this.applyClinicPatch(payload.clinicId, payload.clinicPatch);
    }
    await this.insertAuditLog(payload.auditLog);
  }

  async applyDoctorUpdated(payload) {
    if (payload.doctorPatch) {
      await this.applyDoctorPatch(payload.clinicId, payload.doctorPatch);
    }
    if (payload.clinicPatch) {
      await this.applyClinicPatch(payload.clinicId, payload.clinicPatch);
    }
    await this.insertAuditLog(payload.auditLog);
  }
}

/**
 * Closes a clinic's daily register in D1 only after verifying the DO outbox is drained.
 */
export async function closeDailyRegister(d1, queueRoom, { clinicId, operatingDate, actorUid, actorRole = "RECEPTIONIST" }) {
  if (typeof queueRoom.flushOutboxBestEffort === "function") {
    await queueRoom.flushOutboxBestEffort();
    if (queueRoom.getPendingOutboxCount() > 0) {
      throw new Error("OUTBOX_PENDING_FOR_DAILY_CLOSE");
    }
  } else if (typeof queueRoom.fetch === "function") {
    const flushRes = await queueRoom.fetch(new Request("https://internal/flush-outbox", { method: "POST" }));
    if (!flushRes.ok) {
      throw new Error("OUTBOX_PENDING_FOR_DAILY_CLOSE");
    }
    const flushData = await flushRes.json().catch(() => ({}));
    if (Number(flushData?.result?.pending || 0) > 0) {
      throw new Error("OUTBOX_PENDING_FOR_DAILY_CLOSE");
    }
  }

  const runClose = async () => {
    const existing = await d1
      .prepare("SELECT * FROM daily_register_closures WHERE clinic_id = ? AND operating_date = ?")
      .bind(clinicId, operatingDate)
      .first();
    if (existing) {
      return { alreadyClosed: true, closure: existing };
    }

    const summary = await d1
      .prepare(
        `SELECT
          COUNT(*) AS total_appointments,
          COALESCE(SUM(CASE WHEN payment_status = 'VERIFIED' THEN paid_amount_inr ELSE 0 END), 0) AS gross_verified,
          COALESCE(SUM(CASE WHEN payment_status = 'VERIFIED' AND payment_method = 'CASH' THEN paid_amount_inr ELSE 0 END), 0) AS verified_cash,
          COALESCE(SUM(CASE WHEN payment_status = 'VERIFIED' AND payment_method = 'UPI' THEN paid_amount_inr ELSE 0 END), 0) AS verified_upi,
          COALESCE(SUM(refunded_amount_inr), 0) AS refunded_inr
         FROM appointments
         WHERE clinic_id = ? AND operating_date = ?`
      )
      .bind(clinicId, operatingDate)
      .first();

    const netVerified = Math.max(0, Number(summary.gross_verified || 0) - Number(summary.refunded_inr || 0));
    const now = new Date().toISOString();
    const auditLogId = `daily-close-${operatingDate}`;
    const details = `Closed daily register for ${operatingDate}: total=${summary.total_appointments}, netVerifiedInr=${netVerified}`;

    await d1
      .prepare(
        `INSERT INTO audit_logs (clinic_id, id, actor_uid, actor_role, action, target_id, details, created_at)
         VALUES (?, ?, ?, ?, 'CLOSE_DAILY_REGISTER', ?, ?, ?)`
      )
      .bind(clinicId, auditLogId, actorUid, actorRole, operatingDate, details, now)
      .run();

    await d1
      .prepare(
        `INSERT INTO daily_register_closures (
          clinic_id, operating_date, closed_by_uid, audit_log_id,
          total_appointments, net_verified_inr, verified_cash_inr, verified_upi_inr, refunded_inr,
          details, closed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        clinicId,
        operatingDate,
        actorUid,
        auditLogId,
        summary.total_appointments || 0,
        netVerified,
        summary.verified_cash || 0,
        summary.verified_upi || 0,
        summary.refunded_inr || 0,
        details,
        now
      )
      .run();

    const closure = await d1
      .prepare("SELECT * FROM daily_register_closures WHERE clinic_id = ? AND operating_date = ?")
      .bind(clinicId, operatingDate)
      .first();
    return { alreadyClosed: false, closure };
  };

  if (typeof d1.withTransaction === "function") {
    return d1.withTransaction(runClose);
  }
  return runClose();
}
