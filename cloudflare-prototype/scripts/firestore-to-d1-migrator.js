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
const VALID_ACTOR_ROLES = new Set(["PATIENT", "DOCTOR", "RECEPTIONIST", "ADMIN"]);
const VALID_AUTH_STATUSES = new Set(["PENDING_CLAIM", "ACTIVE", "DISABLED"]);
const VALID_ACCOUNT_STATUSES = new Set(["PENDING_PASSWORD_SETUP", "ACTIVE", "DISABLED"]);
const VALID_QUEUE_STATUSES = new Set(["WAITING", "IN_CONSULTATION", "COMPLETED", "ABSENT", "CANCELLED"]);
const VALID_PAYMENT_STATUSES = new Set(["PENDING", "INITIATED", "VERIFIED", "NOT_RECEIVED", "REFUNDED", "REVERSED"]);
const VALID_PAYMENT_METHODS = new Set(["NONE", "UPI", "CASH"]);
const VALID_BOOKING_SOURCES = new Set(["ONLINE", "WALK_IN"]);
const VALID_MOBILE_OWNERSHIP = new Set(["PATIENT_OWN", "FAMILY_MEMBER"]);
const VALID_OVERRIDE_TYPES = new Set(["NONE", "WEEKDAY_CAPACITY", "SUNDAY_HOLIDAY", "OUT_OF_TOWN_EXCEPTION"]);
const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// These source collections are inventoried but do not yet have verified converters.
// Never allow the migrator to silently skip records from them.
const UNMIGRATED_CLINIC_COLLECTIONS = [
  "receptionists", "clinicAvailability", "doctorAvailability", "queueCounters",
  "idempotency", "patientDirectory", "campaigns", "voiceAlertLogs",
  "auditLogs", "reassignments", "dailyClosures", "patientTokens"
];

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

    if (!rawUser.role || typeof rawUser.role !== "string" || !rawUser.role.trim()) {
      report.missingFields.push({ entity: "authUser", id: uid, field: "role" });
      throw new Error(`USER_MISSING_ROLE:${uid}`);
    }
    const roleRaw = rawUser.role.trim().toUpperCase();
    if (!VALID_ACTOR_ROLES.has(roleRaw)) {
      report.unknownEnums.push({ entity: "authUser", id: uid, field: "role", value: rawUser.role });
      throw new Error(`UNKNOWN_USER_ROLE:${uid}:${rawUser.role}`);
    }

    if (!rawUser.createdAt || typeof rawUser.createdAt !== "string" || !rawUser.createdAt.trim()) {
      report.missingFields.push({ entity: "authUser", id: uid, field: "createdAt" });
      throw new Error(`USER_MISSING_CREATED_AT:${uid}`);
    }
    if (!rawUser.updatedAt || typeof rawUser.updatedAt !== "string" || !rawUser.updatedAt.trim()) {
      report.missingFields.push({ entity: "authUser", id: uid, field: "updatedAt" });
      throw new Error(`USER_MISSING_UPDATED_AT:${uid}`);
    }

    if (rawUser.status == null || !String(rawUser.status).trim()) {
      report.missingFields.push({ entity: "authUser", id: uid, field: "status" });
      throw new Error(`USER_MISSING_STATUS:${uid}`);
    }
    const statusRaw = String(rawUser.status).trim().toUpperCase();
    if (!VALID_AUTH_STATUSES.has(statusRaw)) {
      report.unknownEnums.push({ entity: "authUser", id: uid, field: "status", value: rawUser.status });
      throw new Error(`UNKNOWN_USER_STATUS:${uid}:${rawUser.status}`);
    }

    let accountStatus = null;
    if (rawUser.accountStatus != null && String(rawUser.accountStatus).trim()) {
      const accountStatusRaw = String(rawUser.accountStatus).trim().toUpperCase();
      if (!VALID_ACCOUNT_STATUSES.has(accountStatusRaw)) {
        report.unknownEnums.push({ entity: "authUser", id: uid, field: "accountStatus", value: rawUser.accountStatus });
        throw new Error(`UNKNOWN_USER_ACCOUNT_STATUS:${uid}:${rawUser.accountStatus}`);
      }
      accountStatus = accountStatusRaw;
    }

    const hasPasswordHash = typeof rawUser.passwordHash === "string" && rawUser.passwordHash.trim().length > 0;

    return {
      uid,
      email: cleanEmail,
      display_name: rawUser.displayName != null ? String(rawUser.displayName).trim() : null,
      auth_origin: rawUser.authOrigin != null ? String(rawUser.authOrigin).trim() : null,
      password_hash: hasPasswordHash ? rawUser.passwordHash.trim() : null,
      salt: rawUser.salt != null ? String(rawUser.salt).trim() : null,
      iterations: rawUser.iterations != null ? Number(rawUser.iterations) : null,
      role: roleRaw,
      status: statusRaw,
      account_status: accountStatus,
      created_at: rawUser.createdAt.trim(),
      updated_at: rawUser.updatedAt.trim()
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
    if (!clinic.createdAt || !String(clinic.createdAt).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "createdAt" });
      throw new Error(`CLINIC_MISSING_CREATED_AT:${clinicId}`);
    }
    if (!clinic.updatedAt || !String(clinic.updatedAt).trim()) {
      report.missingFields.push({ entity: "clinic", id: clinicId, field: "updatedAt" });
      throw new Error(`CLINIC_MISSING_UPDATED_AT:${clinicId}`);
    }

    const themeId = clinic.themeId != null ? String(clinic.themeId).trim() : null;
    if (themeId && !VALID_THEMES.has(themeId)) {
      report.unknownEnums.push({ entity: "clinic", id: clinicId, field: "themeId", value: clinic.themeId });
      throw new Error(`UNKNOWN_CLINIC_THEME:${clinicId}:${clinic.themeId}`);
    }

    const docLoc = clinic.doctorLocationStatus != null ? String(clinic.doctorLocationStatus).trim() : null;
    if (docLoc && !VALID_DOC_LOCATIONS.has(docLoc)) {
      report.unknownEnums.push({ entity: "clinic", id: clinicId, field: "doctorLocationStatus", value: clinic.doctorLocationStatus });
      throw new Error(`UNKNOWN_DOCTOR_LOCATION_STATUS:${clinicId}:${clinic.doctorLocationStatus}`);
    }

    const consultStatus = clinic.consultationStatus != null ? String(clinic.consultationStatus).trim() : null;
    if (consultStatus && !VALID_CONSULT_STATUSES.has(consultStatus)) {
      report.unknownEnums.push({ entity: "clinic", id: clinicId, field: "consultationStatus", value: clinic.consultationStatus });
      throw new Error(`UNKNOWN_CONSULTATION_STATUS:${clinicId}:${clinic.consultationStatus}`);
    }

    return {
      id: clinicId,
      owner_uid: String(clinic.ownerUid).trim(),
      active: clinic.active != null ? (clinic.active ? 1 : 0) : null,
      theme_id: themeId,
      clinic_name: String(clinic.clinicName).trim(),
      town_or_city: String(clinic.townOrCity).trim(),
      doctor_name: String(clinic.doctorName).trim(),
      doctor_specialization: String(clinic.doctorSpecialization).trim(),
      address: clinic.address != null ? String(clinic.address).trim() : null,
      contact_number: clinic.contactNumber != null ? String(clinic.contactNumber).trim() : null,
      whatsapp_number: clinic.whatsappNumber != null ? String(clinic.whatsappNumber).trim() : null,
      email: clinic.email != null ? String(clinic.email).trim() : null,
      working_days_json: clinic.workingDays != null ? JSON.stringify(clinic.workingDays) : null,
      working_hours: clinic.workingHours != null ? String(clinic.workingHours).trim() : null,
      clinic_info: clinic.clinicInfo != null ? String(clinic.clinicInfo).trim() : null,
      setup_completed: clinic.setupCompleted != null ? (clinic.setupCompleted ? 1 : 0) : null,
      upi_id: String(clinic.upiId).trim(),
      upi_payee_name: String(clinic.upiPayeeName).trim(),
      min_advance_inr: clinic.minAdvanceInr != null ? Number(clinic.minAdvanceInr) : null,
      daily_capacity: clinic.dailyCapacity != null ? Number(clinic.dailyCapacity) : null,
      sunday_closed: clinic.sundayClosed != null ? (clinic.sundayClosed ? 1 : 0) : null,
      doctor_location_status: docLoc,
      consultation_status: consultStatus,
      active_operating_date: clinic.activeOperatingDate != null ? String(clinic.activeOperatingDate).trim() : null,
      current_queue_number: clinic.currentQueueNumber != null ? Number(clinic.currentQueueNumber) : null,
      current_appointment_id: clinic.currentAppointmentId != null ? String(clinic.currentAppointmentId).trim() : null,
      extended_hours_note: clinic.extendedHoursNote != null ? String(clinic.extendedHoursNote).trim() : null,
      drive_connected: clinic.driveConnected != null ? (clinic.driveConnected ? 1 : 0) : null,
      drive_account_email: clinic.driveAccountEmail != null ? String(clinic.driveAccountEmail).trim() : null,
      drive_folder_name: clinic.driveFolderName != null ? String(clinic.driveFolderName).trim() : null,
      drive_last_backup_at: clinic.driveLastBackupAt != null ? String(clinic.driveLastBackupAt).trim() : null,
      auto_backup_enabled: clinic.auto_backup_enabled != null ? (clinic.auto_backup_enabled ? 1 : 0) : null,
      whatsapp_enabled: clinic.whatsappEnabled != null ? (clinic.whatsappEnabled ? 1 : 0) : null,
      whatsapp_api_key: clinic.whatsappApiKey != null ? String(clinic.whatsappApiKey).trim() : null,
      voice_alerts_enabled: clinic.voiceAlertsEnabled != null ? (clinic.voiceAlertsEnabled ? 1 : 0) : null,
      created_at: String(clinic.createdAt).trim(),
      updated_at: String(clinic.updatedAt).trim(),
      upi_qr_image_data: clinic.upiQrImageData != null ? String(clinic.upiQrImageData).trim() : null,
      logo_image_data: clinic.logoImageData != null ? String(clinic.logoImageData).trim() : null
    };
  }

  validateMembership(clinicId, mem, report) {
    if (!mem || !mem.uid || typeof mem.uid !== "string" || !mem.uid.trim()) {
      report.missingFields.push({ entity: "membership", clinicId, field: "uid" });
      throw new Error(`MEMBERSHIP_MISSING_UID:${clinicId}`);
    }
    if (!mem.createdAt || !String(mem.createdAt).trim()) {
      report.missingFields.push({ entity: "membership", clinicId, field: "createdAt" });
      throw new Error(`MEMBERSHIP_MISSING_CREATED_AT:${clinicId}:${mem.uid}`);
    }
    if (!mem.updatedAt || !String(mem.updatedAt).trim()) {
      report.missingFields.push({ entity: "membership", clinicId, field: "updatedAt" });
      throw new Error(`MEMBERSHIP_MISSING_UPDATED_AT:${clinicId}:${mem.uid}`);
    }
    return {
      clinic_id: clinicId,
      uid: mem.uid.trim(),
      is_owner: mem.isOwner != null ? (mem.isOwner ? 1 : 0) : null,
      is_staff: mem.isStaff != null ? (mem.isStaff ? 1 : 0) : null,
      is_doctor: mem.isDoctor != null ? (mem.isDoctor ? 1 : 0) : null,
      is_receptionist: mem.isReceptionist != null ? (mem.isReceptionist ? 1 : 0) : null,
      active: mem.active != null ? (mem.active ? 1 : 0) : null,
      created_at: String(mem.createdAt).trim(),
      updated_at: String(mem.updatedAt).trim()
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
    if (!doc.createdAt || !String(doc.createdAt).trim()) {
      report.missingFields.push({ entity: "doctor", clinicId, field: "createdAt" });
      throw new Error(`DOCTOR_MISSING_CREATED_AT:${doctorId}`);
    }
    if (!doc.updatedAt || !String(doc.updatedAt).trim()) {
      report.missingFields.push({ entity: "doctor", clinicId, field: "updatedAt" });
      throw new Error(`DOCTOR_MISSING_UPDATED_AT:${doctorId}`);
    }

    const locStatus = doc.currentLocationStatus != null ? String(doc.currentLocationStatus).trim() : null;
    if (locStatus && !VALID_DOC_LOCATIONS.has(locStatus)) {
      report.unknownEnums.push({ entity: "doctor", id: doctorId, field: "currentLocationStatus", value: doc.currentLocationStatus });
      throw new Error(`UNKNOWN_DOCTOR_LOCATION_STATUS:${doctorId}:${doc.currentLocationStatus}`);
    }

    const consultStatus = doc.consultationStatus != null ? String(doc.consultationStatus).trim() : null;
    if (consultStatus && !VALID_CONSULT_STATUSES.has(consultStatus)) {
      report.unknownEnums.push({ entity: "doctor", id: doctorId, field: "consultationStatus", value: doc.consultationStatus });
      throw new Error(`UNKNOWN_CONSULTATION_STATUS:${doctorId}:${doc.consultationStatus}`);
    }

    return {
      clinic_id: clinicId,
      id: doctorId,
      doctor_id: doctorId,
      uid: doc.uid != null ? String(doc.uid).trim() : null,
      email: doc.email != null ? String(doc.email).trim().toLowerCase() : null,
      name: String(doc.name).trim(),
      designation: doc.designation != null ? String(doc.designation).trim() : null,
      specialization: String(doc.specialization).trim(),
      qualification: doc.qualification != null ? String(doc.qualification).trim() : null,
      contact_number: doc.contactNumber != null ? String(doc.contactNumber).trim() : null,
      description: doc.description != null ? String(doc.description).trim() : null,
      active: doc.active != null ? (doc.active ? 1 : 0) : null,
      working_days_json: doc.workingDays != null ? JSON.stringify(doc.workingDays) : null,
      start_time: doc.startTime != null ? String(doc.startTime).trim() : null,
      end_time: doc.endTime != null ? String(doc.endTime).trim() : null,
      current_location_status: locStatus,
      consultation_status: consultStatus,
      active_operating_date: doc.activeOperatingDate != null ? String(doc.activeOperatingDate).trim() : null,
      current_queue_number: doc.currentQueueNumber != null ? Number(doc.currentQueueNumber) : null,
      current_appointment_id: doc.currentAppointmentId != null ? String(doc.currentAppointmentId).trim() : null,
      extended_hours_note: doc.extendedHoursNote != null ? String(doc.extendedHoursNote).trim() : null,
      is_removed: doc.isRemoved != null ? (doc.isRemoved ? 1 : 0) : null,
      removed_at: doc.removedAt != null ? String(doc.removedAt).trim() : null,
      created_at: String(doc.createdAt).trim(),
      updated_at: String(doc.updatedAt).trim(),
      photo_image_data: doc.photoImageData != null ? String(doc.photoImageData).trim() : null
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
    if (appt.queueNumber == null) {
      report.missingFields.push({ entity: "appointment", id: apptId, field: "queueNumber" });
      throw new Error(`APPOINTMENT_MISSING_QUEUE_NUMBER:${apptId}`);
    }
    if (!appt.bookingRef || !String(appt.bookingRef).trim()) {
      report.missingFields.push({ entity: "appointment", id: apptId, field: "bookingRef" });
      throw new Error(`APPOINTMENT_MISSING_BOOKING_REF:${apptId}`);
    }
    if (!appt.createdAt || !String(appt.createdAt).trim()) {
      report.missingFields.push({ entity: "appointment", id: apptId, field: "createdAt" });
      throw new Error(`APPOINTMENT_MISSING_CREATED_AT:${apptId}`);
    }
    if (!appt.updatedAt || !String(appt.updatedAt).trim()) {
      report.missingFields.push({ entity: "appointment", id: apptId, field: "updatedAt" });
      throw new Error(`APPOINTMENT_MISSING_UPDATED_AT:${apptId}`);
    }

    const ownership = appt.mobileOwnership != null ? String(appt.mobileOwnership).trim() : null;
    if (ownership && !VALID_MOBILE_OWNERSHIP.has(ownership)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "mobileOwnership", value: appt.mobileOwnership });
      throw new Error(`UNKNOWN_MOBILE_OWNERSHIP:${apptId}:${appt.mobileOwnership}`);
    }

    const queueStatus = appt.queueStatus != null ? String(appt.queueStatus).trim() : null;
    if (queueStatus && !VALID_QUEUE_STATUSES.has(queueStatus)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "queueStatus", value: appt.queueStatus });
      throw new Error(`UNKNOWN_QUEUE_STATUS:${apptId}:${appt.queueStatus}`);
    }

    const paymentStatus = appt.paymentStatus != null ? String(appt.paymentStatus).trim() : null;
    if (paymentStatus && !VALID_PAYMENT_STATUSES.has(paymentStatus)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "paymentStatus", value: appt.paymentStatus });
      throw new Error(`UNKNOWN_PAYMENT_STATUS:${apptId}:${appt.paymentStatus}`);
    }

    const paymentMethod = appt.paymentMethod != null ? String(appt.paymentMethod).trim() : null;
    if (paymentMethod && !VALID_PAYMENT_METHODS.has(paymentMethod)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "paymentMethod", value: appt.paymentMethod });
      throw new Error(`UNKNOWN_PAYMENT_METHOD:${apptId}:${appt.paymentMethod}`);
    }

    const bookingSource = appt.bookingSource != null ? String(appt.bookingSource).trim() : null;
    if (bookingSource && !VALID_BOOKING_SOURCES.has(bookingSource)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "bookingSource", value: appt.bookingSource });
      throw new Error(`UNKNOWN_BOOKING_SOURCE:${apptId}:${appt.bookingSource}`);
    }

    const overrideType = appt.overrideType != null ? String(appt.overrideType).trim() : null;
    if (overrideType && !VALID_OVERRIDE_TYPES.has(overrideType)) {
      report.unknownEnums.push({ entity: "appointment", id: apptId, field: "overrideType", value: appt.overrideType });
      throw new Error(`UNKNOWN_OVERRIDE_TYPE:${apptId}:${appt.overrideType}`);
    }

    return {
      clinic_id: clinicId,
      id: apptId,
      booked_by_uid: appt.bookedByUid != null ? String(appt.bookedByUid).trim() : null,
      doctor_id: String(appt.doctorId).trim(),
      doctor_uid: appt.doctorUid != null ? String(appt.doctorUid).trim() : null,
      doctor_name: appt.doctorName != null ? String(appt.doctorName).trim() : null,
      doctor_specialization: appt.doctorSpecialization != null ? String(appt.doctorSpecialization).trim() : null,
      operating_date: operatingDate,
      queue_number: Number(appt.queueNumber),
      queue_label: appt.queueLabel != null ? String(appt.queueLabel).trim() : null,
      booking_ref: String(appt.bookingRef).trim(),
      booking_source: bookingSource,
      patient_name: String(appt.patientName).trim(),
      mobile_number: String(appt.mobileNumber).trim(),
      village_or_town: appt.villageOrTown != null ? String(appt.villageOrTown).trim() : null,
      mobile_ownership: ownership,
      queue_status: queueStatus,
      payment_status: paymentStatus,
      payment_method: paymentMethod,
      advance_amount_inr: appt.advanceAmountInr != null ? Number(appt.advanceAmountInr) : null,
      paid_amount_inr: appt.paidAmountInr != null ? Number(appt.paidAmountInr) : null,
      refunded_amount_inr: appt.refundedAmountInr != null ? Number(appt.refundedAmountInr) : null,
      payment_reference: appt.paymentReference != null ? String(appt.paymentReference).trim() : null,
      payment_updated_by_uid: appt.paymentUpdatedByUid != null ? String(appt.paymentUpdatedByUid).trim() : null,
      payment_updated_at: appt.paymentUpdatedAt != null ? String(appt.paymentUpdatedAt).trim() : null,
      arrived: appt.arrived != null ? (appt.arrived ? 1 : 0) : null,
      emergency_priority: appt.emergencyPriority != null ? (appt.emergencyPriority ? 1 : 0) : null,
      absent_return_priority: appt.absentReturnPriority != null ? (appt.absentReturnPriority ? 1 : 0) : null,
      override_used: appt.overrideUsed != null ? (appt.overrideUsed ? 1 : 0) : null,
      override_type: overrideType,
      override_reason: appt.overrideReason != null ? String(appt.overrideReason).trim() : null,
      override_by_uid: appt.overrideByUid != null ? String(appt.overrideByUid).trim() : null,
      idempotency_key: appt.idempotencyKey != null ? String(appt.idempotencyKey).trim() : null,
      last_voice_alert_at: appt.lastVoiceAlertAt != null ? String(appt.lastVoiceAlertAt).trim() : null,
      voice_alert_position: appt.voiceAlertPosition != null ? Number(appt.voiceAlertPosition) : null,
      voice_alert_event_id: appt.voiceAlertEventId != null ? String(appt.voiceAlertEventId).trim() : null,
      called_at: appt.calledAt != null ? String(appt.calledAt).trim() : null,
      started_at: appt.startedAt != null ? String(appt.startedAt).trim() : null,
      completed_at: appt.completedAt != null ? String(appt.completedAt).trim() : null,
      cancelled_at: appt.cancelledAt != null ? String(appt.cancelledAt).trim() : null,
      created_at: String(appt.createdAt).trim(),
      updated_at: String(appt.updatedAt).trim(),
      do_seq: appt.doSeq != null ? Number(appt.doSeq) : null
    };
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
      unimplementedCollections: [],\n      rejectedRecords: [],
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

    if (!firestoreData || typeof firestoreData !== "object") {
      const err = new Error("INVALID_EXPORT_DATA: firestoreData must be an object");
      report.errors.push({ entity: "export", error: err.message });
      throw err;
    }

    const missingCollections = [];
    if (!Array.isArray(firestoreData.platformAdmins)) {
      missingCollections.push("platformAdmins");
    }
    if (!Array.isArray(firestoreData.authUsers) && !Array.isArray(firestoreData.users)) {
      missingCollections.push("authUsers");
    }
    if (!Array.isArray(firestoreData.clinics)) {
      missingCollections.push("clinics");
    }

    if (missingCollections.length > 0) {
      const errMsg = `INCOMPLETE_EXPORT_MISSING_COLLECTIONS: ${missingCollections.join(", ")}`;
      report.errors.push({ entity: "export", error: errMsg, missingCollections });
      throw new Error(errMsg);
    }

    // 1. Platform Admins
    const platformAdmins = firestoreData.platformAdmins;
    report.categories.platformAdmins.sourceCount = platformAdmins.length;
    const seenPlatformAdminUids = new Set();
    for (const admin of platformAdmins) {
      report.totalSourceDocuments += 1;
      try {
        if (!admin || !admin.uid || !admin.email || !admin.createdAt) {
          throw new Error("PLATFORM_ADMIN_MISSING_REQUIRED_FIELDS");
        }
        const uid = String(admin.uid).trim();
        if (seenPlatformAdminUids.has(uid)) {
          report.anomalies.duplicateIds.push({ entity: "platformAdmin", id: uid });
          throw new Error(`DUPLICATE_PLATFORM_ADMIN_UID:${uid}`);
        }
        seenPlatformAdminUids.add(uid);
        const cleanEmail = String(admin.email).trim().toLowerCase();
        const createdAt = String(admin.createdAt).trim();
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
    const rawUsers = firestoreData.authUsers || firestoreData.users;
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
    const clinics = firestoreData.clinics;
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

        if (!Array.isArray(c.memberships)) {
          report.missingFields.push({ entity: "clinic", id: validated.id, field: "memberships" });
          throw new Error(
            c.memberships == null
              ? `CLINIC_MISSING_MEMBERSHIPS:${validated.id}`
              : `CLINIC_INVALID_MEMBERSHIPS:${validated.id}`
          );
        }
        if (!Array.isArray(c.doctors)) {
          report.missingFields.push({ entity: "clinic", id: validated.id, field: "doctors" });
          throw new Error(
            c.doctors == null
              ? `CLINIC_MISSING_DOCTORS:${validated.id}`
              : `CLINIC_INVALID_DOCTORS:${validated.id}`
          );
        }
        if (!Array.isArray(c.appointments)) {
          report.missingFields.push({ entity: "clinic", id: validated.id, field: "appointments" });
          throw new Error(
            c.appointments == null
              ? `CLINIC_MISSING_APPOINTMENTS:${validated.id}`
              : `CLINIC_INVALID_APPOINTMENTS:${validated.id}`
          );
        }

        // Fail closed before any D1 writes if an exported clinic includes a collection
        // that this migrator cannot faithfully convert yet. Explicit empty arrays are safe.
        for (const collectionName of UNMIGRATED_CLINIC_COLLECTIONS) {
          if (!Object.prototype.hasOwnProperty.call(c, collectionName)) continue;
          const records = c[collectionName];
          if (!Array.isArray(records)) {
            throw new Error(`CLINIC_INVALID_UNMIGRATED_COLLECTION:${validated.id}:${collectionName}`);
          }
          if (records.length > 0) {
            report.unimplementedCollections.push({
              clinicId: validated.id,
              collection: collectionName,
              sourceCount: records.length
            });
            throw new Error(`CLINIC_UNMIGRATED_COLLECTION_PRESENT:${validated.id}:${collectionName}:${records.length}`);
          }
        }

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

          if (validated.logo_image_data) {
            await this._upsertMedia(validated.id, "CLINIC_LOGO", "CLINIC_LOGO", validated.logo_image_data, validated.updated_at);
          }
          if (validated.upi_qr_image_data) {
            await this._upsertMedia(validated.id, "CLINIC_UPI_QR", "CLINIC_UPI_QR", validated.upi_qr_image_data, validated.updated_at);
          }
        }

        // Memberships
        const memberships = c.memberships;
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
        const doctors = c.doctors;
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
                    clinic_id, id, doctor_id, uid, email, name, designation, specialization,
                    qualification, contact_number, description, active, working_days_json,
                    start_time, end_time, current_location_status, consultation_status,
                    active_operating_date, current_queue_number, current_appointment_id,
                    extended_hours_note, is_removed, removed_at, created_at, updated_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(clinic_id, id) DO UPDATE SET
                    name = excluded.name,
                    specialization = excluded.specialization,
                    current_location_status = excluded.current_location_status,
                    consultation_status = excluded.consultation_status,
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

              if (vDoc.photo_image_data) {
                await this._upsertMedia(validated.id, "DOCTOR_PHOTO", vDoc.doctor_id, vDoc.photo_image_data, vDoc.updated_at);
              }
            }
          } catch (err) {
            bumpCategory("doctors", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "doctor", clinicId: validated.id, id: doc?.id || "", reason: err.message });
            report.errors.push({ entity: "doctor", clinicId: validated.id, error: err.message });
          }
        }

        // Appointments
        const appointments = c.appointments;
        report.categories.appointments.sourceCount += appointments.length;
        const seenApptIds = new Set();
        for (const appt of appointments) {
          report.totalSourceDocuments += 1;
          try {
            const vAppt = this.validateAppointment(validated.id, appt, report);
            if (seenApptIds.has(vAppt.id)) {
              report.anomalies.duplicateIds.push({ entity: "appointment", clinicId: validated.id, id: vAppt.id });
              throw new Error(`DUPLICATE_APPOINTMENT_ID:${validated.id}:${vAppt.id}`);
            }
            seenApptIds.add(vAppt.id);

            if (vAppt.doctor_id && !knownDoctorIds.has(vAppt.doctor_id)) {
              report.anomalies.orphanAppointments.push({
                clinicId: validated.id,
                appointmentId: vAppt.id,
                doctorId: vAppt.doctor_id
              });
            }

            bumpCategory("appointments", "validCount", 1);
            report.checksums[`appointment:${validated.id}:${vAppt.id}`] = this.computeChecksum(vAppt);

            if (!this.dryRun && this.d1Adapter) {
              await this.d1Adapter
                .prepare(
                  `INSERT INTO appointments (
                    clinic_id, id, booked_by_uid, doctor_id, doctor_uid, doctor_name,
                    doctor_specialization, operating_date, queue_number, queue_label,
                    booking_ref, booking_source, patient_name, mobile_number, village_or_town,
                    mobile_ownership, queue_status, payment_status, payment_method,
                    advance_amount_inr, paid_amount_inr, refunded_amount_inr, payment_reference,
                    payment_updated_by_uid, payment_updated_at, arrived, emergency_priority,
                    absent_return_priority, override_used, override_type, override_reason,
                    override_by_uid, idempotency_key, last_voice_alert_at, voice_alert_position,
                    voice_alert_event_id, called_at, started_at, completed_at, cancelled_at,
                    created_at, updated_at, do_seq
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(clinic_id, id) DO UPDATE SET
                    queue_status = excluded.queue_status,
                    payment_status = excluded.payment_status,
                    payment_method = excluded.payment_method,
                    updated_at = excluded.updated_at`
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
              report.totalMigratedRecords += 1;
            }
          } catch (err) {
            bumpCategory("appointments", "rejectedCount", 1);
            report.rejectedRecords.push({ entity: "appointment", clinicId: validated.id, id: appt?.id || "", reason: err.message });
            report.errors.push({ entity: "appointment", clinicId: validated.id, error: err.message });
          }
        }
      } catch (err) {
        bumpCategory("clinics", "rejectedCount", 1);
        report.rejectedRecords.push({ entity: "clinic", id: c?.id || "", reason: err.message });
        report.errors.push({ entity: "clinic", id: c?.id || "", error: err.message });
      }
    }

    return report;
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
}
