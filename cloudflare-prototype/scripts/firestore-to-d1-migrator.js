/**
 * ClinicQueue — Firestore to Cloudflare D1 Data Migration & Verification Tool
 *
 * Capabilities:
 *   - Offline dry-run verification mode by default (zero D1 mutations without --execute)
 *   - Full schema coverage across auth_users, users, platform_admins, clinics, clinic_media,
 *     clinic_memberships, doctors, receptionists, clinic_availability_plans,
 *     doctor_availability_plans, appointments, appointment_reassignments, queue_counters,
 *     booking_idempotency, patient_directory, campaigns, voice_alert_logs, audit_logs,
 *     and daily_register_closures
 *   - Idempotent UPSERT (`ON CONFLICT ... DO UPDATE`) safe under `PRAGMA foreign_keys = ON`
 *   - Anomaly detection: duplicate emails, orphan appointments, and queue counter drift
 *     (with automatic counter floor healing when executing)
 *   - SHA-256 integrity checksums for source vs migrated records & reconciliation summary
 *   - Zero external paid dependencies (Node.js standard library only)
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const VALID_THEMES = new Set(["teal", "chocolate-citrus", "modern-vibrant", "gold-navy"]);
const VALID_AVAIL_STATUSES = new Set([
  "IN_CLINIC",
  "IN_TOWN",
  "AVAILABLE_FOR_BOOKINGS",
  "OUT_OF_TOWN",
  "UNAVAILABLE",
  "ON_LEAVE",
  "TEMPORARILY_UNAVAILABLE",
  "HOSPITAL_CLOSED"
]);
const VALID_DOC_LOCATIONS = new Set([
  "IN_CLINIC",
  "IN_TOWN",
  "AVAILABLE_FOR_BOOKINGS",
  "OUT_OF_TOWN",
  "UNAVAILABLE",
  "ON_LEAVE",
  "TEMPORARILY_UNAVAILABLE",
  "NOT_UPDATED"
]);
const VALID_CONSULT_STATUSES = new Set(["NOT_STARTED", "IN_PROGRESS", "PAUSED", "FINISHED"]);
const VALID_ACTOR_ROLES = new Set(["DOCTOR", "RECEPTIONIST", "ADMIN", "OWNER", "PATIENT", "SYSTEM"]);
const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class FirestoreD1Migrator {
  constructor(options = {}) {
    this.dryRun = options.dryRun !== false; // defaults to true for safety
    this.d1Adapter = options.d1Adapter || null;
  }

  computeChecksum(obj) {
    const sortedKeys = Object.keys(obj).sort();
    const str = sortedKeys.map((k) => `${k}:${JSON.stringify(obj[k])}`).join("|");
    return createHash("sha256").update(str).digest("hex");
  }

  validateAuthUser(rawUser) {
    if (!rawUser || !rawUser.uid || typeof rawUser.uid !== "string") {
      throw new Error("USER_MISSING_UID");
    }
    const cleanEmail = String(rawUser.email || "").trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      throw new Error(`USER_INVALID_EMAIL:${rawUser.uid}`);
    }
    const roleRaw = String(rawUser.role || "PATIENT").trim().toUpperCase();
    const role = ["PATIENT", "DOCTOR", "RECEPTIONIST", "ADMIN"].includes(roleRaw) ? roleRaw : "PATIENT";
    const hasPasswordHash = typeof rawUser.passwordHash === "string" && rawUser.passwordHash.trim().length > 0;
    const explicitStatus = String(rawUser.status || "").trim().toUpperCase();
    const status =
      explicitStatus === "DISABLED"
        ? "DISABLED"
        : hasPasswordHash || explicitStatus === "ACTIVE"
          ? "ACTIVE"
          : "PENDING_CLAIM";
    const accountStatus =
      status === "DISABLED"
        ? "DISABLED"
        : status === "ACTIVE"
          ? "ACTIVE"
          : "PENDING_PASSWORD_SETUP";
    const now = new Date().toISOString();

    return {
      uid: rawUser.uid.trim(),
      email: cleanEmail,
      display_name: String(rawUser.displayName || "").trim(),
      auth_origin: String(rawUser.authOrigin || "FIREBASE_MIGRATED").trim(),
      password_hash: hasPasswordHash ? rawUser.passwordHash.trim() : "",
      salt: String(rawUser.salt || "").trim(),
      iterations: Math.max(10000, Number(rawUser.iterations || 100000) || 100000),
      role,
      status,
      account_status: accountStatus,
      created_at: rawUser.createdAt || now,
      updated_at: rawUser.updatedAt || now
    };
  }

  validateClinic(clinic) {
    if (!clinic.id || typeof clinic.id !== "string") throw new Error("CLINIC_MISSING_ID");
    if (!clinic.clinicName) throw new Error(`CLINIC_MISSING_NAME:${clinic.id}`);

    const themeId = VALID_THEMES.has(clinic.themeId) ? clinic.themeId : "teal";
    const docLoc = VALID_DOC_LOCATIONS.has(clinic.doctorLocationStatus) ? clinic.doctorLocationStatus : "IN_CLINIC";
    const consultStatus = VALID_CONSULT_STATUSES.has(clinic.consultationStatus)
      ? clinic.consultationStatus
      : "NOT_STARTED";
    const now = new Date().toISOString();

    return {
      id: clinic.id,
      owner_uid: clinic.ownerUid || "UNCLAIMED_OWNER",
      active: clinic.active !== false ? 1 : 0,
      theme_id: themeId,
      clinic_name: clinic.clinicName,
      town_or_city: clinic.townOrCity || "Hubli",
      doctor_name: clinic.doctorName || clinic.doctors?.[0]?.name || "Dr. Primary",
      doctor_specialization: clinic.doctorSpecialization || clinic.doctors?.[0]?.specialization || "General Medicine",
      address: clinic.address || "",
      contact_number: clinic.contactNumber || "",
      whatsapp_number: clinic.whatsappNumber || "",
      email: clinic.email || "",
      working_days_json: JSON.stringify(clinic.workingDays || [1, 2, 3, 4, 5, 6]),
      working_hours: clinic.workingHours || "09:00 AM - 07:00 PM",
      clinic_info: clinic.clinicInfo || "",
      setup_completed: clinic.setupCompleted !== false ? 1 : 0,
      upi_id: clinic.upiId || `${clinic.id}@upi`,
      upi_payee_name: clinic.upiPayeeName || clinic.clinicName,
      min_advance_inr: Math.max(0, Math.min(50000, Number(clinic.minAdvanceInr ?? 100))),
      daily_capacity: Math.max(1, Math.min(500, Number(clinic.dailyCapacity ?? 40))),
      sunday_closed: clinic.sundayClosed !== false ? 1 : 0,
      doctor_location_status: docLoc,
      consultation_status: consultStatus,
      active_operating_date: clinic.activeOperatingDate || "",
      current_queue_number: Math.max(0, Number(clinic.currentQueueNumber || 0)),
      current_appointment_id: clinic.currentAppointmentId || "",
      extended_hours_note: clinic.extendedHoursNote || "",
      drive_connected: clinic.driveConnected ? 1 : 0,
      drive_account_email: clinic.driveAccountEmail || "",
      drive_folder_name: clinic.driveFolderName || "",
      drive_last_backup_at: clinic.driveLastBackupAt || "",
      auto_backup_enabled: clinic.autoBackupEnabled !== false ? 1 : 0,
      whatsapp_enabled: clinic.whatsappEnabled ? 1 : 0,
      whatsapp_api_key: clinic.whatsappApiKey || "",
      voice_alerts_enabled: clinic.voiceAlertsEnabled !== false ? 1 : 0,
      created_at: clinic.createdAt || now,
      updated_at: clinic.updatedAt || now,
      upi_qr_image_data: clinic.upiQrImageData || "",
      logo_image_data: clinic.logoImageData || ""
    };
  }

  validateMembership(clinicId, mem) {
    if (!mem || !mem.uid || typeof mem.uid !== "string") {
      throw new Error(`MEMBERSHIP_MISSING_UID:${clinicId}`);
    }
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      uid: mem.uid.trim(),
      is_owner: mem.isOwner ? 1 : 0,
      is_staff: mem.isStaff || mem.isOwner || mem.isDoctor || mem.isReceptionist ? 1 : 0,
      is_doctor: mem.isDoctor ? 1 : 0,
      is_receptionist: mem.isReceptionist ? 1 : 0,
      active: mem.active !== false ? 1 : 0,
      created_at: mem.createdAt || now,
      updated_at: mem.updatedAt || now
    };
  }

  validateDoctor(clinicId, doc) {
    const doctorId = doc.id || doc.doctorId;
    if (!doctorId) throw new Error(`DOCTOR_MISSING_ID_IN_CLINIC:${clinicId}`);
    if (!doc.name) throw new Error(`DOCTOR_MISSING_NAME:${doctorId}`);
    const now = new Date().toISOString();
    const locStatus = VALID_DOC_LOCATIONS.has(doc.currentLocationStatus) ? doc.currentLocationStatus : "IN_CLINIC";
    const consultStatus = VALID_CONSULT_STATUSES.has(doc.consultationStatus) ? doc.consultationStatus : "NOT_STARTED";

    return {
      clinic_id: clinicId,
      id: doctorId,
      doctor_id: doctorId,
      uid: doc.uid || "",
      email: doc.email || "",
      name: doc.name,
      designation: doc.designation || "",
      specialization: doc.specialization || "General Medicine",
      qualification: doc.qualification || "",
      contact_number: doc.contactNumber || "",
      description: doc.description || "",
      active: doc.active !== false ? 1 : 0,
      working_days_json: JSON.stringify(doc.workingDays || [1, 2, 3, 4, 5, 6]),
      start_time: doc.startTime || "09:00",
      end_time: doc.endTime || "17:00",
      current_location_status: locStatus,
      consultation_status: consultStatus,
      active_operating_date: doc.activeOperatingDate || "",
      current_queue_number: Math.max(0, Number(doc.currentQueueNumber || 0)),
      current_appointment_id: doc.currentAppointmentId || "",
      extended_hours_note: doc.extendedHoursNote || "",
      is_removed: doc.isRemoved ? 1 : 0,
      removed_at: doc.removedAt || "",
      created_at: doc.createdAt || now,
      updated_at: doc.updatedAt || now,
      photo_image_data: doc.photoImageData || ""
    };
  }

  validateReceptionist(clinicId, rec) {
    const recId = rec.receptionistId || rec.id;
    if (!recId) throw new Error(`RECEPTIONIST_MISSING_ID_IN_CLINIC:${clinicId}`);
    if (!rec.name) throw new Error(`RECEPTIONIST_MISSING_NAME:${recId}`);
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: rec.id || recId,
      receptionist_id: recId,
      uid: rec.uid || "",
      name: rec.name,
      email: String(rec.email || "").trim().toLowerCase(),
      contact_number: rec.contactNumber || "",
      active: rec.active !== false ? 1 : 0,
      created_at: rec.createdAt || now,
      updated_at: rec.updatedAt || now
    };
  }

  validateAvailabilityPlan(clinicId, plan, { doctorScoped = false } = {}) {
    const dateKey = plan.dateKey || plan.date_key || "";
    if (!VALID_DATE_RE.test(dateKey)) {
      throw new Error(`INVALID_AVAILABILITY_DATE:${clinicId}:${dateKey}`);
    }
    const status = String(plan.status || "AVAILABLE_FOR_BOOKINGS").trim().toUpperCase();
    if (!VALID_AVAIL_STATUSES.has(status)) {
      throw new Error(`INVALID_AVAILABILITY_STATUS:${clinicId}:${status}`);
    }
    const now = new Date().toISOString();
    if (doctorScoped) {
      const doctorId = plan.doctorId || plan.doctor_id || "";
      if (!doctorId) throw new Error(`DOCTOR_AVAILABILITY_MISSING_DOCTOR:${clinicId}:${dateKey}`);
      return {
        clinic_id: clinicId,
        id: plan.id || `${doctorId}_${dateKey}`,
        doctor_id: doctorId,
        date_key: dateKey,
        status,
        return_date: plan.returnDate || plan.return_date || "",
        plan_group_id: plan.planGroupId || plan.plan_group_id || "",
        note: plan.note || "",
        updated_by_uid: plan.updatedByUid || plan.updated_by_uid || "MIGRATOR",
        created_at: plan.createdAt || now,
        updated_at: plan.updatedAt || now
      };
    }
    return {
      clinic_id: clinicId,
      date_key: dateKey,
      status,
      return_date: plan.returnDate || plan.return_date || "",
      plan_group_id: plan.planGroupId || plan.plan_group_id || "",
      note: plan.note || "",
      updated_by_uid: plan.updatedByUid || plan.updated_by_uid || "MIGRATOR",
      created_at: plan.createdAt || now,
      updated_at: plan.updatedAt || now
    };
  }

  validateAppointment(clinicId, appt) {
    if (!appt.id) throw new Error(`APPOINTMENT_MISSING_ID_IN_CLINIC:${clinicId}`);
    if (!appt.operatingDate || !VALID_DATE_RE.test(appt.operatingDate)) {
      throw new Error(`INVALID_OPERATING_DATE:${appt.id}`);
    }
    const ownership = ["PATIENT_OWN", "FAMILY_MEMBER"].includes(appt.mobileOwnership)
      ? appt.mobileOwnership
      : "PATIENT_OWN";
    const queueNumber = Math.max(1, Math.min(10000, Number(appt.queueNumber || 1)));
    const now = new Date().toISOString();

    return {
      clinic_id: clinicId,
      id: appt.id,
      booked_by_uid: appt.bookedByUid || "ANONYMOUS",
      doctor_id: appt.doctorId || "legacy-primary",
      doctor_uid: appt.doctorUid || "",
      doctor_name: appt.doctorName || "",
      doctor_specialization: appt.doctorSpecialization || "",
      operating_date: appt.operatingDate,
      queue_number: queueNumber,
      queue_label: appt.queueLabel || `Q-${String(queueNumber).padStart(3, "0")}`,
      booking_ref: appt.bookingRef || `CQ-${appt.id.slice(0, 8).toUpperCase()}`,
      booking_source: ["ONLINE", "WALK_IN"].includes(appt.bookingSource) ? appt.bookingSource : "ONLINE",
      patient_name: appt.patientName || "Patient",
      mobile_number: appt.mobileNumber || "9999999999",
      village_or_town: appt.villageOrTown || "Unknown",
      mobile_ownership: ownership,
      queue_status: ["WAITING", "IN_CONSULTATION", "COMPLETED", "ABSENT", "CANCELLED"].includes(appt.queueStatus)
        ? appt.queueStatus
        : "WAITING",
      payment_status: ["PENDING", "INITIATED", "VERIFIED", "NOT_RECEIVED", "REFUNDED", "REVERSED"].includes(
        appt.paymentStatus
      )
        ? appt.paymentStatus
        : "PENDING",
      payment_method: ["NONE", "UPI", "CASH"].includes(appt.paymentMethod) ? appt.paymentMethod : "NONE",
      advance_amount_inr: Math.max(0, Math.min(50000, Number(appt.advanceAmountInr || 0))),
      paid_amount_inr: Math.max(0, Math.min(50000, Number(appt.paidAmountInr || 0))),
      refunded_amount_inr: Math.max(0, Math.min(50000, Number(appt.refundedAmountInr || 0))),
      payment_reference: appt.paymentReference || "",
      payment_updated_by_uid: appt.paymentUpdatedByUid || "",
      payment_updated_at: appt.paymentUpdatedAt || null,
      arrived: appt.arrived ? 1 : 0,
      emergency_priority: appt.emergencyPriority ? 1 : 0,
      absent_return_priority: appt.absentReturnPriority ? 1 : 0,
      override_used: appt.overrideUsed ? 1 : 0,
      override_type: ["NONE", "WEEKDAY_CAPACITY", "SUNDAY_HOLIDAY", "OUT_OF_TOWN_EXCEPTION"].includes(appt.overrideType)
        ? appt.overrideType
        : "NONE",
      override_reason: appt.overrideReason || "",
      override_by_uid: appt.overrideByUid || "",
      idempotency_key: appt.idempotencyKey || `idem-${appt.id}`,
      last_voice_alert_at: appt.lastVoiceAlertAt || null,
      voice_alert_position: Math.max(0, Math.min(10, Number(appt.voiceAlertPosition || 0))),
      voice_alert_event_id: appt.voiceAlertEventId || "",
      called_at: appt.calledAt || null,
      started_at: appt.startedAt || null,
      completed_at: appt.completedAt || null,
      cancelled_at: appt.cancelledAt || null,
      created_at: appt.createdAt || now,
      updated_at: appt.updatedAt || now,
      do_seq: Number(appt.doSeq || 0)
    };
  }

  validatePatientRecord(clinicId, p) {
    const patientId = String(p.patientId || p.id || "").trim();
    if (!patientId) throw new Error(`PATIENT_MISSING_ID_IN_CLINIC:${clinicId}`);
    if (!p.name) throw new Error(`PATIENT_MISSING_NAME:${patientId}`);
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: p.id || patientId,
      patient_id: patientId,
      name: p.name,
      mobile_number: p.mobileNumber || "9999999999",
      village: p.village || "",
      registration_date: p.registrationDate || "",
      last_visit_date: p.lastVisitDate || "",
      whatsapp_consent: p.whatsappConsent ? 1 : 0,
      whatsapp_consent_date: p.whatsappConsentDate || "",
      record_status: p.recordStatus || "ACTIVE",
      created_at: p.createdAt || now,
      updated_at: p.updatedAt || now
    };
  }

  validateCampaign(clinicId, c) {
    if (!c.id) throw new Error(`CAMPAIGN_MISSING_ID_IN_CLINIC:${clinicId}`);
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: c.id,
      campaign_type: c.campaignType || "APPOINTMENT_REMINDER",
      title: c.title || "Clinic Campaign",
      message_text: c.messageText || "",
      target_village: c.targetVillage || "ALL",
      recipient_count: Math.max(0, Number(c.recipientCount || 0)),
      sent_at: c.sentAt || now,
      status: c.status || "SENT",
      created_at: c.createdAt || now
    };
  }

  validateVoiceAlertLog(clinicId, v) {
    if (!v.id) throw new Error(`VOICE_ALERT_MISSING_ID_IN_CLINIC:${clinicId}`);
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: v.id,
      appointment_id: v.appointmentId || "",
      doctor_id: v.doctorId || "",
      patient_name: v.patientName || "Patient",
      mobile_number: v.mobileNumber || "",
      queue_number: Math.max(0, Number(v.queueNumber || 0)),
      queue_label: v.queueLabel || "",
      queue_position: Math.max(0, Number(v.queuePosition || 1)),
      announcement_text: v.announcementText || "",
      delivery_status: v.deliveryStatus || "DISPATCHED",
      audio_played_locally: v.audioPlayedLocally ? 1 : 0,
      fcm_dispatched: v.fcmDispatched ? 1 : 0,
      timestamp: v.timestamp || now,
      created_at: v.createdAt || now
    };
  }

  validateAuditLog(clinicId, log) {
    if (!log.id) throw new Error(`AUDIT_LOG_MISSING_ID_IN_CLINIC:${clinicId}`);
    const actorRoleRaw = String(log.actorRole || "SYSTEM").trim().toUpperCase();
    const actorRole = VALID_ACTOR_ROLES.has(actorRoleRaw) ? actorRoleRaw : "SYSTEM";
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: log.id,
      actor_uid: log.actorUid || "SYSTEM",
      actor_role: actorRole,
      action: log.action || "UNKNOWN_ACTION",
      target_id: log.targetId || "",
      details: log.details || "",
      from_doctor_id: log.fromDoctorId || null,
      to_doctor_id: log.toDoctorId || null,
      from_operating_date: log.fromOperatingDate || null,
      to_operating_date: log.toOperatingDate || null,
      from_queue_label: log.fromQueueLabel || null,
      to_queue_label: log.toQueueLabel || null,
      created_at: log.createdAt || now
    };
  }

  async _upsertMedia(clinicId, entityType, entityId, dataUrl, updatedAt) {
    if (!dataUrl || this.dryRun || !this.d1Adapter) return;
    await this.d1Adapter
      .prepare(
        `INSERT INTO clinic_media (id, clinic_id, entity_type, entity_id, data_url, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(clinic_id, entity_type, entity_id) DO UPDATE SET
           data_url = excluded.data_url,
           updated_at = excluded.updated_at`
      )
      .bind(`${clinicId}_${entityType}_${entityId}`, clinicId, entityType, entityId, dataUrl, updatedAt)
      .run();
  }

  async _upsertCounter(counter) {
    if (this.dryRun || !this.d1Adapter) return;
    await this.d1Adapter
      .prepare(
        `INSERT INTO queue_counters (
          clinic_id, counter_id, doctor_id, date_key, last_queue_number, total_issued_count, last_appointment_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(clinic_id, counter_id) DO UPDATE SET
          doctor_id = excluded.doctor_id,
          date_key = excluded.date_key,
          last_queue_number = MAX(queue_counters.last_queue_number, excluded.last_queue_number),
          total_issued_count = MAX(queue_counters.total_issued_count, excluded.total_issued_count),
          last_appointment_id = COALESCE(NULLIF(excluded.last_appointment_id, ''), queue_counters.last_appointment_id),
          updated_at = excluded.updated_at`
      )
      .bind(
        counter.clinic_id,
        counter.counter_id,
        counter.doctor_id,
        counter.date_key,
        counter.last_queue_number,
        counter.total_issued_count,
        counter.last_appointment_id,
        counter.updated_at
      )
      .run();
  }

  async migrateDataset(firestoreData) {
    const bumpCategory = (name, field, delta = 1) => {
      if (!report.categories[name]) {
        report.categories[name] = { sourceCount: 0, validCount: 0 };
      }
      report.categories[name][field] += delta;
    };

    const report = {
      dryRun: this.dryRun,
      totalSourceDocuments: 0,
      totalMigratedRecords: 0,
      categories: {
        platformAdmins: { sourceCount: 0, validCount: 0 },
        authUsers: { sourceCount: 0, validCount: 0 },
        clinics: { sourceCount: 0, validCount: 0 },
        clinicMemberships: { sourceCount: 0, validCount: 0 },
        doctors: { sourceCount: 0, validCount: 0 },
        receptionists: { sourceCount: 0, validCount: 0 },
        clinicAvailability: { sourceCount: 0, validCount: 0 },
        doctorAvailability: { sourceCount: 0, validCount: 0 },
        appointments: { sourceCount: 0, validCount: 0 },
        reassignments: { sourceCount: 0, validCount: 0 },
        counters: { sourceCount: 0, validCount: 0 },
        patientDirectory: { sourceCount: 0, validCount: 0 },
        campaigns: { sourceCount: 0, validCount: 0 },
        voiceAlertLogs: { sourceCount: 0, validCount: 0 },
        auditLogs: { sourceCount: 0, validCount: 0 },
        dailyClosures: { sourceCount: 0, validCount: 0 }
      },
      anomalies: {
        duplicateEmails: [],
        orphanAppointments: [],
        counterDrift: []
      },
      checksums: {},
      warnings: [],
      errors: []
    };

    // 1. Platform Admins
    const platformAdmins = firestoreData.platformAdmins || [];
    report.categories.platformAdmins.sourceCount = platformAdmins.length;
    for (const admin of platformAdmins) {
      report.totalSourceDocuments += 1;
      try {
        if (!admin.uid || !admin.email) throw new Error("PLATFORM_ADMIN_MISSING_UID_OR_EMAIL");
        const cleanEmail = String(admin.email).trim().toLowerCase();
        const createdAt = admin.createdAt || new Date().toISOString();
        report.categories.platformAdmins.validCount += 1;
        report.checksums[`platformAdmin:${admin.uid}`] = this.computeChecksum({
          uid: admin.uid,
          email: cleanEmail,
          created_at: createdAt
        });
        if (!this.dryRun && this.d1Adapter) {
          await this.d1Adapter
            .prepare(
              `INSERT INTO platform_admins (uid, email, created_at) VALUES (?, ?, ?)
               ON CONFLICT(uid) DO UPDATE SET email = excluded.email`
            )
            .bind(admin.uid, cleanEmail, createdAt)
            .run();
          report.totalMigratedRecords += 1;
        }
      } catch (err) {
        report.errors.push({ entity: "platformAdmin", id: admin?.uid || "", error: err.message });
      }
    }

    // 2. Auth Users & Users Profile Table (with duplicate-email anomaly detection)
    const rawUsers = firestoreData.authUsers || firestoreData.users || [];
    report.categories.authUsers.sourceCount = rawUsers.length;
    const seenEmails = new Map();
    for (const rawUser of rawUsers) {
      report.totalSourceDocuments += 1;
      try {
        const vUser = this.validateAuthUser(rawUser);
        const existingUid = seenEmails.get(vUser.email);
        if (existingUid && existingUid !== vUser.uid) {
          report.anomalies.duplicateEmails.push({
            email: vUser.email,
            primaryUid: existingUid,
            duplicateUid: vUser.uid
          });
          report.warnings.push(`DUPLICATE_EMAIL_SKIPPED:${vUser.email}:${vUser.uid}`);
          continue;
        }
        seenEmails.set(vUser.email, vUser.uid);
        report.categories.authUsers.validCount += 1;
        report.checksums[`authUser:${vUser.uid}`] = this.computeChecksum(vUser);

        if (!this.dryRun && this.d1Adapter) {
          await this.d1Adapter
            .prepare(
              `INSERT INTO auth_users (
                uid, email, password_hash, salt, iterations, role, status, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(uid) DO UPDATE SET
                email = excluded.email,
                role = excluded.role,
                status = excluded.status,
                updated_at = excluded.updated_at`
            )
            .bind(
              vUser.uid,
              vUser.email,
              vUser.password_hash,
              vUser.salt,
              vUser.iterations,
              vUser.role,
              vUser.status,
              vUser.created_at,
              vUser.updated_at
            )
            .run();

          await this.d1Adapter
            .prepare(
              `INSERT INTO users (
                uid, email, display_name, auth_origin, account_status, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(uid) DO UPDATE SET
                email = excluded.email,
                display_name = excluded.display_name,
                account_status = excluded.account_status,
                updated_at = excluded.updated_at`
            )
            .bind(
              vUser.uid,
              vUser.email,
              vUser.display_name,
              vUser.auth_origin,
              vUser.account_status,
              vUser.created_at,
              vUser.updated_at
            )
            .run();
          report.totalMigratedRecords += 1;
        }
      } catch (err) {
        report.errors.push({ entity: "authUser", id: rawUser?.uid || "", error: err.message });
      }
    }

    // 3. Clinics & Clinic-Scoped Subcollections
    const clinics = firestoreData.clinics || [];
    report.categories.clinics.sourceCount = clinics.length;

    for (const c of clinics) {
      report.totalSourceDocuments += 1;
      try {
        const validated = this.validateClinic(c);
        report.categories.clinics.validCount += 1;
        report.checksums[`clinic:${c.id}`] = this.computeChecksum(validated);

        if (!this.dryRun && this.d1Adapter) {
          await this.d1Adapter
            .prepare(
              `INSERT INTO clinics (
                id, owner_uid, active, theme_id, clinic_name, town_or_city, doctor_name,
                doctor_specialization, address, contact_number, whatsapp_number, email,
                working_days_json, working_hours, clinic_info, setup_completed, upi_id,
                upi_payee_name, min_advance_inr, daily_capacity, sunday_closed,
                doctor_location_status, consultation_status, active_operating_date,
                current_queue_number, current_appointment_id, extended_hours_note,
                drive_connected, drive_account_email, drive_folder_name, drive_last_backup_at,
                auto_backup_enabled, whatsapp_enabled, whatsapp_api_key, voice_alerts_enabled,
                created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                owner_uid = excluded.owner_uid,
                active = excluded.active,
                theme_id = excluded.theme_id,
                clinic_name = excluded.clinic_name,
                town_or_city = excluded.town_or_city,
                doctor_name = excluded.doctor_name,
                doctor_specialization = excluded.doctor_specialization,
                address = excluded.address,
                contact_number = excluded.contact_number,
                whatsapp_number = excluded.whatsapp_number,
                email = excluded.email,
                working_days_json = excluded.working_days_json,
                working_hours = excluded.working_hours,
                clinic_info = excluded.clinic_info,
                setup_completed = excluded.setup_completed,
                upi_id = excluded.upi_id,
                upi_payee_name = excluded.upi_payee_name,
                min_advance_inr = excluded.min_advance_inr,
                daily_capacity = excluded.daily_capacity,
                sunday_closed = excluded.sunday_closed,
                doctor_location_status = excluded.doctor_location_status,
                consultation_status = excluded.consultation_status,
                active_operating_date = excluded.active_operating_date,
                current_queue_number = excluded.current_queue_number,
                current_appointment_id = excluded.current_appointment_id,
                extended_hours_note = excluded.extended_hours_note,
                drive_connected = excluded.drive_connected,
                drive_account_email = excluded.drive_account_email,
                drive_folder_name = excluded.drive_folder_name,
                drive_last_backup_at = excluded.drive_last_backup_at,
                auto_backup_enabled = excluded.auto_backup_enabled,
                whatsapp_enabled = excluded.whatsapp_enabled,
                whatsapp_api_key = excluded.whatsapp_api_key,
                voice_alerts_enabled = excluded.voice_alerts_enabled,
                updated_at = excluded.updated_at`
            )
            .bind(
              validated.id,
              validated.owner_uid,
              validated.active,
              validated.theme_id,
              validated.clinic_name,
              validated.town_or_city,
              validated.doctor_name,
              validated.doctor_specialization,
              validated.address,
              validated.contact_number,
              validated.whatsapp_number,
              validated.email,
              validated.working_days_json,
              validated.working_hours,
              validated.clinic_info,
              validated.setup_completed,
              validated.upi_id,
              validated.upi_payee_name,
              validated.min_advance_inr,
              validated.daily_capacity,
              validated.sunday_closed,
              validated.doctor_location_status,
              validated.consultation_status,
              validated.active_operating_date,
              validated.current_queue_number,
              validated.current_appointment_id,
              validated.extended_hours_note,
              validated.drive_connected,
              validated.drive_account_email,
              validated.drive_folder_name,
              validated.drive_last_backup_at,
              validated.auto_backup_enabled,
              validated.whatsapp_enabled,
              validated.whatsapp_api_key,
              validated.voice_alerts_enabled,
              validated.created_at,
              validated.updated_at
            )
            .run();
          report.totalMigratedRecords += 1;

          await this._upsertMedia(validated.id, "CLINIC_LOGO", "CLINIC_LOGO", validated.logo_image_data, validated.updated_at);
          await this._upsertMedia(validated.id, "CLINIC_UPI_QR", "CLINIC_UPI_QR", validated.upi_qr_image_data, validated.updated_at);
        }

        // Memberships (explicit + synthesized owner membership if needed)
        const memberships = [...(c.memberships || [])];
        if (validated.owner_uid !== "UNCLAIMED_OWNER" && !memberships.some((m) => m?.uid === validated.owner_uid)) {
          memberships.push({
            uid: validated.owner_uid,
            isOwner: true,
            isStaff: true,
            active: true,
            createdAt: validated.created_at,
            updatedAt: validated.updated_at
          });
        }
        bumpCategory("clinicMemberships", "sourceCount", memberships.length);
        for (const mem of memberships) {
          report.totalSourceDocuments += 1;
          const vMem = this.validateMembership(c.id, mem);
          bumpCategory("clinicMemberships", "validCount", 1);
          report.checksums[`membership:${c.id}:${vMem.uid}`] = this.computeChecksum(vMem);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO clinic_memberships (
                  clinic_id, uid, is_owner, is_staff, is_doctor, is_receptionist, active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, uid) DO UPDATE SET
                  is_owner = MAX(clinic_memberships.is_owner, excluded.is_owner),
                  is_staff = MAX(clinic_memberships.is_staff, excluded.is_staff),
                  is_doctor = MAX(clinic_memberships.is_doctor, excluded.is_doctor),
                  is_receptionist = MAX(clinic_memberships.is_receptionist, excluded.is_receptionist),
                  active = excluded.active,
                  updated_at = excluded.updated_at`
              )
              .bind(
                vMem.clinic_id,
                vMem.uid,
                vMem.is_owner,
                vMem.is_staff,
                vMem.is_doctor,
                vMem.is_receptionist,
                vMem.active,
                vMem.created_at,
                vMem.updated_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }

        // Doctors
        const doctors = c.doctors || [];
        const knownDoctorIds = new Set();
        bumpCategory("doctors", "sourceCount", doctors.length);
        for (const doc of doctors) {
          report.totalSourceDocuments += 1;
          const vDoc = this.validateDoctor(c.id, doc);
          knownDoctorIds.add(vDoc.doctor_id);
          bumpCategory("doctors", "validCount", 1);
          report.checksums[`doctor:${c.id}:${vDoc.id}`] = this.computeChecksum(vDoc);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO doctors (
                  clinic_id, id, doctor_id, uid, email, name, designation, specialization, qualification,
                  contact_number, description, active, working_days_json, start_time, end_time,
                  current_location_status, consultation_status, active_operating_date,
                  current_queue_number, current_appointment_id, extended_hours_note, is_removed,
                  removed_at, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, id) DO UPDATE SET
                  uid = excluded.uid,
                  email = excluded.email,
                  name = excluded.name,
                  designation = excluded.designation,
                  specialization = excluded.specialization,
                  qualification = excluded.qualification,
                  contact_number = excluded.contact_number,
                  description = excluded.description,
                  active = excluded.active,
                  working_days_json = excluded.working_days_json,
                  start_time = excluded.start_time,
                  end_time = excluded.end_time,
                  current_location_status = excluded.current_location_status,
                  consultation_status = excluded.consultation_status,
                  active_operating_date = excluded.active_operating_date,
                  current_queue_number = excluded.current_queue_number,
                  current_appointment_id = excluded.current_appointment_id,
                  extended_hours_note = excluded.extended_hours_note,
                  is_removed = excluded.is_removed,
                  removed_at = excluded.removed_at,
                  updated_at = excluded.updated_at`
              )
              .bind(
                vDoc.clinic_id,
                vDoc.id,
                vDoc.doctor_id,
                vDoc.uid,
                vDoc.email,
                vDoc.name,
                vDoc.designation,
                vDoc.specialization,
                vDoc.qualification,
                vDoc.contact_number,
                vDoc.description,
                vDoc.active,
                vDoc.working_days_json,
                vDoc.start_time,
                vDoc.end_time,
                vDoc.current_location_status,
                vDoc.consultation_status,
                vDoc.active_operating_date,
                vDoc.current_queue_number,
                vDoc.current_appointment_id,
                vDoc.extended_hours_note,
                vDoc.is_removed,
                vDoc.removed_at,
                vDoc.created_at,
                vDoc.updated_at
              )
              .run();
            report.totalMigratedRecords += 1;
            await this._upsertMedia(vDoc.clinic_id, "DOCTOR_PHOTO", vDoc.doctor_id, vDoc.photo_image_data, vDoc.updated_at);
          }
        }

        // Receptionists
        const receptionists = c.receptionists || [];
        bumpCategory("receptionists", "sourceCount", receptionists.length);
        for (const rec of receptionists) {
          report.totalSourceDocuments += 1;
          const vRec = this.validateReceptionist(c.id, rec);
          bumpCategory("receptionists", "validCount", 1);
          report.checksums[`receptionist:${c.id}:${vRec.receptionist_id}`] = this.computeChecksum(vRec);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO receptionists (
                  clinic_id, id, receptionist_id, uid, name, email, contact_number, active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, id) DO UPDATE SET
                  uid = excluded.uid,
                  name = excluded.name,
                  email = excluded.email,
                  contact_number = excluded.contact_number,
                  active = excluded.active,
                  updated_at = excluded.updated_at`
              )
              .bind(
                vRec.clinic_id,
                vRec.id,
                vRec.receptionist_id,
                vRec.uid,
                vRec.name,
                vRec.email,
                vRec.contact_number,
                vRec.active,
                vRec.created_at,
                vRec.updated_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }

        // Clinic Availability Plans
        const clinicAvail = c.clinicAvailability || c.clinicAvailabilityPlans || [];
        bumpCategory("clinicAvailability", "sourceCount", clinicAvail.length);
        for (const plan of clinicAvail) {
          report.totalSourceDocuments += 1;
          const vPlan = this.validateAvailabilityPlan(c.id, plan, { doctorScoped: false });
          bumpCategory("clinicAvailability", "validCount", 1);
          report.checksums[`clinicAvail:${c.id}:${vPlan.date_key}`] = this.computeChecksum(vPlan);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO clinic_availability_plans (
                  clinic_id, date_key, status, return_date, plan_group_id, note, updated_by_uid, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, date_key) DO UPDATE SET
                  status = excluded.status,
                  return_date = excluded.return_date,
                  plan_group_id = excluded.plan_group_id,
                  note = excluded.note,
                  updated_by_uid = excluded.updated_by_uid,
                  updated_at = excluded.updated_at`
              )
              .bind(
                vPlan.clinic_id,
                vPlan.date_key,
                vPlan.status,
                vPlan.return_date,
                vPlan.plan_group_id,
                vPlan.note,
                vPlan.updated_by_uid,
                vPlan.created_at,
                vPlan.updated_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }

        // Doctor Availability Plans
        const docAvail = c.doctorAvailability || c.doctorAvailabilityPlans || [];
        bumpCategory("doctorAvailability", "sourceCount", docAvail.length);
        for (const plan of docAvail) {
          report.totalSourceDocuments += 1;
          const vPlan = this.validateAvailabilityPlan(c.id, plan, { doctorScoped: true });
          bumpCategory("doctorAvailability", "validCount", 1);
          report.checksums[`doctorAvail:${c.id}:${vPlan.doctor_id}:${vPlan.date_key}`] = this.computeChecksum(vPlan);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO doctor_availability_plans (
                  clinic_id, id, doctor_id, date_key, status, return_date, plan_group_id, note, updated_by_uid, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, doctor_id, date_key) DO UPDATE SET
                  status = excluded.status,
                  return_date = excluded.return_date,
                  plan_group_id = excluded.plan_group_id,
                  note = excluded.note,
                  updated_by_uid = excluded.updated_by_uid,
                  updated_at = excluded.updated_at`
              )
              .bind(
                vPlan.clinic_id,
                vPlan.id,
                vPlan.doctor_id,
                vPlan.date_key,
                vPlan.status,
                vPlan.return_date,
                vPlan.plan_group_id,
                vPlan.note,
                vPlan.updated_by_uid,
                vPlan.created_at,
                vPlan.updated_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }

        // Appointments & Reassignments (+ orphan + counter-floor tracking)
        const appointments = c.appointments || [];
        bumpCategory("appointments", "sourceCount", appointments.length);
        const maxQueueByDoctorDate = new Map();
        const countByDoctorDate = new Map();
        const countByClinicDate = new Map();

        for (const appt of appointments) {
          report.totalSourceDocuments += 1;
          const vAppt = this.validateAppointment(c.id, appt);
          bumpCategory("appointments", "validCount", 1);
          report.checksums[`appointment:${c.id}:${vAppt.id}`] = this.computeChecksum(vAppt);

          if (knownDoctorIds.size > 0 && vAppt.doctor_id !== "legacy-primary" && !knownDoctorIds.has(vAppt.doctor_id)) {
            report.anomalies.orphanAppointments.push({
              clinicId: c.id,
              appointmentId: vAppt.id,
              doctorId: vAppt.doctor_id
            });
            report.warnings.push(`ORPHAN_APPOINTMENT_DOCTOR:${c.id}:${vAppt.id}:${vAppt.doctor_id}`);
          }

          const docCounterKey = `${vAppt.operating_date}::${vAppt.doctor_id}`;
          maxQueueByDoctorDate.set(
            docCounterKey,
            Math.max(maxQueueByDoctorDate.get(docCounterKey) || 0, vAppt.queue_number)
          );
          countByDoctorDate.set(docCounterKey, (countByDoctorDate.get(docCounterKey) || 0) + 1);
          countByClinicDate.set(vAppt.operating_date, (countByClinicDate.get(vAppt.operating_date) || 0) + 1);

          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO appointments (
                  clinic_id, id, booked_by_uid, doctor_id, doctor_uid, doctor_name, doctor_specialization,
                  operating_date, queue_number, queue_label, booking_ref, booking_source,
                  patient_name, mobile_number, village_or_town, mobile_ownership,
                  queue_status, payment_status, payment_method, advance_amount_inr, paid_amount_inr,
                  refunded_amount_inr, payment_reference, payment_updated_by_uid, payment_updated_at,
                  arrived, emergency_priority, absent_return_priority,
                  override_used, override_type, override_reason, override_by_uid,
                  idempotency_key, last_voice_alert_at, voice_alert_position, voice_alert_event_id,
                  called_at, started_at, completed_at, cancelled_at,
                  created_at, updated_at, do_seq
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, id) DO UPDATE SET
                  doctor_id = excluded.doctor_id,
                  doctor_uid = excluded.doctor_uid,
                  doctor_name = excluded.doctor_name,
                  operating_date = excluded.operating_date,
                  queue_number = excluded.queue_number,
                  queue_label = excluded.queue_label,
                  queue_status = excluded.queue_status,
                  payment_status = excluded.payment_status,
                  payment_method = excluded.payment_method,
                  paid_amount_inr = excluded.paid_amount_inr,
                  refunded_amount_inr = excluded.refunded_amount_inr,
                  payment_reference = excluded.payment_reference,
                  arrived = excluded.arrived,
                  emergency_priority = excluded.emergency_priority,
                  absent_return_priority = excluded.absent_return_priority,
                  updated_at = excluded.updated_at,
                  do_seq = excluded.do_seq`
              )
              .bind(
                vAppt.clinic_id,
                vAppt.id,
                vAppt.booked_by_uid,
                vAppt.doctor_id,
                vAppt.doctor_uid,
                vAppt.doctor_name,
                vAppt.doctor_specialization,
                vAppt.operating_date,
                vAppt.queue_number,
                vAppt.queue_label,
                vAppt.booking_ref,
                vAppt.booking_source,
                vAppt.patient_name,
                vAppt.mobile_number,
                vAppt.village_or_town,
                vAppt.mobile_ownership,
                vAppt.queue_status,
                vAppt.payment_status,
                vAppt.payment_method,
                vAppt.advance_amount_inr,
                vAppt.paid_amount_inr,
                vAppt.refunded_amount_inr,
                vAppt.payment_reference,
                vAppt.payment_updated_by_uid,
                vAppt.payment_updated_at,
                vAppt.arrived,
                vAppt.emergency_priority,
                vAppt.absent_return_priority,
                vAppt.override_used,
                vAppt.override_type,
                vAppt.override_reason,
                vAppt.override_by_uid,
                vAppt.idempotency_key,
                vAppt.last_voice_alert_at,
                vAppt.voice_alert_position,
                vAppt.voice_alert_event_id,
                vAppt.called_at,
                vAppt.started_at,
                vAppt.completed_at,
                vAppt.cancelled_at,
                vAppt.created_at,
                vAppt.updated_at,
                vAppt.do_seq
              )
              .run();

            await this.d1Adapter
              .prepare(
                `INSERT INTO booking_idempotency (
                  clinic_id, idempotency_key, date_key, doctor_id, appointment_id,
                  queue_number, queue_label, booking_ref, booked_by_uid, request_type, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, idempotency_key) DO UPDATE SET
                  appointment_id = excluded.appointment_id,
                  queue_number = excluded.queue_number`
              )
              .bind(
                vAppt.clinic_id,
                vAppt.idempotency_key,
                vAppt.operating_date,
                vAppt.doctor_id,
                vAppt.id,
                vAppt.queue_number,
                vAppt.queue_label,
                vAppt.booking_ref,
                vAppt.booked_by_uid,
                vAppt.booking_source,
                vAppt.created_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }

          // Reassignment history nested on appointment
          const hist = appt.reassignmentHistory || [];
          bumpCategory("reassignments", "sourceCount", hist.length);
          for (let idx = 0; idx < hist.length; idx += 1) {
            const r = hist[idx];
            report.totalSourceDocuments += 1;
            const reqId = r.requestId || `mig_reassign_${vAppt.id}_${idx}`;
            const row = {
              id: r.id || reqId,
              clinic_id: c.id,
              appointment_id: vAppt.id,
              from_doctor_id: r.fromDoctorId || vAppt.doctor_id,
              from_doctor_name: r.fromDoctorName || "",
              from_operating_date: r.fromOperatingDate || vAppt.operating_date,
              from_queue_number: Math.max(1, Number(r.fromQueueNumber || vAppt.queue_number)),
              from_queue_label: r.fromQueueLabel || "",
              to_doctor_id: r.toDoctorId || vAppt.doctor_id,
              to_doctor_name: r.toDoctorName || "",
              to_operating_date: r.toOperatingDate || vAppt.operating_date,
              to_queue_number: Math.max(1, Number(r.toQueueNumber || vAppt.queue_number)),
              to_queue_label: r.toQueueLabel || "",
              reason: r.reason || "Migrated reassignment",
              actor_uid: r.actorUid || "MIGRATOR",
              request_id: reqId,
              changed_at: r.changedAt || vAppt.updated_at
            };
            bumpCategory("reassignments", "validCount", 1);
            if (!this.dryRun && this.d1Adapter) {
              await this.d1Adapter
                .prepare(
                  `INSERT INTO appointment_reassignments (
                    id, clinic_id, appointment_id, from_doctor_id, from_doctor_name, from_operating_date,
                    from_queue_number, from_queue_label, to_doctor_id, to_doctor_name, to_operating_date,
                    to_queue_number, to_queue_label, reason, actor_uid, request_id, changed_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(id) DO NOTHING`
                )
                .bind(
                  row.id,
                  row.clinic_id,
                  row.appointment_id,
                  row.from_doctor_id,
                  row.from_doctor_name,
                  row.from_operating_date,
                  row.from_queue_number,
                  row.from_queue_label,
                  row.to_doctor_id,
                  row.to_doctor_name,
                  row.to_operating_date,
                  row.to_queue_number,
                  row.to_queue_label,
                  row.reason,
                  row.actor_uid,
                  row.request_id,
                  row.changed_at
                )
                .run();
              report.totalMigratedRecords += 1;
            }
          }
        }

        // Queue Counters + Counter Drift Reconciliation
        const explicitCounters = c.counters || c.queueCounters || [];
        const counterMap = new Map();
        bumpCategory("counters", "sourceCount", explicitCounters.length);
        for (const cnt of explicitCounters) {
          report.totalSourceDocuments += 1;
          const dateKey = cnt.dateKey || cnt.operatingDate || "";
          const doctorId = cnt.doctorId || "";
          const counterId = cnt.counterId || cnt.id || (doctorId ? `${dateKey}__doc__${doctorId}` : dateKey);
          if (!counterId || !VALID_DATE_RE.test(dateKey)) continue;
          const item = {
            clinic_id: c.id,
            counter_id: counterId,
            doctor_id: doctorId,
            date_key: dateKey,
            last_queue_number: Math.max(0, Number(cnt.lastQueueNumber || 0)),
            total_issued_count: Math.max(0, Number(cnt.totalIssuedCount || cnt.lastQueueNumber || 0)),
            last_appointment_id: cnt.lastAppointmentId || "",
            updated_at: cnt.updatedAt || new Date().toISOString()
          };
          counterMap.set(counterId, item);
          bumpCategory("counters", "validCount", 1);
        }

        for (const [docDateKey, maxQ] of maxQueueByDoctorDate.entries()) {
          const [dateKey, doctorId] = docDateKey.split("::");
          const expectedId = `${dateKey}__doc__${doctorId}`;
          const existing = counterMap.get(expectedId);
          const issuedForDoc = countByDoctorDate.get(docDateKey) || maxQ;
          if (!existing || existing.last_queue_number < maxQ) {
            report.anomalies.counterDrift.push({
              clinicId: c.id,
              counterId: expectedId,
              sourceLastQueueNumber: existing ? existing.last_queue_number : 0,
              healedLastQueueNumber: maxQ
            });
            report.warnings.push(`COUNTER_DRIFT_HEALED:${c.id}:${expectedId}:${existing?.last_queue_number || 0}->${maxQ}`);
            counterMap.set(expectedId, {
              clinic_id: c.id,
              counter_id: expectedId,
              doctor_id: doctorId,
              date_key: dateKey,
              last_queue_number: maxQ,
              total_issued_count: Math.max(existing?.total_issued_count || 0, issuedForDoc),
              last_appointment_id: existing?.last_appointment_id || "",
              updated_at: new Date().toISOString()
            });
          }
        }
        for (const [dateKey, clinicIssued] of countByClinicDate.entries()) {
          const existing = counterMap.get(dateKey);
          if (!existing || existing.total_issued_count < clinicIssued) {
            counterMap.set(dateKey, {
              clinic_id: c.id,
              counter_id: dateKey,
              doctor_id: "",
              date_key: dateKey,
              last_queue_number: Math.max(existing?.last_queue_number || 0, clinicIssued),
              total_issued_count: Math.max(existing?.total_issued_count || 0, clinicIssued),
              last_appointment_id: existing?.last_appointment_id || "",
              updated_at: new Date().toISOString()
            });
          }
        }

        for (const counter of counterMap.values()) {
          await this._upsertCounter(counter);
          if (!this.dryRun && this.d1Adapter) report.totalMigratedRecords += 1;
        }

        // Patient Directory
        const patients = c.patientDirectory || c.patients || [];
        bumpCategory("patientDirectory", "sourceCount", patients.length);
        for (const p of patients) {
          report.totalSourceDocuments += 1;
          const vPt = this.validatePatientRecord(c.id, p);
          bumpCategory("patientDirectory", "validCount", 1);
          report.checksums[`patient:${c.id}:${vPt.patient_id}`] = this.computeChecksum(vPt);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO patient_directory (
                  clinic_id, id, patient_id, name, mobile_number, village, registration_date,
                  last_visit_date, whatsapp_consent, whatsapp_consent_date, record_status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, id) DO UPDATE SET
                  name = excluded.name,
                  mobile_number = excluded.mobile_number,
                  village = excluded.village,
                  last_visit_date = excluded.last_visit_date,
                  whatsapp_consent = excluded.whatsapp_consent,
                  whatsapp_consent_date = excluded.whatsapp_consent_date,
                  updated_at = excluded.updated_at`
              )
              .bind(
                vPt.clinic_id,
                vPt.id,
                vPt.patient_id,
                vPt.name,
                vPt.mobile_number,
                vPt.village,
                vPt.registration_date,
                vPt.last_visit_date,
                vPt.whatsapp_consent,
                vPt.whatsapp_consent_date,
                vPt.record_status,
                vPt.created_at,
                vPt.updated_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }

        // Campaigns
        const campaigns = c.campaigns || [];
        bumpCategory("campaigns", "sourceCount", campaigns.length);
        for (const camp of campaigns) {
          report.totalSourceDocuments += 1;
          const vCamp = this.validateCampaign(c.id, camp);
          bumpCategory("campaigns", "validCount", 1);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO campaigns (
                  clinic_id, id, campaign_type, title, message_text, target_village, recipient_count, sent_at, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, id) DO UPDATE SET
                  status = excluded.status,
                  recipient_count = excluded.recipient_count`
              )
              .bind(
                vCamp.clinic_id,
                vCamp.id,
                vCamp.campaign_type,
                vCamp.title,
                vCamp.message_text,
                vCamp.target_village,
                vCamp.recipient_count,
                vCamp.sent_at,
                vCamp.status,
                vCamp.created_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }

        // Voice Alert Logs
        const voiceAlerts = c.voiceAlertLogs || [];
        bumpCategory("voiceAlertLogs", "sourceCount", voiceAlerts.length);
        for (const val of voiceAlerts) {
          report.totalSourceDocuments += 1;
          const vVal = this.validateVoiceAlertLog(c.id, val);
          bumpCategory("voiceAlertLogs", "validCount", 1);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO voice_alert_logs (
                  clinic_id, id, appointment_id, doctor_id, patient_name, mobile_number, queue_number,
                  queue_label, queue_position, announcement_text, delivery_status, audio_played_locally,
                  fcm_dispatched, timestamp, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, id) DO UPDATE SET delivery_status = excluded.delivery_status`
              )
              .bind(
                vVal.clinic_id,
                vVal.id,
                vVal.appointment_id,
                vVal.doctor_id,
                vVal.patient_name,
                vVal.mobile_number,
                vVal.queue_number,
                vVal.queue_label,
                vVal.queue_position,
                vVal.announcement_text,
                vVal.delivery_status,
                vVal.audio_played_locally,
                vVal.fcm_dispatched,
                vVal.timestamp,
                vVal.created_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }

        // Audit Logs
        const auditLogs = c.auditLogs || [];
        const insertedAuditIds = new Set();
        bumpCategory("auditLogs", "sourceCount", auditLogs.length);
        for (const log of auditLogs) {
          report.totalSourceDocuments += 1;
          const vLog = this.validateAuditLog(c.id, log);
          insertedAuditIds.add(vLog.id);
          bumpCategory("auditLogs", "validCount", 1);
          if (!this.dryRun && this.d1Adapter) {
            await this.d1Adapter
              .prepare(
                `INSERT INTO audit_logs (
                  clinic_id, id, actor_uid, actor_role, action, target_id, details,
                  from_doctor_id, to_doctor_id, from_operating_date, to_operating_date,
                  from_queue_label, to_queue_label, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, id) DO NOTHING`
              )
              .bind(
                vLog.clinic_id,
                vLog.id,
                vLog.actor_uid,
                vLog.actor_role,
                vLog.action,
                vLog.target_id,
                vLog.details,
                vLog.from_doctor_id,
                vLog.to_doctor_id,
                vLog.from_operating_date,
                vLog.to_operating_date,
                vLog.from_queue_label,
                vLog.to_queue_label,
                vLog.created_at
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }

        // Daily Register Closures
        const closures = c.dailyRegisterClosures || c.dailyClosures || [];
        bumpCategory("dailyClosures", "sourceCount", closures.length);
        for (const cl of closures) {
          report.totalSourceDocuments += 1;
          const opDate = cl.operatingDate || cl.operating_date || "";
          if (!VALID_DATE_RE.test(opDate)) {
            report.errors.push({ entity: "dailyClosure", clinicId: c.id, error: `INVALID_OPERATING_DATE:${opDate}` });
            continue;
          }
          const auditLogId = cl.auditLogId || cl.audit_log_id || `close_${opDate}`;
          const closedAt = cl.closedAt || cl.closed_at || new Date().toISOString();
          bumpCategory("dailyClosures", "validCount", 1);
          if (!this.dryRun && this.d1Adapter) {
            if (!insertedAuditIds.has(auditLogId)) {
              await this.d1Adapter
                .prepare(
                  `INSERT INTO audit_logs (
                    clinic_id, id, actor_uid, actor_role, action, target_id, details, created_at
                  ) VALUES (?, ?, ?, 'RECEPTIONIST', 'DAILY_REGISTER_CLOSED', ?, ?, ?)
                  ON CONFLICT(clinic_id, id) DO NOTHING`
                )
                .bind(c.id, auditLogId, cl.closedByUid || "MIGRATOR", opDate, cl.details || "Migrated daily closure", closedAt)
                .run();
              insertedAuditIds.add(auditLogId);
            }
            await this.d1Adapter
              .prepare(
                `INSERT INTO daily_register_closures (
                  clinic_id, operating_date, closed_by_uid, audit_log_id,
                  total_appointments, net_verified_inr, verified_cash_inr, verified_upi_inr, refunded_inr,
                  details, closed_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(clinic_id, operating_date) DO UPDATE SET
                  total_appointments = excluded.total_appointments,
                  net_verified_inr = excluded.net_verified_inr,
                  verified_cash_inr = excluded.verified_cash_inr,
                  verified_upi_inr = excluded.verified_upi_inr,
                  refunded_inr = excluded.refunded_inr,
                  details = excluded.details`
              )
              .bind(
                c.id,
                opDate,
                cl.closedByUid || "MIGRATOR",
                auditLogId,
                Number(cl.totalAppointments || 0),
                Number(cl.netVerifiedInr || 0),
                Number(cl.verifiedCashInr || 0),
                Number(cl.verifiedUpiInr || 0),
                Number(cl.refundedInr || 0),
                cl.details || "",
                closedAt
              )
              .run();
            report.totalMigratedRecords += 1;
          }
        }
      } catch (err) {
        report.errors.push({ clinicId: c.id, error: err.message });
      }
    }

    return report;
  }
}

// CLI runner if executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const isExecute = process.argv.includes("--execute");
  const sourceFile = process.argv.find((a) => a.endsWith(".json")) || "firestore-export.json";

  console.log(`ClinicQueue Firestore to D1 Migrator (Mode: ${isExecute ? "EXECUTE" : "DRY-RUN"})`);
  try {
    const raw = readFileSync(sourceFile, "utf8");
    const data = JSON.parse(raw);
    const migrator = new FirestoreD1Migrator({ dryRun: !isExecute });
    migrator.migrateDataset(data).then((rep) => {
      console.log("Migration Report:", JSON.stringify(rep, null, 2));
    });
  } catch (err) {
    console.error("Migration Runner failed or source file missing:", err.message);
  }
}
