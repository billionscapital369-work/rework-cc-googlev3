import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateOnlineBooking, validateWalkInBooking, walkInIdempotencyKey, legacyWalkInIdempotencyKey, onlineIdempotencyKey, firestoreFields, doctorQueueCounterDocumentId, formatDoctorQueueLabel, clinicIssuedCount, isDoctorScheduledOnDate, validateAppointmentReassignment, reassignmentIdempotencyKey, doctorAvailabilityDocumentId, resolveDoctorDateAvailability, isBookableAvailabilityStatus } from "../src/booking-core.js";

const createHashForTest = value => createHash("sha256").update(value).digest("hex");

const valid = { clinicId:"clinic_1", patientName:"Anita Rao", mobileNumber:"9876543210",
  villageOrTown:"Vijayapura", operatingDate:"2026-12-14", requestId:"request_1234567890" };

test("validates and normalizes patient booking input", () => {
  assert.deepEqual(validateOnlineBooking(valid), { ...valid, doctorId:"legacy-primary", mobileOwnership:"PATIENT_OWN" });
  assert.equal(validateOnlineBooking({ ...valid, patientName:"  Anita   Rao  " }).patientName, "Anita Rao");
});
test("rejects invalid Indian mobile numbers, dates, identities and request IDs", () => {
  for (const input of [
    { ...valid, mobileNumber:"5123456789" }, { ...valid, mobileNumber:"987654321" },
    { ...valid, operatingDate:"2026-02-30" }, { ...valid, patientName:"A" },
    { ...valid, villageOrTown:"x" }, { ...valid, requestId:"short" }
  ]) assert.throws(() => validateOnlineBooking(input));
});
test("online idempotency key is stable for normalized name and mobile on the same date", () => {
  const a = validateOnlineBooking(valid);
  const b = validateOnlineBooking({ ...valid, patientName:" Anita   Rao " });
  assert.equal(onlineIdempotencyKey(a.clinicId,a), onlineIdempotencyKey(b.clinicId,b));
  assert.notEqual(onlineIdempotencyKey(a.clinicId,a), onlineIdempotencyKey(a.clinicId,{ ...a, operatingDate:"2026-12-15" }));
});
test("encodes Firestore strings, booleans, numbers, arrays and nulls", () => {
  assert.deepEqual(firestoreFields({ name:"A", active:true, count:2, tags:["x"], missing:null }), {
    name:{stringValue:"A"}, active:{booleanValue:true}, count:{integerValue:"2"},
    tags:{arrayValue:{values:[{stringValue:"x"}]}}, missing:{nullValue:"NULL_VALUE"}
  });
});

test("validates doctor identifiers and preserves legacy booking compatibility", () => {
  assert.equal(validateOnlineBooking(valid).doctorId, "legacy-primary");
  assert.equal(validateOnlineBooking({ ...valid, doctorId:"doctor_1" }).doctorId, "doctor_1");
  assert.throws(() => validateOnlineBooking({ ...valid, doctorId:"bad doctor id" }), /INVALID_DOCTOR/);
});

test("idempotency keys are doctor-specific while remaining stable for the same doctor", () => {
  const first = validateOnlineBooking({ ...valid, doctorId:"doctor_a" });
  const same = validateOnlineBooking({ ...valid, doctorId:"doctor_a", requestId:"request_1234567891" });
  const other = validateOnlineBooking({ ...valid, doctorId:"doctor_b" });
  assert.equal(onlineIdempotencyKey(first.clinicId, first), onlineIdempotencyKey(same.clinicId, same));
  assert.notEqual(onlineIdempotencyKey(first.clinicId, first), onlineIdempotencyKey(other.clinicId, other));
});

test("legacy-primary idempotency retains the original persisted key format", () => {
  const legacy = validateOnlineBooking(valid);
  const original = createHashForTest([legacy.clinicId, legacy.operatingDate, legacy.mobileNumber, legacy.patientName.toLocaleLowerCase("en-IN")].join("|"));
  assert.equal(onlineIdempotencyKey(legacy.clinicId, legacy), original);
});


test("clinic capacity counts all issued appointments across doctor queues", () => {
  assert.equal(clinicIssuedCount({ lastQueueNumber: 8 }, 0), 8);
  assert.equal(clinicIssuedCount({ totalIssuedCount: 11, lastQueueNumber: 8 }, 0), 11);
  assert.equal(clinicIssuedCount({ totalIssuedCount: 4 }, 9), 9);
  assert.equal(clinicIssuedCount(null, 0), 0);
});

test("doctor queues use independent counter document IDs by operating date", () => {
  assert.equal(doctorQueueCounterDocumentId("2026-12-14", "doctor_a"), "2026-12-14__doctor_a");
  assert.equal(doctorQueueCounterDocumentId("2026-12-14", "doctor_b"), "2026-12-14__doctor_b");
  assert.equal(doctorQueueCounterDocumentId("2026-12-15", "doctor_a"), "2026-12-15__doctor_a");
  assert.equal(doctorQueueCounterDocumentId("2026-12-14", "legacy-primary"), "2026-12-14__legacy-primary");
});

test("doctor queue labels are stable by doctor identity and legacy labels remain compatible", () => {
  assert.equal(formatDoctorQueueLabel(1, "doctor_a"), "D-doctor_a-001");
  assert.equal(formatDoctorQueueLabel(12, "doctor_b"), "D-doctor_b-012");
  assert.equal(formatDoctorQueueLabel(1, "legacy-primary"), "D-legacy-primary-001");
});

test("doctor weekday schedule is independent of the server process timezone", () => {
  const originalTimezone = process.env.TZ;
  try {
    const expected = isDoctorScheduledOnDate({ workingDays:[1] }, "2026-12-14");
    process.env.TZ = "Pacific/Honolulu";
    assert.equal(isDoctorScheduledOnDate({ workingDays:[1] }, "2026-12-14"), expected);
    assert.equal(expected, true);
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});

test("doctor schedule treats configured empty days as unavailable and preserves legacy unspecified schedules", () => {
  assert.equal(isDoctorScheduledOnDate({ workingDays:[1,2,3,4,5] }, "2026-12-14"), true);
  assert.equal(isDoctorScheduledOnDate({ workingDays:[1,2,3,4,5] }, "2026-12-13"), false);
  assert.equal(isDoctorScheduledOnDate({ workingDays:[] }, "2026-12-14"), false);
  assert.equal(isDoctorScheduledOnDate({}, "2026-12-14"), true);
  assert.equal(isDoctorScheduledOnDate({ workingDays:[1] }, "2026-02-30"), false);
});

const validWalkIn = { clinicId:"clinic_1", doctorId:"doctor_a", patientName:"Anita Rao",
  mobileNumber:"9876543210", villageOrTown:"Vijayapura", operatingDate:"2026-12-14",
  mobileOwnership:"PATIENT_OWN", paymentVerifiedNow:true, paymentMethod:"CASH", paidAmountInr:250,
  overrideType:"NONE", overrideReason:"" };

test("validates staff walk-in booking and verified payment details", () => {
  assert.deepEqual(validateWalkInBooking(validWalkIn), validWalkIn);
  assert.equal(validateWalkInBooking({ ...validWalkIn, paymentVerifiedNow:false, paymentMethod:"NONE", paidAmountInr:0 }).paymentMethod, "NONE");
});

test("rejects invalid walk-in doctor, patient, date, payment and override data", () => {
  for (const input of [
    { ...validWalkIn, doctorId:"bad id" },
    { ...validWalkIn, mobileNumber:"1234567890" },
    { ...validWalkIn, operatingDate:"2026-02-30" },
    { ...validWalkIn, paymentMethod:"NONE" },
    { ...validWalkIn, paidAmountInr:0 },
    { ...validWalkIn, overrideType:"UNKNOWN" },
    { ...validWalkIn, overrideType:"SUNDAY_HOLIDAY", overrideReason:"x" }
  ]) assert.throws(() => validateWalkInBooking(input));
});

test("walk-in idempotency is scoped to clinic, doctor, date and patient", () => {
  const first = validateWalkInBooking(validWalkIn);
  assert.equal(walkInIdempotencyKey(first), walkInIdempotencyKey({ ...first, overrideReason:"updated" }));
  assert.notEqual(walkInIdempotencyKey(first), walkInIdempotencyKey({ ...first, doctorId:"doctor_b" }));
  assert.notEqual(walkInIdempotencyKey(first), walkInIdempotencyKey({ ...first, operatingDate:"2026-12-15" }));
});

test("legacy walk-in retries resolve the original Android idempotency document key", () => {
  const booking = validateWalkInBooking(validWalkIn);
  const legacyKey = legacyWalkInIdempotencyKey(booking);
  assert.match(legacyKey, /^walkin_20261214_9876543210_[a-f0-9]{12}$/);
  assert.equal(legacyWalkInIdempotencyKey(booking), legacyKey);
});


test("validates controlled appointment reassignment details", () => {
  const request = { appointmentId:"appointment_1", doctorId:"doctor_b", operatingDate:"2026-12-15",
    reason:"Patient requested another date", requestId:"reassign_request_12345" };
  assert.deepEqual(validateAppointmentReassignment(request), request);
  for (const input of [
    { ...request, appointmentId:"bad id" },
    { ...request, doctorId:"bad id" },
    { ...request, operatingDate:"2026-02-30" },
    { ...request, reason:"no" },
    { ...request, requestId:"short" }
  ]) assert.throws(() => validateAppointmentReassignment(input));
});

test("appointment reassignment idempotency is scoped to clinic and request ID", () => {
  const key = reassignmentIdempotencyKey("clinic_1", "reassign_request_12345");
  assert.equal(key, reassignmentIdempotencyKey("clinic_1", "reassign_request_12345"));
  assert.notEqual(key, reassignmentIdempotencyKey("clinic_2", "reassign_request_12345"));
  assert.notEqual(key, reassignmentIdempotencyKey("clinic_1", "reassign_request_12346"));
});

test("per-doctor availability isolates future dates from today's status and checks bookable states", () => {
  assert.equal(doctorAvailabilityDocumentId("DR001", "2026-12-20"), "DR001__2026-12-20");
  assert.equal(isBookableAvailabilityStatus("IN_CLINIC"), true);
  assert.equal(isBookableAvailabilityStatus("AVAILABLE_FOR_BOOKINGS"), true);
  assert.equal(isBookableAvailabilityStatus("IN_TOWN"), true);
  assert.equal(isBookableAvailabilityStatus("OUT_OF_TOWN"), false);
  assert.equal(isBookableAvailabilityStatus("TEMPORARILY_UNAVAILABLE"), false);

  const clinic = { sundayClosed: true };
  const doctor = { id: "DR001", workingDays: [0, 1, 2, 3, 4, 5, 6], currentLocationStatus: "OUT_OF_TOWN" };

  // Today reflects doctor's currentLocationStatus
  const todayResult = resolveDoctorDateAvailability({
    clinic,
    doctor,
    doctorAvailability: null,
    clinicAvailability: null,
    operatingDate: "2026-12-14",
    todayKey: "2026-12-14"
  });
  assert.equal(todayResult.bookable, false);
  assert.equal(todayResult.status, "OUT_OF_TOWN");

  // Future date does NOT inherit today's OUT_OF_TOWN status
  const futureResult = resolveDoctorDateAvailability({
    clinic,
    doctor,
    doctorAvailability: null,
    clinicAvailability: null,
    operatingDate: "2026-12-21",
    todayKey: "2026-12-14"
  });
  assert.equal(futureResult.bookable, true);
  assert.equal(futureResult.status, "IN_CLINIC");

  // Doctor-specific future plan blocks Dec 20 but leaves Dec 21 open
  const blockedFuture = resolveDoctorDateAvailability({
    clinic,
    doctor,
    doctorAvailability: { status: "OUT_OF_TOWN", returnDate: "2026-12-21" },
    clinicAvailability: null,
    operatingDate: "2026-12-20",
    todayKey: "2026-12-14"
  });
  assert.equal(blockedFuture.bookable, false);
  assert.equal(blockedFuture.status, "OUT_OF_TOWN");
  assert.equal(blockedFuture.returnDate, "2026-12-21");
});

