import { createHash } from "node:crypto";

export const BOOKABLE_AVAILABILITY_STATUSES = new Set([
  "IN_CLINIC",
  "IN_TOWN",
  "AVAILABLE_FOR_BOOKINGS"
]);

export const OVERRIDE_TYPES = new Set([
  "NONE",
  "WEEKDAY_CAPACITY",
  "SUNDAY_HOLIDAY",
  "OUT_OF_TOWN_EXCEPTION"
]);

export const NON_RESCHEDULABLE_STATUSES = new Set([
  "CANCELLED",
  "COMPLETED",
  "IN_CONSULTATION"
]);

export function isValidId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function isValidDateKey(dateKey) {
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) return false;
  const year = +match[1];
  const month = +match[2];
  const day = +match[3];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() + 1 === month &&
    date.getUTCDate() === day
  );
}

export function isSundayDateKey(dateKey) {
  if (!isValidDateKey(dateKey)) return false;
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
}

export function currentIstDateKey(nowMillis = Date.now()) {
  const istMillis = nowMillis + 330 * 60 * 1000;
  return new Date(istMillis).toISOString().slice(0, 10);
}

export function isBookableAvailabilityStatus(status) {
  return BOOKABLE_AVAILABILITY_STATUSES.has(String(status || ""));
}

export function doctorQueueCounterDocumentId(operatingDate, doctorId) {
  return `${operatingDate}__${doctorId}`;
}

export function formatDoctorQueueLabel(queueNumber, doctorId) {
  const sequence = String(queueNumber).padStart(3, "0");
  if (!doctorId) return `Q-${sequence}`;
  return `D-${doctorId}-${sequence}`;
}

export function clinicIssuedCount(counter, clinicCurrentQueueNumber = 0) {
  return Math.max(
    Number(counter?.totalIssuedCount ?? counter?.total_issued_count ?? 0),
    Number(counter?.lastQueueNumber ?? counter?.last_queue_number ?? 0),
    Number(clinicCurrentQueueNumber || 0)
  );
}

export function isDoctorScheduledOnDate(doctor, dateKey) {
  const workingDays = Array.isArray(doctor?.workingDays)
    ? doctor.workingDays
    : typeof doctor?.working_days_json === "string"
      ? JSON.parse(doctor.working_days_json)
      : null;

  if (!Array.isArray(workingDays)) return true;
  if (!isValidDateKey(dateKey)) return false;
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return workingDays.map(Number).includes(date.getUTCDay());
}

export function resolveDoctorDateAvailability({
  clinic,
  doctor,
  doctorAvailability,
  clinicAvailability,
  operatingDate,
  todayKey = currentIstDateKey()
}) {
  const isSunday = isSundayDateKey(operatingDate);
  if (doctorAvailability?.status) {
    return {
      status: doctorAvailability.status,
      returnDate: doctorAvailability.returnDate || doctorAvailability.return_date || "",
      note: doctorAvailability.note || "",
      bookable:
        isBookableAvailabilityStatus(doctorAvailability.status) &&
        isDoctorScheduledOnDate(doctor, operatingDate)
    };
  }
  if (clinicAvailability?.status && !isBookableAvailabilityStatus(clinicAvailability.status)) {
    return {
      status: clinicAvailability.status,
      returnDate: clinicAvailability.returnDate || clinicAvailability.return_date || "",
      note: clinicAvailability.note || "",
      bookable: false
    };
  }
  const sundayClosed = clinic?.sundayClosed === true || clinic?.sunday_closed === 1;
  if (
    sundayClosed &&
    isSunday &&
    clinicAvailability?.status !== "IN_TOWN" &&
    clinicAvailability?.status !== "IN_CLINIC"
  ) {
    return { status: "HOSPITAL_CLOSED", returnDate: "", note: "Closed on Sunday", bookable: false };
  }
  if (!isDoctorScheduledOnDate(doctor, operatingDate)) {
    return { status: "UNAVAILABLE", returnDate: "", note: "Doctor is not scheduled on this day", bookable: false };
  }
  const currentLocationStatus = doctor?.currentLocationStatus || doctor?.current_location_status;
  if (
    operatingDate === todayKey &&
    currentLocationStatus &&
    currentLocationStatus !== "NOT_UPDATED" &&
    !isBookableAvailabilityStatus(currentLocationStatus)
  ) {
    return { status: currentLocationStatus, returnDate: "", note: "", bookable: false };
  }
  if (clinicAvailability?.status) {
    return {
      status: clinicAvailability.status,
      returnDate: clinicAvailability.returnDate || clinicAvailability.return_date || "",
      note: clinicAvailability.note || "",
      bookable: isBookableAvailabilityStatus(clinicAvailability.status)
    };
  }
  return { status: "IN_CLINIC", returnDate: "", note: "", bookable: true };
}

export function validateOnlineBooking(input) {
  const clinicId = String(input?.clinicId || "");
  const doctorId = String(input?.doctorId || "legacy-primary");
  const patientName = String(input?.patientName || "").trim().replace(/\s+/g, " ");
  const mobileNumber = String(input?.mobileNumber || "").replace(/\D/g, "");
  const villageOrTown = String(input?.villageOrTown || "").trim();
  const operatingDate = String(input?.operatingDate || "");
  const requestId = String(input?.requestId || "");

  if (!isValidId(clinicId)) throw new Error("INVALID_CLINIC");
  if (!isValidId(doctorId)) throw new Error("INVALID_DOCTOR");
  if (patientName.length < 2 || patientName.length > 80 || /[0-9]/.test(patientName)) {
    throw new Error("INVALID_PATIENT_NAME");
  }
  if (!/^[6-9]\d{9}$/.test(mobileNumber)) throw new Error("INVALID_MOBILE");
  if (villageOrTown.length < 2 || villageOrTown.length > 80) throw new Error("INVALID_VILLAGE");
  if (!isValidDateKey(operatingDate)) throw new Error("INVALID_DATE");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) throw new Error("INVALID_REQUEST_ID");

  return {
    clinicId,
    doctorId,
    patientName,
    mobileNumber,
    villageOrTown,
    operatingDate,
    requestId,
    mobileOwnership: input?.mobileOwnership === "FAMILY_MEMBER" ? "FAMILY_MEMBER" : "PATIENT_OWN"
  };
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

  if (!isValidId(clinicId)) throw new Error("INVALID_CLINIC");
  if (!isValidId(doctorId)) throw new Error("INVALID_DOCTOR");
  if (patientName.length < 2 || patientName.length > 80 || /[0-9]/.test(patientName)) {
    throw new Error("INVALID_PATIENT_NAME");
  }
  if (!/^[6-9]\d{9}$/.test(mobileNumber)) throw new Error("INVALID_MOBILE");
  if (villageOrTown.length < 2 || villageOrTown.length > 80) throw new Error("INVALID_VILLAGE");
  if (!isValidDateKey(operatingDate)) throw new Error("INVALID_DATE");
  if (!OVERRIDE_TYPES.has(overrideType)) throw new Error("INVALID_OVERRIDE");
  if (overrideType !== "NONE" && (overrideReason.length < 3 || overrideReason.length > 200)) {
    throw new Error("INVALID_OVERRIDE_REASON");
  }
  if (
    paymentVerifiedNow &&
    (!["CASH", "UPI"].includes(paymentMethod) ||
      !Number.isInteger(paidAmountInr) ||
      paidAmountInr < 1 ||
      paidAmountInr > 50000)
  ) {
    throw new Error("INVALID_PAYMENT");
  }

  return {
    clinicId,
    doctorId,
    patientName,
    mobileNumber,
    villageOrTown,
    operatingDate,
    mobileOwnership,
    paymentVerifiedNow,
    paymentMethod: paymentVerifiedNow ? paymentMethod : "NONE",
    paidAmountInr: paymentVerifiedNow ? paidAmountInr : 0,
    overrideType,
    overrideReason
  };
}

export function validateAppointmentReassignment(input) {
  const appointmentId = String(input?.appointmentId || "");
  const doctorId = String(input?.doctorId || "");
  const operatingDate = String(input?.operatingDate || "");
  const reason = String(input?.reason || "").trim();
  const requestId = String(input?.requestId || "");

  if (!isValidId(appointmentId)) throw new Error("INVALID_APPOINTMENT");
  if (!isValidId(doctorId)) throw new Error("INVALID_DOCTOR");
  if (!isValidDateKey(operatingDate)) throw new Error("INVALID_DATE");
  if (reason.length < 3 || reason.length > 200) throw new Error("INVALID_REASSIGNMENT_REASON");
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) throw new Error("INVALID_REQUEST_ID");

  return { appointmentId, doctorId, operatingDate, reason, requestId };
}

export function onlineIdempotencyKey(clinicId, booking) {
  const doctorScope = booking.doctorId && booking.doctorId !== "legacy-primary" ? booking.doctorId : null;
  const parts = doctorScope
    ? [
        clinicId,
        doctorScope,
        booking.operatingDate,
        booking.mobileNumber,
        booking.patientName.toLocaleLowerCase("en-IN")
      ]
    : [
        clinicId,
        booking.operatingDate,
        booking.mobileNumber,
        booking.patientName.toLocaleLowerCase("en-IN")
      ];
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

export function walkInIdempotencyKey(booking) {
  const parts = [
    booking.clinicId,
    booking.doctorId,
    booking.operatingDate,
    booking.mobileNumber,
    booking.patientName.toLocaleLowerCase("en-IN")
  ];
  return "walkin_" + createHash("sha256").update(parts.join("|")).digest("hex");
}

export function legacyWalkInIdempotencyKey(booking) {
  const normalizedName = booking.patientName.trim().toLowerCase().replace(/\s+/g, " ");
  const digest = createHash("sha256")
    .update(["walkin", booking.clinicId, booking.operatingDate, booking.mobileNumber, normalizedName].join("|"))
    .digest("hex")
    .slice(0, 12);
  return `walkin_${booking.operatingDate.replace(/-/g, "")}_${booking.mobileNumber}_${digest}`;
}

export function reassignmentIdempotencyKey(clinicId, requestId) {
  return createHash("sha256").update(["reassign", clinicId, requestId].join("|")).digest("hex");
}

export function sortActiveQueue(appointments) {
  const rank = (a) => {
    const status = a.queue_status || a.queueStatus;
    if (status === "IN_CONSULTATION") return 0;
    if (status === "WAITING") {
      if (a.emergency_priority || a.emergencyPriority) return 1;
      if (a.absent_return_priority || a.absentReturnPriority) return 2;
      if (a.arrived) return 3;
      return 4;
    }
    if (status === "ABSENT") return 5;
    if (status === "COMPLETED") return 6;
    return 7;
  };
  return [...appointments].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return Number(a.queue_number ?? a.queueNumber ?? 0) - Number(b.queue_number ?? b.queueNumber ?? 0);
  });
}
