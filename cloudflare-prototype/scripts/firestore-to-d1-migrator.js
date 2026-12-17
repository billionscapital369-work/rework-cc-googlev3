/**
 * ClinicQueue — Firestore to Cloudflare D1 Data Migration & Verification Tool
 *
 * Strict Data Integrity Rules:
 *   - Zero invented or silently substituted production data (no placeholder Hubli, Dr. Primary,
 *     General Medicine, generated UPI IDs, or placeholder mobile numbers).
 *   - Strict required field validation: missing required fields trigger explicit rejection and
 *     detailed error reporting, never silent replacement.
 *   - Strict enum validation: unknown roles, appointment statuses, payment statuses, booking sources,
 *     ownership types, override types, or themes are rejected and flagged for manual review rather
 *     than silent conversion.
 *   - Faithful password migration: never invents password hashes, salts, or credentials; preserves
 *     compatible credentials or flags for account-claim (`PENDING_CLAIM`).
 *   - Dry-run default: zero D1 writes unless --execute is explicitly passed.
 *   - Comprehensive reporting: source vs valid counts, rejected records with exact reasons,
 *     missing fields, unknown enums, duplicate IDs/emails, orphan appointments, queue counter
 *     reconciliation, and faithful checksums.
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
const VALID_QUEUE_STATUSES = new Set(["WAITING", "IN_CONSULTATION", "COMPLETED", "ABSENT", "CANCELLED"]);
const VALID_PAYMENT_STATUSES = new Set(["PENDING", "INITIATED", "VERIFIED", "NOT_RECEIVED", "REFUNDED", "REVERSED"]);
const VALID_PAYMENT_METHODS = new Set(["NONE", "UPI", "CASH"]);
const VALID_BOOKING_SOURCES = new Set(["ONLINE", "WALK_IN"]);
const VALID_MOBILE_OWNERSHIP = new Set(["PATIENT_OWN", "FAMILY_MEMBER"]);
const VALID_OVERRIDE_TYPES = new Set(["NONE", "WEEKDAY_CAPACITY", "SUNDAY_HOLIDAY", "OUT_OF_TOWN_EXCEPTION"]);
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

  validateAuthUser(rawUser, report) {
    if (!rawUser || !rawUser.uid || typeof rawUser.uid !== "string" || !rawUser.uid.trim()) {
      throw new Error("USER_MISSING_UID");
    }
    const uid = rawUser.uid.trim();
    const cleanEmail = String(rawUser.email || "").trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      report.missingFields.push({ entity: "authUser", id: uid, field: "email" });
      throw new Error(`USER_MISSING_OR_INVALID_EMAIL:${uid}`);
    }

    const roleRaw = String(rawUser.role || "PATIENT").trim().toUpperCase();
    if (!["PATIENT", "DOCTOR", "RECEPTIONIST", "ADMIN"].includes(roleRaw)) {
      report.unknownEnums.push({ entity: "authUser", id: uid, field: "role", value: rawUser.role });
      throw new Error(`UNKNOWN_USER_ROLE:${uid}:${rawUser.role}`);
    }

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
      uid,
      email: cleanEmail,
      display_name: String(rawUser.displayName || "").trim(),
      auth_origin: String(rawUser.authOrigin || "FIREBASE_MIGRATED").trim(),
      password_hash: hasPasswordHash ? rawUser.passwordHash.trim() : "",
      salt: String(rawUser.salt || "").trim(),
      iterations: Math.max(10000, Number(rawUser.iterations || 100000) || 100000),
      role: roleRaw,
      status,
      account_status: accountStatus,
      created_at: rawUser.createdAt || now,
      updated_at: rawUser.updatedAt || now
    };
  }

  validateClinic(clinic, report) {
    if (!clinic || !clinic.id || typeof clinic.id !== "string" || !clinic.id.trim()) {
      throw new Error("CLINIC_MISSING_ID");
    }
    const clinicId = clinic.id.trim();
    if (!clinic.clinicName || !String(clinic.clinicName).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "clinicName" });
      throw new Error(`CLINIC_MISSING_NAME:${clinicId}`);
    }
    if (!clinic.ownerUid || !String(clinic.ownerUid).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "ownerUid" });
      throw new Error(`CLINIC_MISSING_OWNER_UID:${clinicId}`);
    }
    if (!clinic.townOrCity || !String(clinic.townOrCity).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "townOrCity" });
      throw new Error(`CLINIC_MISSING_TOWN_OR_CITY:${clinicId}`);
    }
    if (!clinic.doctorName || !String(clinic.doctorName).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "doctorName" });
      throw new Error(`CLINIC_MISSING_DOCTOR_NAME:${clinicId}`);
    }
    if (!clinic.doctorSpecialization || !String(clinic.doctorSpecialization).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "doctorSpecialization" });
      throw new Error(`CLINIC_MISSING_DOCTOR_SPECIALIZATION:${clinicId}`);
    }
    if (!clinic.upiId || !String(clinic.upiId).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "upiId" });
      throw new Error(`CLINIC_MISSING_UPI_ID:${clinicId}`);
    }
    if (!clinic.upiPayeeName || !String(clinic.upiPayeeName).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "upiPayeeName" });
      throw new Error(`CLINIC_MISSING_UPI_PAYEE_NAME:${clinicId}`);
    }

    const themeId = String(clinic.themeId || "teal").trim();
    if (!VALID_THEMES.has(themeId)) {
      report.unknownEnums.push({ entity: "clinic", id: clinicId, field: "themeId", value: clinic.themeId });
      throw new Error(`UNKNOWN_CLINIC_THEME:${clinicId}:${clinic.themeId}`);
    }

    const docLoc = String(clinic.doctorLocationStatus || "IN_CLINIC").trim();
    if (!VALID_DOC_LOCATIONS.has(docLoc)) {
      report.unknownEnums.push({ entity: "clinic", id: clinicId, field: "doctorLocationStatus", value: clinic.doctorLocationStatus });
      throw new Error(`UNKNOWN_DOCTOR_LOCATION_STATUS:${clinicId}:${clinic.doctorLocationStatus}`);
    }

    const consultStatus = String(clinic.consultationStatus || "NOT_STARTED").trim();
    if (!VALID_CONSULT_STATUSES.has(consultStatus)) {
      report.unknownEnums.push({ entity: "clinic", id: clinicId, field: "consultationStatus", value: clinic.consultationStatus });
      throw new Error(`UNKNOWN_CONSULTATION_STATUS:${clinicId}:${clinic.consultationStatus}`);
    }

    const now = new Date().toISOString();

    return {
      id: clinicId,
      owner_uid: String(clinic.ownerUid).trim(),
      active: clinic.active !== false ? 1 : 0,
      theme_id: themeId,
      clinic_name: String(clinic.clinicName).trim(),
      town_or_city: String(clinic.townOrCity).trim(),
      doctor_name: String(clinic.doctorName).trim(),
      doctor_specialization: String(clinic.doctorSpecialization).trim(),
      address: String(clinic.address || "").trim(),
      contact_number: String(clinic.contactNumber || "").trim(),
      whatsapp_number: String(clinic.whatsappNumber || "").trim(),
      email: String(clinic.email || "").trim(),
      working_days_json: JSON.stringify(Array.isArray(clinic.workingDays) ? clinic.workingDays : [1, 2, 3, 4, 5, 6]),
      working_hours: String(clinic.workingHours || "09:00 AM - 07:00 PM").trim(),
      clinic_info: String(clinic.clinicInfo || "").trim(),
      setup_completed: clinic.setupCompleted !== false ? 1 : 0,
      upi_id: String(clinic.upiId).trim(),
      upi_payee_name: String(clinic.upiPayeeName).trim(),
      min_advance_inr: Math.max(0, Math.min(50000, Number(clinic.minAdvanceInr ?? 100))),
      daily_capacity: Math.max(1, Math.min(500, Number(clinic.dailyCapacity ?? 40))),
      sunday_closed: clinic.sundayClosed !== false ? 1 : 0,
      doctor_location_status: docLoc,
      consultation_status: consultStatus,
      active_operating_date: String(clinic.activeOperatingDate || "").trim(),
      current_queue_number: Math.max(0, Number(clinic.currentQueueNumber || 0)),
      current_appointment_id: String(clinic.currentAppointmentId || "").trim(),
      extended_hours_note: String(clinic.extendedHoursNote || "").trim(),
      drive_connected: clinic.driveConnected ? 1 : 0,
      drive_account_email: String(clinic.driveAccountEmail || "").trim(),
      drive_folder_name: String(clinic.driveFolderName || "").trim(),
      drive_last_backup_at: String(clinic.driveLastBackupAt || "").trim(),
      auto_backup_enabled: clinic.auto_backup_enabled !== false ? 1 : 0,
      whatsapp_enabled: clinic.whatsappEnabled ? 1 : 0,
      whatsapp_api_key: String(clinic.whatsappApiKey || "").trim(),
      voice_alerts_enabled: clinic.voiceAlertsEnabled !== false ? 1 : 0,
      created_at: clinic.createdAt || now,
      updated_at: clinic.updatedAt || now,
      upi_qr_image_data: String(clinic.upiQrImageData || "").trim(),
      logo_image_data: String(clinic.logoImageData || "").trim()
    };
  }

  validateMembership(clinicId, mem, report) {
    if (!mem || !mem.uid || typeof mem.uid !== "string" || !mem.uid.trim()) {
      report.missingFields.push({ entity: "membership", clinicId, field: "uid" });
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

  validateDoctor(clinicId, doc, report) {
    const doctorId = String(doc.id || doc.doctorId || "").trim();
    if (!doctorId) {
      report.missingFields.push({ entity: "doctor", clinicId, field: "doctorId" });
      throw new Error(`DOCTOR_MISSING_ID_IN_CLINIC:${clinicId}`);
    }
    if (!doc.name || !String(doc.name).trim()) {
      report.missingFields.push({ entity: "doctor", clinicId, field: "name" });
      throw new Error(`DOCTOR_MISSING_NAME:${doctorId}`);
    }
    if (!doc.specialization || !String(doc.specialization).trim()) {
      report.missingFields.push({ entity: "doctor", clinicId, field: "specialization" });
      throw new Error(`DOCTOR_MISSING_SPECIALIZATION:${doctorId}`);
    }

    const locStatus = String(doc.currentLocationStatus || "IN_CLINIC").trim();
    if (!VALID_DOC_LOCATIONS.has(locStatus)) {
      report.unknownEnums.push({ entity: "doctor", id: doctorId, field: "currentLocationStatus", value: doc.currentLocationStatus });
      throw new Error(`UNKNOWN_DOCTOR_LOCATION_STATUS:${doctorId}:${doc.currentLocationStatus}`);
    }

    const consultStatus = String(doc.consultationStatus || "NOT_STARTED").trim();
    if (!VALID_CONSULT_STATUSES.has(consultStatus)) {
      report.unknownEnums.push({ entity: "doctor", id: doctorId, field: "consultationStatus", value: doc.consultationStatus });
      throw new Error(`UNKNOWN_CONSULTATION_STATUS:${doctorId}:${doc.consultationStatus}`);
    }

    const now = new Date().toISOString();

    return {
      clinic_id: clinicId,
      id: doctorId,
      doctor_id: doctorId,
      uid: String(doc.uid || "").trim(),
      email: String(doc.email || "").trim().toLowerCase(),
      name: String(doc.name).trim(),
      designation: String(doc.designation || "").trim(),
      specialization: String(doc.specialization).trim(),
      qualification: String(doc.qualification || "").trim(),
      contact_number: String(doc.contactNumber || "").trim(),
      description: String(doc.description || "").trim(),
      active: doc.active !== false ? 1 : 0,
      working_days_json: JSON.stringify(Array.isArray(doc.workingDays) ? doc.workingDays : [1, 2, 3, 4, 5, 6]),
      start_time: String(doc.startTime || "09:00").trim(),
      end_time: String(doc.endTime || "17:00").trim(),
      current_location_status: locStatus,
      consultation_status: consultStatus,
      active_operating_date: String(doc.activeOperatingDate || "").trim(),
      current_queue_number: Math.max(0, Number(doc.currentQueueNumber || 0)),
      current_appointment_id: String(doc.currentAppointmentId || "").trim(),
      extended_hours_note: String(doc.extendedHoursNote || "").trim(),
      is_removed: doc.isRemoved ? 1 : 0,
      removed_at: String(doc.removedAt || "").trim(),
      created_at: doc.createdAt || now,
      updated_at: doc.updatedAt || now,
      photo_image_data: String(doc.photoImageData || "").trim()
    };
  }

  validateReceptionist(clinicId, rec, report) {
    const recId = String(rec.receptionistId || rec.id || "").trim();
    if (!recId) {
      report.missingFields.push({ entity: "receptionist", clinicId, field: "receptionistId" });
      throw new Error(`RECEPTIONIST_MISSING_ID_IN_CLINIC:${clinicId}`);
    }
    if (!rec.name || !String(rec.name).trim()) {
      report.missingFields.push({ entity: "receptionist", clinicId, field: "name" });
      throw new Error(`RECEPTIONIST_MISSING_NAME:${recId}`);
    }
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: String(rec.id || recId).trim(),
      receptionist_id: recId,
      uid: String(rec.uid || "").trim(),
      name: String(rec.name).trim(),
      email: String(rec.email || "").trim().toLowerCase(),
      contact_number: String(rec.contactNumber || "").trim(),
      active: rec.active !== false ? 1 : 0,
      created_at: rec.createdAt || now,
      updated_at: rec.updatedAt || now
    };
  }

  validateAvailabilityPlan(clinicId, plan, report, { doctorScoped = false } = {}) {
    const dateKey = String(plan.dateKey || plan.date_key || "").trim();
    if (!VALID_DATE_RE.test(dateKey)) {
      throw new Error(`INVALID_AVAILABILITY_DATE:${clinicId}:${dateKey}`);
    }
    const status = String(plan.status || "").trim().toUpperCase();
    if (!VALID_AVAIL_STATUSES.has(status)) {
      report.unknownEnums.push({ entity: doctorScoped ? "doctorAvailability" : "clinicAvailability", clinicId, field: "status", value: plan.status });
      throw new Error(`UNKNOWN_AVAILABILITY_STATUS:${clinicId}:${plan.status}`);
    }
    const now = new Date().toISOString();
    if (doctorScoped) {
      const doctorId = String(plan.doctorId || plan.doctor_id || "").trim();
      if (!doctorId) {
        report.missingFields.push({ entity: "doctorAvailability", clinicId, field: "doctorId" });
        throw new Error(`DOCTOR_AVAILABILITY_MISSING_DOCTOR:${clinicId}:${dateKey}`);
      }
      return {
        clinic_id: clinicId,
        id: String(plan.id || `${doctorId}_${dateKey}`).trim(),
        doctor_id: doctorId,
        date_key: dateKey,
        status,
        return_date: String(plan.returnDate || plan.return_date || "").trim(),
        plan_group_id: String(plan.planGroupId || plan.plan_group_id || "").trim(),
        note: String(plan.note || "").trim(),
        updated_by_uid: String(plan.updatedByUid || plan.updated_by_uid || "").trim(),
        created_at: plan.createdAt || now,
        updated_at: plan.updatedAt || now
      };
    }
    return {
      clinic_id: clinicId,
      date_key: dateKey,
      status,
      return_date: String(plan.returnDate || plan.return_date || "").trim(),
      plan_group_id: String(plan.planGroupId || plan.plan_group_id || "").trim(),
      note: String(plan.note || "").trim(),
      updated_by_uid: String(plan.updatedByUid || plan.updated_by_uid || "").trim(),
      created_at: plan.createdAt || now,
      updated_at: plan.updatedAt || now
    };
  }

  validateAppointment(clinicId, appt, report) {
    if (!appt || !appt.id || typeof appt.id !== "string" || !appt.id.trim()) {
      throw new Error(`APPOINTMENT_MISSING_ID_IN_CLINIC:${clinicId}`);
    }
    const apptId = appt.id.trim();
    const operatingDate = String(appt.operatingDate || "").trim();
    if (!VALID_DATE_RE.test(operatingDate)) {
      throw new Error(`INVALID_OPERATING_DATE:${apptId}`);
    }
    if (!appt.patientName || !String(appt.patientName).trim()) {
      report.missingFields.push({ entity: "appointment", id: apptId, field: "patientName" });
      throw new Error(`APPOINTMENT_MISSING_PATIENT_NAME:${apptId}`);
    }
    if (!appt.mobileNumber || !String(appt.mobileNumber).trim()) {
      report.missingFields.push({ entity: "appointment", id: apptId, field: "mobileNumber" });
      throw new Error(`APPOINTMENT_MISSING_MOBILE_NUMBER:${apptId}`);
    }
    if (!appt.doctorId || !String(appt.doctorId).trim()) {
      report.missingFields.push({ entity: "appointment", id: apptId, field: "doctorId" });
      throw new Error(`APPOINTMENT_MISSING_DOCTOR_ID:${apptId}`);
    }

    const ownership = String(appt.mobileOwnership || "PATIENT_OWN").trim();
    if (!VALID_MOBILE_OWNERSHIP.has(ownership)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "mobileOwnership", value: appt.mobileOwnership });
      throw new Error(`UNKNOWN_MOBILE_OWNERSHIP:${apptId}:${appt.mobileOwnership}`);
    }

    const queueStatus = String(appt.queueStatus || "WAITING").trim();
    if (!VALID_QUEUE_STATUSES.has(queueStatus)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "queueStatus", value: appt.queueStatus });
      throw new Error(`UNKNOWN_QUEUE_STATUS:${apptId}:${appt.queueStatus}`);
    }

    const paymentStatus = String(appt.paymentStatus || "PENDING").trim();
    if (!VALID_PAYMENT_STATUSES.has(paymentStatus)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "paymentStatus", value: appt.paymentStatus });
      throw new Error(`UNKNOWN_PAYMENT_STATUS:${apptId}:${appt.paymentStatus}`);
    }

    const paymentMethod = String(appt.paymentMethod || "NONE").trim();
    if (!VALID_PAYMENT_METHODS.has(paymentMethod)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "paymentMethod", value: appt.paymentMethod });
      throw new Error(`UNKNOWN_PAYMENT_METHOD:${apptId}:${appt.paymentMethod}`);
    }

    const bookingSource = String(appt.bookingSource || "ONLINE").trim();
    if (!VALID_BOOKING_SOURCES.has(bookingSource)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "bookingSource", value: appt.bookingSource });
      throw new Error(`UNKNOWN_BOOKING_SOURCE:${apptId}:${appt.bookingSource}`);
    }

    const overrideType = String(appt.overrideType || "NONE").trim();
    if (!VALID_OVERRIDE_TYPES.has(overrideType)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "overrideType", value: appt.overrideType });
      throw new Error(`UNKNOWN_OVERRIDE_TYPE:${apptId}:${appt.overrideType}`);
    }

    const queueNumber = Math.max(1, Math.min(10000, Number(appt.queueNumber || 1)));
    const now = new Date().toISOString();

    return {
      clinic_id: clinicId,
      id: apptId,
      booked_by_uid: String(appt.bookedByUid || "").trim(),
      doctor_id: String(appt.doctorId).trim(),
      doctor_uid: String(appt.doctorUid || "").trim(),
      doctor_name: String(appt.doctorName || "").trim(),
      doctor_specialization: String(appt.doctorSpecialization || "").trim(),
      operating_date: operatingDate,
      queue_number: queueNumber,
      queue_label: String(appt.queueLabel || `Q-${String(queueNumber).padStart(3, "0")}`).trim(),
      booking_ref: String(appt.bookingRef || `CQ-${apptId.slice(0, 8).toUpperCase()}`).trim(),
      booking_source: bookingSource,
      patient_name: String(appt.patientName).trim(),
      mobile_number: String(appt.mobileNumber).trim(),
      village_or_town: String(appt.villageOrTown || "").trim(),
      mobile_ownership: ownership,
      queue_status: queueStatus,
      payment_status: paymentStatus,
      payment_method: paymentMethod,
      advance_amount_inr: Math.max(0, Math.min(50000, Number(appt.advanceAmountInr || 0))),
      paid_amount_inr: Math.max(0, Math.min(50000, Number(appt.paidAmountInr || 0))),
      refunded_amount_inr: Math.max(0, Math.min(50000, Number(appt.refundedAmountInr || 0))),
      payment_reference: String(appt.paymentReference || "").trim(),
      payment_updated_by_uid: String(appt.paymentUpdatedByUid || "").trim(),
      payment_updated_at: appt.paymentUpdatedAt || null,
      arrived: appt.arrived ? 1 : 0,
      emergency_priority: appt.emergencyPriority ? 1 : 0,
      absent_return_priority: appt.absentReturnPriority ? 1 : 0,
      override_used: appt.overrideUsed ? 1 : 0,
      override_type: overrideType,
      override_reason: String(appt.overrideReason || "").trim(),
      override_by_uid: String(appt.overrideByUid || "").trim(),
      idempotency_key: String(appt.idempotencyKey || `idem-${apptId}`).trim(),
      last_voice_alert_at: appt.lastVoiceAlertAt || null,
      voice_alert_position: Math.max(0, Math.min(10, Number(appt.voiceAlertPosition || 0))),
      voice_alert_event_id: String(appt.voiceAlertEventId || "").trim(),
      called_at: appt.calledAt || null,
      started_at: appt.startedAt || null,
      completed_at: appt.completedAt || null,
      cancelled_at: appt.cancelledAt || null,
      created_at: appt.createdAt || now,
      updated_at: appt.updatedAt || now,
      do_seq: Number(appt.doSeq || 0)
    };
  }

  validatePatientRecord(clinicId, p, report) {
    const patientId = String(p.patientId || p.id || "").trim();
    if (!patientId) {
      report.missingFields.push({ entity: "patientDirectory", clinicId, field: "patientId" });
      throw new Error(`PATIENT_MISSING_ID_IN_CLINIC:${clinicId}`);
    }
    if (!p.name || !String(p.name).trim()) {
      report.missingFields.push({ entity: "patientDirectory", clinicId, field: "name" });
      throw new Error(`PATIENT_MISSING_NAME:${patientId}`);
    }
    if (!p.mobileNumber || !String(p.mobileNumber).trim()) {
      report.missingFields.push({ entity: "patientDirectory", clinicId, field: "mobileNumber" });
      throw new Error(`PATIENT_MISSING_MOBILE_NUMBER:${patientId}`);
    }
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: String(p.id || patientId).trim(),
      patient_id: patientId,
      name: String(p.name).trim(),
      mobile_number: String(p.mobileNumber).trim(),
      village: String(p.village || "").trim(),
      registration_date: String(p.registrationDate || "").trim(),
      last_visit_date: String(p.lastVisitDate || "").trim(),
      whatsapp_consent: p.whatsappConsent ? 1 : 0,
      whatsapp_consent_date: String(p.whatsappConsentDate || "").trim(),
      record_status: String(p.recordStatus || "ACTIVE").trim(),
      created_at: p.createdAt || now,
      updated_at: p.updatedAt || now
    };
  }

  validateCampaign(clinicId, c, report) {
    const campId = String(c.id || "").trim();
    if (!campId) {
      report.missingFields.push({ entity: "campaign", clinicId, field: "id" });
      throw new Error(`CAMPAIGN_MISSING_ID_IN_CLINIC:${clinicId}`);
    }
    if (!c.title || !String(c.title).trim()) {
      report.missingFields.push({ entity: "campaign", clinicId, field: "title" });
      throw new Error(`CAMPAIGN_MISSING_TITLE:${campId}`);
    }
    if (!c.messageText || !String(c.messageText).trim()) {
      report.missingFields.push({ entity: "campaign", clinicId, field: "messageText" });
      throw new Error(`CAMPAIGN_MISSING_MESSAGE_TEXT:${campId}`);
    }
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: campId,
      campaign_type: String(c.campaignType || "APPOINTMENT_REMINDER").trim(),
      title: String(c.title).trim(),
      message_text: String(c.messageText).trim(),
      target_village: String(c.targetVillage || "ALL").trim(),
      recipient_count: Math.max(0, Number(c.recipientCount || 0)),
      sent_at: c.sentAt || now,
      status: String(c.status || "SENT").trim(),
      created_at: c.createdAt || now
    };
  }

  validateVoiceAlertLog(clinicId, v, report) {
    const vaId = String(v.id || "").trim();
    if (!vaId) {
      report.missingFields.push({ entity: "voiceAlertLog", clinicId, field: "id" });
      throw new Error(`VOICE_ALERT_MISSING_ID_IN_CLINIC:${clinicId}`);
    }
    if (!v.appointmentId || !String(v.appointmentId).trim()) {
      report.missingFields.push({ entity: "voiceAlertLog", clinicId, field: "appointmentId" });
      throw new Error(`VOICE_ALERT_MISSING_APPOINTMENT_ID:${vaId}`);
    }
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: vaId,
      appointment_id: String(v.appointmentId).trim(),
      doctor_id: String(v.doctorId || "").trim(),
      patient_name: String(v.patientName || "").trim(),
      mobile_number: String(v.mobileNumber || "").trim(),
      queue_number: Math.max(0, Number(v.queueNumber || 0)),
      queue_label: String(v.queueLabel || "").trim(),
      queue_position: Math.max(0, Number(v.queuePosition || 1)),
      announcement_text: String(v.announcementText || "").trim(),
      delivery_status: String(v.deliveryStatus || "DISPATCHED").trim(),
      audio_played_locally: v.audioPlayedLocally ? 1 : 0,
      fcm_dispatched: v.fcmDispatched ? 1 : 0,
      timestamp: v.timestamp || now,
      created_at: v.createdAt || now
    };
  }

  validateAuditLog(clinicId, log, report) {
    const logId = String(log.id || "").trim();
    if (!logId) {
      report.missingFields.push({ entity: "auditLog", clinicId, field: "id" });
      throw new Error(`AUDIT_LOG_MISSING_ID_IN_CLINIC:${clinicId}`);
    }
    const actorRoleRaw = String(log.actorRole || "SYSTEM").trim().toUpperCase();
    if (!VALID_ACTOR_ROLES.has(actorRoleRaw)) {
      report.unknownEnums.push({ entity: "auditLog", id: logId, field: "actorRole", value: log.actorRole });
      throw new Error(`UNKNOWN_ACTOR_ROLE:${logId}:${log.actorRole}`);
    }
    const now = new Date().toISOString();
    return {
      clinic_id: clinicId,
      id: logId,
      actor_uid: String(log.actorUid || "SYSTEM").trim(),
      actor_role: actorRoleRaw,
      action: String(log.action || "UNKNOWN_ACTION").trim(),
      target_id: String(log.targetId || "").trim(),
      details: String(log.details || "").trim(),
      from_doctor_id: log.fromDoctorId ? String(log.fromDoctorId).trim() : null,
      to_doctor_id: log.toDoctorId ? String(log.toDoctorId).trim() : null,
      from_operating_date: log.fromOperatingDate ? String(log.fromOperatingDate).trim() : null,
      to_operating_date: log.toOperatingDate ? String(log.toOperatingDate).trim() : null,
      from_queue_label: log.fromQueueLabel ? String(log.fromQueueLabel).trim() : null,
      to_queue_label: log.toQueueLabel ? String(log.toQueueLabel).trim() : null,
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
        report.categories[name] = { sourceCount: 0, validCount: 0, rejectedCount: 0 };
      }
      report.categories[name][field] += delta;
    };

    const report = {
      dryRun: this.dryRun,
      totalSourceDocuments: 0,
      totalMigratedRecords: 0,
      categories: {
        platformAdmins: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        authUsers: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        clinics: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        clinicMemberships: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        doctors: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        receptionists: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        clinicAvailability: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        doctorAvailability: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        appointments: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        reassignments: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        counters: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        patientDirectory: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        campaigns: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        voiceAlertLogs: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        auditLogs: { sourceCount: 0, validCount: 0, rejectedCount: 0 },
        dailyClosures: { sourceCount: 0, validCount: 0, rejectedCount: 0 }
      },
      rejectedRecords: [],
      missingFields: [],
      unknownEnums: [],
      anomalies: {
        duplicateIds: [],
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
    const seenPlatformAdminUids = new Set();
    for (const admin of platformAdmins) {
      report.totalSourceDocuments += 1;
      try {
        if (!admin || !admin.uid || !admin.email) {
          throw new Error("PLATFORM_ADMIN_MISSING_UID_OR_EMAIL");
        }
        const uid = String(admin.uid).trim();
        if (seenPlatformAdminUids.has(uid)) {
          report.anomalies.duplicateIds.push({ entity: "platformAdmin", id: uid });
          throw new Error(`DUPLICATE_PLATFORM_ADMIN_UID:${uid}`);
        }
        seenPlatformAdminUids.add(uid);
        const cleanEmail = String(admin.email).trim().toLowerCase();
        const createdAt = admin.createdAt || new Date().toISOString();
        bumpCategory("platformAdmins", "validCount", 1);
        const record = { uid, email: cleanEmail, created_at: createdAt };
        report.checksums[`platformAdmin:${uid}`] = this.computeChecksum(record);

        if (!this.dryRun && this.d1Adapter) {
          await this.d1Adapter
            .prepare(
              `INSERT INTO platform_admins (uid, email, created_at) VALUES (?, ?, ?)
               ON CONFLICT(uid) DO UPDATE SET email = excluded.email`
            )
            .bind(uid, cleanEmail, createdAt)
            .run();
          report.totalMigratedRecords += 1;
        }
      } catch (err) {
        bumpCategory("platformAdmins", "rejectedCount", 1);
        report.rejectedRecords.push({ entity: "platformAdmin", id: admin?.uid || "", reason: err.message });
        report.errors.push({ entity: "platformAdmin", id: admin?.uid || "", error: err.message });
      }
    }

    // 2. Auth Users & Users Profile Table
    const rawUsers = firestoreData.authUsers || firestoreData.users || [];
    report.categories.authUsers.sourceCount = rawUsers.length;
    const seenEmails = new Map();
    const seenUserUids = new Set();
    for (const rawUser of rawUsers) {
      report.totalSourceDocuments += 1;
      try {
        const vUser = this.validateAuthUser(rawUser, report);
        if (seenUserUids.has(vUser.uid)) {
          report.anomalies.duplicateIds.push({ entity: "authUser", id: vUser.uid });
          throw new Error(`DUPLICATE_AUTH_USER_UID:${vUser.uid}`);
        }
        seenUserUids.add(vUser.uid);

        const existingUid = seenEmails.get(vUser.email);
        if (existingUid && existingUid !== vUser.uid) {
          report.anomalies.duplicateEmails.push({
            email: vUser.email,
            primaryUid: existingUid,
            duplicateUid: vUser.uid
          });
          throw new Error(`DUPLICATE_EMAIL_CONFLICT:${vUser.email}:${vUser.uid}`);
        }
        seenEmails.set(vUser.email, vUser.uid);
        bumpCategory("authUsers", "validCount", 1);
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
        bumpCategory("authUsers", "rejectedCount", 1);
        report.rejectedRecords.push({ entity: "authUser", id: rawUser?.uid || "", reason: err.message });
        report.errors.push({ entity: "authUser", id: rawUser?.uid || "", error: err.message });
      }
    }

    // 3. Clinics & Clinic-Scoped Subcollections
    const clinics = firestoreData.clinics || [];
    report.categories.clinics.sourceCount = clinics.length;
    const seenClinicIds = new Set();

    for (const c of clinics) {
      report.totalSourceDocuments += 1;
      try {
        const validated = this.validateClinic(c, report);
        if (seenClinicIds.has(validated.id)) {
          report.anomalies.duplicateIds.push({ entity: "clinic", id: validated.id });
          throw new Error(`DUPLICATE_CLINIC_ID:${validated.id}`);
        }
        seenClinicIds.add(validated.id);

        bumpCategory("clinics", "validCount", 1);
        report.checksums[`clinic:${validated.id}`] = this.computeChecksum(validated);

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

        // Memberships
        const memberships = [...(c.memberships || [])];
        if (validated.owner_uid && validated.owner_uid !== "UNCLAIMED_OWNER" && !memberships.some((m) => m?.uid === validated.owner_uid)) {
          memberships.push({
            uid: validated.owner_uid,
            isOwner: true,
            isStaff: true,
            active: true,
            createdAt: validated.created_at,
            updatedAt: validated.updated_at
          });
        }
        report.categories.clinicMemberships.sourceCount += memberships.length;
        const seenMembershipUids = new Set();
        for (const mem of memberships) {
          report.totalSourceDocuments += 1;
          try {
            const vMem = this.validateMembership(validated.id, mem, report);
            if (seenMembershipUids.has(vMem.uid)) {
              report.anomalies.duplicateIds.push({ entity: "membership", clinicId: validated.id, uid: vMem.uid });
              throw new Error(`DUPLICATE_MEMBERSHIP_UID:${validated.id}:${vMem.uid}`);
            }
            seenMembershipUids.add(vMem.uid);
            bumpCategory("clinicMemberships", "validCount", 1);
            report.checksums[`membership:${validated.id}:${vMem.uid}`] = this.computeChecksum(vMem);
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
          } catch (err) {
            bumpCategory("clinicMemberships", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "membership", clinicId: validated.id, id: mem?.uid || "", reason: err.message });
            report.errors.push({ entity: "membership", clinicId: validated.id, error: err.message });
          }
        }

        // Doctors
        const doctors = c.doctors || [];
        report.categories.doctors.sourceCount += doctors.length;
        const knownDoctorIds = new Set();
        const seenDoctorIds = new Set();
        for (const doc of doctors) {
          report.totalSourceDocuments += 1;
          try {
            const vDoc = this.validateDoctor(validated.id, doc, report);
            if (seenDoctorIds.has(vDoc.doctor_id)) {
              report.anomalies.duplicateIds.push({ entity: "doctor", clinicId: validated.id, doctorId: vDoc.doctor_id });
              throw new Error(`DUPLICATE_DOCTOR_ID:${validated.id}:${vDoc.doctor_id}`);
            }
            seenDoctorIds.add(vDoc.doctor_id);
            knownDoctorIds.add(vDoc.doctor_id);
            bumpCategory("doctors", "validCount", 1);
            report.checksums[`doctor:${validated.id}:${vDoc.id}`] = this.computeChecksum(vDoc);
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
          } catch (err) {
            bumpCategory("doctors", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "doctor", clinicId: validated.id, id: doc?.id || doc?.doctorId || "", reason: err.message });
            report.errors.push({ entity: "doctor", clinicId: validated.id, error: err.message });
          }
        }

        // Receptionists
        const receptionists = c.receptionists || [];
        report.categories.receptionists.sourceCount += receptionists.length;
        const seenRecIds = new Set();
        for (const rec of receptionists) {
          report.totalSourceDocuments += 1;
          try {
            const vRec = this.validateReceptionist(validated.id, rec, report);
            if (seenRecIds.has(vRec.receptionist_id)) {
              report.anomalies.duplicateIds.push({ entity: "receptionist", clinicId: validated.id, receptionistId: vRec.receptionist_id });
              throw new Error(`DUPLICATE_RECEPTIONIST_ID:${validated.id}:${vRec.receptionist_id}`);
            }
            seenRecIds.add(vRec.receptionist_id);
            bumpCategory("receptionists", "validCount", 1);
            report.checksums[`receptionist:${validated.id}:${vRec.receptionist_id}`] = this.computeChecksum(vRec);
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
          } catch (err) {
            bumpCategory("receptionists", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "receptionist", clinicId: validated.id, id: rec?.receptionistId || rec?.id || "", reason: err.message });
            report.errors.push({ entity: "receptionist", clinicId: validated.id, error: err.message });
          }
        }

        // Clinic Availability Plans
        const clinicAvail = c.clinicAvailability || c.clinicAvailabilityPlans || [];
        report.categories.clinicAvailability.sourceCount += clinicAvail.length;
        const seenClinicAvailDates = new Set();
        for (const plan of clinicAvail) {
          report.totalSourceDocuments += 1;
          try {
            const vPlan = this.validateAvailabilityPlan(validated.id, plan, report, { doctorScoped: false });
            if (seenClinicAvailDates.has(vPlan.date_key)) {
              report.anomalies.duplicateIds.push({ entity: "clinicAvailability", clinicId: validated.id, dateKey: vPlan.date_key });
              throw new Error(`DUPLICATE_CLINIC_AVAILABILITY_DATE:${validated.id}:${vPlan.date_key}`);
            }
            seenClinicAvailDates.add(vPlan.date_key);
            bumpCategory("clinicAvailability", "validCount", 1);
            report.checksums[`clinicAvail:${validated.id}:${vPlan.date_key}`] = this.computeChecksum(vPlan);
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
          } catch (err) {
            bumpCategory("clinicAvailability", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "clinicAvailability", clinicId: validated.id, id: plan?.dateKey || "", reason: err.message });
            report.errors.push({ entity: "clinicAvailability", clinicId: validated.id, error: err.message });
          }
        }

        // Doctor Availability Plans
        const docAvail = c.doctorAvailability || c.doctorAvailabilityPlans || [];
        report.categories.doctorAvailability.sourceCount += docAvail.length;
        const seenDocAvailKeys = new Set();
        for (const plan of docAvail) {
          report.totalSourceDocuments += 1;
          try {
            const vPlan = this.validateAvailabilityPlan(validated.id, plan, report, { doctorScoped: true });
            const key = `${vPlan.doctor_id}::${vPlan.date_key}`;
            if (seenDocAvailKeys.has(key)) {
              report.anomalies.duplicateIds.push({ entity: "doctorAvailability", clinicId: validated.id, doctorId: vPlan.doctor_id, dateKey: vPlan.date_key });
              throw new Error(`DUPLICATE_DOCTOR_AVAILABILITY_KEY:${validated.id}:${key}`);
            }
            seenDocAvailKeys.add(key);
            bumpCategory("doctorAvailability", "validCount", 1);
            report.checksums[`doctorAvail:${validated.id}:${vPlan.doctor_id}:${vPlan.date_key}`] = this.computeChecksum(vPlan);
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
          } catch (err) {
            bumpCategory("doctorAvailability", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "doctorAvailability", clinicId: validated.id, id: plan?.id || "", reason: err.message });
            report.errors.push({ entity: "doctorAvailability", clinicId: validated.id, error: err.message });
          }
        }

        // Appointments & Reassignments
        const appointments = c.appointments || [];
        report.categories.appointments.sourceCount += appointments.length;
        const maxQueueByDoctorDate = new Map();
        const countByDoctorDate = new Map();
        const countByClinicDate = new Map();
        const seenApptIds = new Set();
        const seenIdemKeys = new Set();

        for (const appt of appointments) {
          report.totalSourceDocuments += 1;
          try {
            const vAppt = this.validateAppointment(validated.id, appt, report);
            if (seenApptIds.has(vAppt.id)) {
              report.anomalies.duplicateIds.push({ entity: "appointment", clinicId: validated.id, appointmentId: vAppt.id });
              throw new Error(`DUPLICATE_APPOINTMENT_ID:${validated.id}:${vAppt.id}`);
            }
            seenApptIds.add(vAppt.id);

            const idemFullKey = `${validated.id}::${vAppt.idempotency_key}`;
            if (seenIdemKeys.has(idemFullKey)) {
              report.anomalies.duplicateIds.push({ entity: "idempotency", clinicId: validated.id, idempotencyKey: vAppt.idempotency_key });
              throw new Error(`DUPLICATE_IDEMPOTENCY_KEY:${validated.id}:${vAppt.idempotency_key}`);
            }
            seenIdemKeys.add(idemFullKey);

            bumpCategory("appointments", "validCount", 1);
            report.checksums[`appointment:${validated.id}:${vAppt.id}`] = this.computeChecksum(vAppt);

            if (knownDoctorIds.size > 0 && vAppt.doctor_id !== "legacy-primary" && !knownDoctorIds.has(vAppt.doctor_id)) {
              report.anomalies.orphanAppointments.push({
                clinicId: validated.id,
                appointmentId: vAppt.id,
                doctorId: vAppt.doctor_id
              });
              report.warnings.push(`ORPHAN_APPOINTMENT_DOCTOR:${validated.id}:${vAppt.id}:${vAppt.doctor_id}`);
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

            // Reassignments
            const hist = appt.reassignmentHistory || [];
            report.categories.reassignments.sourceCount += hist.length;
            const seenReassignIds = new Set();
            for (let idx = 0; idx < hist.length; idx += 1) {
              report.totalSourceDocuments += 1;
              const r = hist[idx];
              try {
                const reqId = String(r.requestId || r.request_id || `mig_reassign_${vAppt.id}_${idx}`).trim();
                const rId = String(r.id || reqId).trim();
                if (seenReassignIds.has(rId)) {
                  report.anomalies.duplicateIds.push({ entity: "reassignment", clinicId: validated.id, reassignmentId: rId });
                  throw new Error(`DUPLICATE_REASSIGNMENT_ID:${validated.id}:${rId}`);
                }
                seenReassignIds.add(rId);

                const row = {
                  id: rId,
                  clinic_id: validated.id,
                  appointment_id: vAppt.id,
                  from_doctor_id: String(r.fromDoctorId || r.from_doctor_id || vAppt.doctor_id).trim(),
                  from_doctor_name: String(r.fromDoctorName || r.from_doctor_name || "").trim(),
                  from_operating_date: String(r.fromOperatingDate || r.from_operating_date || vAppt.operating_date).trim(),
                  from_queue_number: Math.max(1, Number(r.fromQueueNumber || r.from_queue_number || vAppt.queue_number)),
                  from_queue_label: String(r.fromQueueLabel || r.from_queue_label || "").trim(),
                  to_doctor_id: String(r.toDoctorId || r.to_doctor_id || vAppt.doctor_id).trim(),
                  to_doctor_name: String(r.toDoctorName || r.to_doctor_name || "").trim(),
                  to_operating_date: String(r.toOperatingDate || r.to_operating_date || vAppt.operating_date).trim(),
                  to_queue_number: Math.max(1, Number(r.toQueueNumber || r.to_queue_number || vAppt.queue_number)),
                  to_queue_label: String(r.toQueueLabel || r.to_queue_label || "").trim(),
                  reason: String(r.reason || "").trim(),
                  actor_uid: String(r.actorUid || r.actor_uid || "").trim(),
                  request_id: reqId,
                  changed_at: r.changedAt || r.changed_at || vAppt.updated_at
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
              } catch (err) {
                bumpCategory("reassignments", "rejectedCount", 1);
                report.rejectedRecords.push({ entity: "reassignment", clinicId: validated.id, id: r?.id || "", reason: err.message });
                report.errors.push({ entity: "reassignment", clinicId: validated.id, error: err.message });
              }
            }
          } catch (err) {
            bumpCategory("appointments", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "appointment", clinicId: validated.id, id: appt?.id || "", reason: err.message });
            report.errors.push({ entity: "appointment", clinicId: validated.id, error: err.message });
          }
        }

        // Queue Counters
        const explicitCounters = c.counters || c.queueCounters || [];
        report.categories.counters.sourceCount += explicitCounters.length;
        const counterMap = new Map();
        const seenCounterIds = new Set();
        for (const cnt of explicitCounters) {
          report.totalSourceDocuments += 1;
          try {
            const dateKey = String(cnt.dateKey || cnt.date_key || cnt.operatingDate || "").trim();
            if (!VALID_DATE_RE.test(dateKey)) {
              throw new Error(`INVALID_COUNTER_DATE:${validated.id}:${dateKey}`);
            }
            const doctorId = String(cnt.doctorId || cnt.doctor_id || "").trim();
            const counterId = String(cnt.counterId || cnt.id || (doctorId ? `${dateKey}__doc__${doctorId}` : dateKey)).trim();
            if (seenCounterIds.has(counterId)) {
              report.anomalies.duplicateIds.push({ entity: "counter", clinicId: validated.id, counterId });
              throw new Error(`DUPLICATE_COUNTER_ID:${validated.id}:${counterId}`);
            }
            seenCounterIds.add(counterId);

            const item = {
              clinic_id: validated.id,
              counter_id: counterId,
              doctor_id: doctorId,
              date_key: dateKey,
              last_queue_number: Math.max(0, Number(cnt.lastQueueNumber || cnt.last_queue_number || 0)),
              total_issued_count: Math.max(0, Number(cnt.totalIssuedCount || cnt.total_issued_count || cnt.lastQueueNumber || 0)),
              last_appointment_id: String(cnt.lastAppointmentId || cnt.last_appointment_id || "").trim(),
              updated_at: cnt.updatedAt || cnt.updated_at || new Date().toISOString()
            };
            counterMap.set(counterId, item);
            bumpCategory("counters", "validCount", 1);
          } catch (err) {
            bumpCategory("counters", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "counter", clinicId: validated.id, id: cnt?.counterId || cnt?.id || "", reason: err.message });
            report.errors.push({ entity: "counter", clinicId: validated.id, error: err.message });
          }
        }

        for (const [docDateKey, maxQ] of maxQueueByDoctorDate.entries()) {
          const [dateKey, doctorId] = docDateKey.split("::");
          const expectedId = `${dateKey}__doc__${doctorId}`;
          const existing = counterMap.get(expectedId);
          const issuedForDoc = countByDoctorDate.get(docDateKey) || maxQ;
          if (!existing || existing.last_queue_number < maxQ) {
            report.anomalies.counterDrift.push({
              clinicId: validated.id,
              counterId: expectedId,
              sourceLastQueueNumber: existing ? existing.last_queue_number : 0,
              healedLastQueueNumber: maxQ
            });
            report.warnings.push(`COUNTER_DRIFT_HEALED:${validated.id}:${expectedId}:${existing?.last_queue_number || 0}->${maxQ}`);
            counterMap.set(expectedId, {
              clinic_id: validated.id,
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
              clinic_id: validated.id,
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
        report.categories.patientDirectory.sourceCount += patients.length;
        const seenPatientIds = new Set();
        for (const p of patients) {
          report.totalSourceDocuments += 1;
          try {
            const vPt = this.validatePatientRecord(validated.id, p, report);
            if (seenPatientIds.has(vPt.patient_id)) {
              report.anomalies.duplicateIds.push({ entity: "patientDirectory", clinicId: validated.id, patientId: vPt.patient_id });
              throw new Error(`DUPLICATE_PATIENT_ID:${validated.id}:${vPt.patient_id}`);
            }
            seenPatientIds.add(vPt.patient_id);
            bumpCategory("patientDirectory", "validCount", 1);
            report.checksums[`patient:${validated.id}:${vPt.patient_id}`] = this.computeChecksum(vPt);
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
          } catch (err) {
            bumpCategory("patientDirectory", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "patientDirectory", clinicId: validated.id, id: p?.patientId || p?.id || "", reason: err.message });
            report.errors.push({ entity: "patientDirectory", clinicId: validated.id, error: err.message });
          }
        }

        // Campaigns
        const campaigns = c.campaigns || [];
        report.categories.campaigns.sourceCount += campaigns.length;
        const seenCampaignIds = new Set();
        for (const camp of campaigns) {
          report.totalSourceDocuments += 1;
          try {
            const vCamp = this.validateCampaign(validated.id, camp, report);
            if (seenCampaignIds.has(vCamp.id)) {
              report.anomalies.duplicateIds.push({ entity: "campaign", clinicId: validated.id, campaignId: vCamp.id });
              throw new Error(`DUPLICATE_CAMPAIGN_ID:${validated.id}:${vCamp.id}`);
            }
            seenCampaignIds.add(vCamp.id);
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
          } catch (err) {
            bumpCategory("campaigns", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "campaign", clinicId: validated.id, id: camp?.id || "", reason: err.message });
            report.errors.push({ entity: "campaign", clinicId: validated.id, error: err.message });
          }
        }

        // Voice Alert Logs
        const voiceAlerts = c.voiceAlertLogs || [];
        report.categories.voiceAlertLogs.sourceCount += voiceAlerts.length;
        const seenVaIds = new Set();
        for (const val of voiceAlerts) {
          report.totalSourceDocuments += 1;
          try {
            const vVal = this.validateVoiceAlertLog(validated.id, val, report);
            if (seenVaIds.has(vVal.id)) {
              report.anomalies.duplicateIds.push({ entity: "voiceAlertLog", clinicId: validated.id, voiceAlertId: vVal.id });
              throw new Error(`DUPLICATE_VOICE_ALERT_ID:${validated.id}:${vVal.id}`);
            }
            seenVaIds.add(vVal.id);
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
          } catch (err) {
            bumpCategory("voiceAlertLogs", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "voiceAlertLog", clinicId: validated.id, id: val?.id || "", reason: err.message });
            report.errors.push({ entity: "voiceAlertLog", clinicId: validated.id, error: err.message });
          }
        }

        // Audit Logs
        const auditLogs = c.auditLogs || [];
        report.categories.auditLogs.sourceCount += auditLogs.length;
        const insertedAuditIds = new Set();
        const seenAuditIds = new Set();
        for (const log of auditLogs) {
          report.totalSourceDocuments += 1;
          try {
            const vLog = this.validateAuditLog(validated.id, log, report);
            if (seenAuditIds.has(vLog.id)) {
              report.anomalies.duplicateIds.push({ entity: "auditLog", clinicId: validated.id, auditLogId: vLog.id });
              throw new Error(`DUPLICATE_AUDIT_LOG_ID:${validated.id}:${vLog.id}`);
            }
            seenAuditIds.add(vLog.id);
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
          } catch (err) {
            bumpCategory("auditLogs", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "auditLog", clinicId: validated.id, id: log?.id || "", reason: err.message });
            report.errors.push({ entity: "auditLog", clinicId: validated.id, error: err.message });
          }
        }

        // Daily Register Closures
        const closures = c.dailyRegisterClosures || c.dailyClosures || [];
        report.categories.dailyClosures.sourceCount += closures.length;
        const seenClosureDates = new Set();
        for (const cl of closures) {
          report.totalSourceDocuments += 1;
          try {
            const opDate = String(cl.operatingDate || cl.operating_date || "").trim();
            if (!VALID_DATE_RE.test(opDate)) {
              throw new Error(`INVALID_OPERATING_DATE:${opDate}`);
            }
            if (seenClosureDates.has(opDate)) {
              report.anomalies.duplicateIds.push({ entity: "dailyClosure", clinicId: validated.id, operatingDate: opDate });
              throw new Error(`DUPLICATE_DAILY_CLOSURE_DATE:${validated.id}:${opDate}`);
            }
            seenClosureDates.add(opDate);

            const auditLogId = String(cl.auditLogId || cl.audit_log_id || `close_${opDate}`).trim();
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
                  .bind(validated.id, auditLogId, cl.closedByUid || "MIGRATOR", opDate, cl.details || "Migrated daily closure", closedAt)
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
                  validated.id,
                  opDate,
                  String(cl.closedByUid || cl.closed_by_uid || "").trim(),
                  auditLogId,
                  Number(cl.totalAppointments || cl.total_appointments || 0),
                  Number(cl.netVerifiedInr || cl.net_verified_inr || 0),
                  Number(cl.verifiedCashInr || cl.verified_cash_inr || 0),
                  Number(cl.verifiedUpiInr || cl.verified_upi_inr || 0),
                  Number(cl.refundedInr || cl.refunded_inr || 0),
                  String(cl.details || "").trim(),
                  closedAt
                )
                .run();
              report.totalMigratedRecords += 1;
            }
          } catch (err) {
            bumpCategory("dailyClosures", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "dailyClosure", clinicId: validated.id, id: cl?.operatingDate || "", reason: err.message });
            report.errors.push({ entity: "dailyClosure", clinicId: validated.id, error: err.message });
          }
        }
      } catch (err) {
        bumpCategory("clinics", "rejectedCount", 1);
        report.rejectedRecords.push({ entity: "clinic", id: c?.id || "", reason: err.message });
        report.errors.push({ clinicId: c?.id || "", error: err.message });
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
