import { createHash } from "node:crypto";

export function validateOnlineBooking(input) {
  const patientName = String(input?.patientName || "").trim().replace(/\s+/g, " ");
  const mobileNumber = String(input?.mobileNumber || "").replace(/\D/g, "");
  const villageOrTown = String(input?.villageOrTown || "").trim();
  const operatingDate = String(input?.operatingDate || "");
  const clinicId = String(input?.clinicId || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(clinicId)) throw new Error("INVALID_CLINIC");
  if (patientName.length < 2 || patientName.length > 80 || /[0-9]/.test(patientName)) throw new Error("INVALID_PATIENT_NAME");
  if (!/^[6-9]\d{9}$/.test(mobileNumber)) throw new Error("INVALID_MOBILE");
  if (villageOrTown.length < 2 || villageOrTown.length > 80) throw new Error("INVALID_VILLAGE");
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(operatingDate);
  if (!match) throw new Error("INVALID_DATE");
  const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
  if (date.getUTCFullYear() !== +match[1] || date.getUTCMonth() + 1 !== +match[2] || date.getUTCDate() !== +match[3]) throw new Error("INVALID_DATE");
  const requestId = String(input?.requestId || "");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) throw new Error("INVALID_REQUEST_ID");
  const doctorId = String(input?.doctorId || "legacy-primary");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(doctorId)) throw new Error("INVALID_DOCTOR");
  return { clinicId, doctorId, patientName, mobileNumber, villageOrTown, operatingDate, requestId,
    mobileOwnership: input?.mobileOwnership === "FAMILY_MEMBER" ? "FAMILY_MEMBER" : "PATIENT_OWN" };
}

export function onlineIdempotencyKey(clinicId, booking) {
  const doctorScope = booking.doctorId && booking.doctorId !== "legacy-primary" ? booking.doctorId : null;
  const parts = doctorScope ? [clinicId, doctorScope, booking.operatingDate, booking.mobileNumber, booking.patientName.toLocaleLowerCase("en-IN")] : [clinicId, booking.operatingDate, booking.mobileNumber, booking.patientName.toLocaleLowerCase("en-IN")];
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

export function firestoreFields(value) {
  const encode = item => {
    if (item === null) return { nullValue: "NULL_VALUE" };
    if (item instanceof Date) return { timestampValue: item.toISOString() };
    if (typeof item === "string") return { stringValue: item };
    if (typeof item === "boolean") return { booleanValue: item };
    if (typeof item === "number") return Number.isInteger(item) ? { integerValue: String(item) } : { doubleValue: item };
    if (Array.isArray(item)) return { arrayValue: { values: item.map(encode) } };
    if (typeof item === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(item).map(([k,v]) => [k,encode(v)])) } };
    throw new Error("UNSUPPORTED_FIRESTORE_VALUE");
  };
  return Object.fromEntries(Object.entries(value).map(([key,item]) => [key,encode(item)]));
}


export function validateWalkInBooking(input) {
  const clinicId = String(input?.clinicId || "");
  const doctorId = String(input?.doctorId || "");
  const patientName = String(input?.patientName || "").trim().replace(/\s+/g, " ");
  const mobileNumber = String(input?.mobileNumber || "").replace(/\D/g, "");
  const villageOrTown = String(input?.villageOrTown || "").trim();
  const operatingDate = String(input?.operatingDate || "");
  const mobileOwnership = input?.mobileOwnership === "FAMILY_MEMBER" ? "FAMILY_MEMBER" : "PATIENT_OWN";
  const paymentVerifiedNow = input?.paymentVerifiedNow === true;
  const paymentMethod = String(input?.paymentMethod || "NONE");
  const paidAmountInr = Number(input?.paidAmountInr || 0);
  const overrideType = String(input?.overrideType || "NONE");
  const overrideReason = String(input?.overrideReason || "").trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(clinicId)) throw new Error("INVALID_CLINIC");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(doctorId)) throw new Error("INVALID_DOCTOR");
  if (patientName.length < 2 || patientName.length > 80 || /[0-9]/.test(patientName)) throw new Error("INVALID_PATIENT_NAME");
  if (!/^[6-9]\d{9}$/.test(mobileNumber)) throw new Error("INVALID_MOBILE");
  if (villageOrTown.length < 2 || villageOrTown.length > 80) throw new Error("INVALID_VILLAGE");
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(operatingDate);
  if (!match) throw new Error("INVALID_DATE");
  const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
  if (date.getUTCFullYear() !== +match[1] || date.getUTCMonth() + 1 !== +match[2] || date.getUTCDate() !== +match[3]) throw new Error("INVALID_DATE");
  if (!["NONE","WEEKDAY_CAPACITY","SUNDAY_HOLIDAY","OUT_OF_TOWN_EXCEPTION"].includes(overrideType)) throw new Error("INVALID_OVERRIDE");
  if (overrideType !== "NONE" && (overrideReason.length < 3 || overrideReason.length > 200)) throw new Error("INVALID_OVERRIDE_REASON");
  if (paymentVerifiedNow && (!["CASH","UPI"].includes(paymentMethod) || !Number.isInteger(paidAmountInr) || paidAmountInr < 1 || paidAmountInr > 50000)) throw new Error("INVALID_PAYMENT");
  return { clinicId, doctorId, patientName, mobileNumber, villageOrTown, operatingDate, mobileOwnership,
    paymentVerifiedNow, paymentMethod: paymentVerifiedNow ? paymentMethod : "NONE",
    paidAmountInr: paymentVerifiedNow ? paidAmountInr : 0, overrideType, overrideReason };
}

export function legacyWalkInIdempotencyKey(booking) {
  const normalizedName = booking.patientName.trim().toLowerCase().replace(/\s+/g, " ");
  const digest = createHash("sha256")
    .update(["walkin", booking.clinicId, booking.operatingDate, booking.mobileNumber, normalizedName].join("|"))
    .digest("hex").slice(0, 12);
  return "walkin_" + booking.operatingDate.replace(/-/g, "") + "_" + booking.mobileNumber + "_" + digest;
}

export function walkInIdempotencyKey(booking) {
  const parts = [booking.clinicId, booking.doctorId, booking.operatingDate, booking.mobileNumber,
    booking.patientName.toLocaleLowerCase("en-IN")];
  return "walkin_" + createHash("sha256").update(parts.join("|")).digest("hex");
}

// Preserve the clinic-wide issued-booking limit independently of each doctor's queue sequence.
// Existing counters seed the value during the backward-compatible transition.
export function clinicIssuedCount(counter, clinicCurrentQueueNumber = 0) {
  return Math.max(Number(counter?.totalIssuedCount || 0), Number(counter?.lastQueueNumber || 0), Number(clinicCurrentQueueNumber || 0));
}

// A separate Firestore counter document is maintained for each doctor and operating date.
// Every doctor, including legacy-primary, gets a namespaced counter. The old date-only document remains the clinic-capacity/history counter.
export function doctorQueueCounterDocumentId(operatingDate, doctorId) {
  return operatingDate + "__" + doctorId;
}

export function formatDoctorQueueLabel(queueNumber, doctorId) {
  const sequence = String(queueNumber).padStart(3, "0");
  return "D-" + doctorId + "-" + sequence;
}


// An explicitly configured empty working-day list means the doctor is not scheduled.
// Missing workingDays remains backward-compatible for the legacy-primary doctor profile.
export function isDoctorScheduledOnDate(doctor, dateKey) {
  if (!Array.isArray(doctor?.workingDays)) return true;
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return false;
  return doctor.workingDays.map(Number).includes(date.getUTCDay());
}


export function validateAppointmentReassignment(input) {
  const appointmentId = String(input?.appointmentId || "");
  const doctorId = String(input?.doctorId || "");
  const operatingDate = String(input?.operatingDate || "");
  const reason = String(input?.reason || "").trim();
  const requestId = String(input?.requestId || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(appointmentId)) throw new Error("INVALID_APPOINTMENT");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(doctorId)) throw new Error("INVALID_DOCTOR");
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(operatingDate);
  if (!match) throw new Error("INVALID_DATE");
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) throw new Error("INVALID_DATE");
  if (reason.length < 3 || reason.length > 200) throw new Error("INVALID_REASSIGNMENT_REASON");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) throw new Error("INVALID_REQUEST_ID");
  return { appointmentId, doctorId, operatingDate, reason, requestId };
}

export function reassignmentIdempotencyKey(clinicId, requestId) {
  return createHash("sha256").update(["reassign", clinicId, requestId].join("|")).digest("hex");
}

export const BOOKABLE_AVAILABILITY_STATUSES = new Set(["IN_CLINIC", "IN_TOWN", "AVAILABLE_FOR_BOOKINGS"]);

export function isBookableAvailabilityStatus(status) {
  return BOOKABLE_AVAILABILITY_STATUSES.has(String(status || ""));
}

export function doctorAvailabilityDocumentId(doctorId, operatingDate) {
  return doctorId + "__" + operatingDate;
}

export function currentIstDateKey(nowMillis = Date.now()) {
  const istMillis = nowMillis + 330 * 60 * 1000;
  return new Date(istMillis).toISOString().slice(0, 10);
}

export function resolveDoctorDateAvailability({ clinic, doctor, doctorAvailability, clinicAvailability, operatingDate, todayKey = currentIstDateKey() }) {
  const [y, m, d] = operatingDate.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const isSunday = weekday === 0;
  if (doctorAvailability?.status) {
    return {
      status: doctorAvailability.status,
      returnDate: doctorAvailability.returnDate || "",
      note: doctorAvailability.note || "",
      bookable: isBookableAvailabilityStatus(doctorAvailability.status) && isDoctorScheduledOnDate(doctor, operatingDate),
    };
  }
  if (clinicAvailability?.status && !isBookableAvailabilityStatus(clinicAvailability.status)) {
    return {
      status: clinicAvailability.status,
      returnDate: clinicAvailability.returnDate || "",
      note: clinicAvailability.note || "",
      bookable: false,
    };
  }
  if (clinic?.sundayClosed === true && isSunday && clinicAvailability?.status !== "IN_TOWN" && clinicAvailability?.status !== "IN_CLINIC") {
    return { status: "HOSPITAL_CLOSED", returnDate: "", note: "Closed on Sunday", bookable: false };
  }
  if (!isDoctorScheduledOnDate(doctor, operatingDate)) {
    return { status: "UNAVAILABLE", returnDate: "", note: "Doctor is not scheduled on this day", bookable: false };
  }
  if (operatingDate === todayKey && doctor?.currentLocationStatus && doctor.currentLocationStatus !== "NOT_UPDATED" && !isBookableAvailabilityStatus(doctor.currentLocationStatus)) {
    return { status: doctor.currentLocationStatus, returnDate: "", note: "", bookable: false };
  }
  if (clinicAvailability?.status) {
    return {
      status: clinicAvailability.status,
      returnDate: clinicAvailability.returnDate || "",
      note: clinicAvailability.note || "",
      bookable: isBookableAvailabilityStatus(clinicAvailability.status),
    };
  }
  return { status: "IN_CLINIC", returnDate: "", note: "", bookable: true };
}

