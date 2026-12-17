import { createRemoteJWKSet, jwtVerify } from "jose";
import { PROJECT_ID, validateFirebaseClaims, corsHeaders, createLicensedCustomToken, isLicenseClaimsCurrent } from "./auth-core.js";
import { fetchAndVerifyMasterLicense, LicenseRejectionError } from "./license-core.js";
import {
  getClinic, listActiveClinics, getClinicSubdocument, listClinicDoctors, listClinicDoctorDirectory, getClinicDoctor,
  listAllClinicDoctorsRaw, listAllClinicReceptionistsRaw, patchFirestoreDocument,
  firestoreRequest, decodeFirestoreFields
} from "./firestore-rest.js";
import {
  validateOnlineBooking, validateWalkInBooking, validateAppointmentReassignment,
  reassignmentIdempotencyKey, walkInIdempotencyKey, legacyWalkInIdempotencyKey,
  onlineIdempotencyKey, firestoreFields, doctorQueueCounterDocumentId,
  formatDoctorQueueLabel, clinicIssuedCount, isDoctorScheduledOnDate,
  doctorAvailabilityDocumentId, resolveDoctorDateAvailability, isBookableAvailabilityStatus
} from "./booking-core.js";

let cachedMasterLicense = null;
let cachedMasterLicenseUntil = 0;

const firebaseKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const json = (body, status, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", ...headers }
});

async function authenticate(request, expectedProjectId = PROJECT_ID) {
  const authorization = request.headers.get("Authorization") || "";
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(authorization);
  if (!match) throw new Error("UNAUTHENTICATED");
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;
  const { payload } = await jwtVerify(match[1], firebaseKeys, {
    issuer: expectedIssuer, audience: expectedProjectId, algorithms: ["RS256"], clockTolerance: 5
  });
  return validateFirebaseClaims(payload, Math.floor(Date.now() / 1000), expectedProjectId);
}

async function verifyMasterLicense(env, { bypassCache = false, requestedProjectId = null } = {}) {
  const now = Date.now();
  if (!bypassCache && !requestedProjectId && cachedMasterLicense && cachedMasterLicenseUntil > now) {
    return cachedMasterLicense;
  }
  try {
    const resolved = await fetchAndVerifyMasterLicense(env, { now, requestedProjectId });
    cachedMasterLicense = {
      status: resolved.status,
      licenseType: resolved.licenseType,
      expiresAt: resolved.expiresAt
    };
    cachedMasterLicenseUntil = now + 5_000;
    return cachedMasterLicense;
  } catch (err) {
    cachedMasterLicense = null;
    cachedMasterLicenseUntil = 0;
    throw err;
  }
}

const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined).map(key => [key, value[key]]));

const clinicPublicFields = [
  "clinicName", "townOrCity", "logoImageData", "address", "contactNumber", "whatsappNumber",
  "email", "workingDays", "workingHours", "clinicInfo", "setupCompleted",
  "doctorName", "doctorSpecialization", "upiId", "upiPayeeName", "upiQrImageData",
  "minAdvanceInr", "active", "themeId", "consultationStatus", "currentQueueNumber", "currentAppointmentId",
  "dailyCapacity", "sundayClosed"
];

const doctorPublicFields = [
  "id", "doctorId", "name", "designation", "specialization", "qualification",
  "contactNumber", "photoImageData", "description", "active", "legacy",
  "workingDays", "startTime", "endTime",
  "currentLocationStatus", "consultationStatus", "activeOperatingDate",
  "currentQueueNumber", "currentAppointmentId", "extendedHoursNote"
];

const fsDoc = (env, path, transaction) => firestoreRequest(env,
  path + (transaction ? "?transaction=" + encodeURIComponent(transaction) : ""));
const fsName = (env, path) => `projects/${env.CLINIC_PROJECT_ID}/databases/${env.FIRESTORE_DATABASE_ID}/documents/${path}`;
const fsValue = (fields, key) => decodeFirestoreFields(fields || {})[key];
const isSunday = dateKey => { const [y,m,d] = dateKey.split("-").map(Number); return new Date(Date.UTC(y,m-1,d)).getUTCDay() === 0; };

/**
 * Automatically associates a signed-in user's verified Google email with any
 * pre-configured doctor or receptionist record in the registered clinic.
 * Runs only during /v1/session after Firebase ID token signature & email_verified check.
 */
async function syncVerifiedStaffBindings(env, identity) {
  if (!identity?.emailVerified || !identity?.email) return { claimedDoctorIds: [], claimedReceptionistIds: [] };
  const targetEmail = identity.email.trim().toLowerCase();
  if (!targetEmail) return { claimedDoctorIds: [], claimedReceptionistIds: [] };
  const claimedDoctorIds = [];
  const claimedReceptionistIds = [];
  try {
    const clinics = await listActiveClinics(env);
    const now = new Date();
    for (const clinic of clinics) {
      let addDoctor = false;
      let addReceptionist = false;
      const doctors = await listAllClinicDoctorsRaw(env, clinic.id);
      for (const doc of doctors) {
        if (typeof doc.email === "string" && doc.email.trim().toLowerCase() === targetEmail && doc.active !== false) {
          if (doc.uid !== identity.uid) {
            await patchFirestoreDocument(
              env,
              `clinics/${encodeURIComponent(clinic.id)}/doctors/${encodeURIComponent(doc.id)}`,
              firestoreFields({ uid: identity.uid, updatedAt: now }),
              ["uid", "updatedAt"]
            );
          }
          if (doc.active === true) addDoctor = true;
          claimedDoctorIds.push(doc.id);
        }
      }
      const receptionists = await listAllClinicReceptionistsRaw(env, clinic.id);
      for (const rec of receptionists) {
        if (typeof rec.email === "string" && rec.email.trim().toLowerCase() === targetEmail && rec.active !== false) {
          if (rec.uid !== identity.uid) {
            await patchFirestoreDocument(
              env,
              `clinics/${encodeURIComponent(clinic.id)}/receptionists/${encodeURIComponent(rec.id)}`,
              firestoreFields({ uid: identity.uid, updatedAt: now }),
              ["uid", "updatedAt"]
            );
          }
          if (rec.active === true) addReceptionist = true;
          claimedReceptionistIds.push(rec.id);
        }
      }
      if (addDoctor || addReceptionist) {
        const staffUids = Array.isArray(clinic.staffUids) ? [...clinic.staffUids] : [];
        const doctorUids = Array.isArray(clinic.doctorUids) ? [...clinic.doctorUids] : [];
        const receptionistUids = Array.isArray(clinic.receptionistUids) ? [...clinic.receptionistUids] : [];
        let changed = false;
        if (!staffUids.includes(identity.uid)) { staffUids.push(identity.uid); changed = true; }
        if (addDoctor && !doctorUids.includes(identity.uid)) { doctorUids.push(identity.uid); changed = true; }
        if (addReceptionist && !receptionistUids.includes(identity.uid)) { receptionistUids.push(identity.uid); changed = true; }
        if (changed) {
          await patchFirestoreDocument(
            env,
            `clinics/${encodeURIComponent(clinic.id)}`,
            firestoreFields({ staffUids, doctorUids, receptionistUids, updatedAt: now }),
            ["staffUids", "doctorUids", "receptionistUids", "updatedAt"]
          );
        }
      }
    }
  } catch (err) {
    console.warn("syncVerifiedStaffBindings skipped:", err?.message || err);
  }
  return { claimedDoctorIds, claimedReceptionistIds };
}

async function createOnlineBooking(env, identity, input) {
  let booking;
  try { booking = validateOnlineBooking(input); }
  catch (error) { throw error; }
  const clinicPath = "clinics/" + booking.clinicId;
  const doctor = await getClinicDoctor(env, booking.clinicId, booking.doctorId);
  if (!doctor || doctor.active !== true || doctor.isRemoved === true || (doctor.clinicId && doctor.clinicId !== booking.clinicId)) throw new Error("DOCTOR_UNAVAILABLE");
  if (!isDoctorScheduledOnDate(doctor, booking.operatingDate)) throw new Error("DOCTOR_NOT_SCHEDULED");
  const counterDocumentId = doctorQueueCounterDocumentId(booking.operatingDate, booking.doctorId);
  const counterPath = clinicPath + "/queueCounters/" + counterDocumentId;
  const availabilityPath = clinicPath + "/availability/" + booking.operatingDate;
  const doctorAvailabilityPath = clinicPath + "/doctorAvailability/" + doctorAvailabilityDocumentId(booking.doctorId, booking.operatingDate);
  const idemKey = onlineIdempotencyKey(booking.clinicId, booking);
  const idemPath = clinicPath + "/idempotency/" + idemKey;
  const appointmentId = crypto.randomUUID().replace(/-/g, "");
  const bookingRef = "CQ-" + crypto.randomUUID().slice(0,8).replace(/-/g,"").toUpperCase();
  const now = new Date();

  for (let attempt = 0; attempt < 3; attempt++) {
    const begin = await firestoreRequest(env, ":beginTransaction", { method:"POST", body:JSON.stringify({ options:{ readWrite:{} } }) });
    const tx = begin?.transaction;
    if (!tx) throw new Error("FIRESTORE_TRANSACTION_FAILED");
    try {
      const legacyCounterPath = clinicPath + "/queueCounters/" + booking.operatingDate;
      const doctorPath = clinicPath + "/doctors/" + booking.doctorId;
      const [clinicDoc, idemDoc, availabilityDoc, doctorAvailabilityDoc, counterDoc, legacyCounterDoc, doctorDoc] = await Promise.all([
        fsDoc(env, clinicPath, tx), fsDoc(env, idemPath, tx),
        fsDoc(env, availabilityPath, tx), fsDoc(env, doctorAvailabilityPath, tx),
        fsDoc(env, counterPath, tx), fsDoc(env, legacyCounterPath, tx), fsDoc(env, doctorPath, tx)
      ]);
      if (!clinicDoc) throw new Error("CLINIC_NOT_FOUND");
      const clinic = decodeFirestoreFields(clinicDoc.fields || {});
      if (clinic.active !== true) throw new Error("CLINIC_UNAVAILABLE");
      const transactionalDoctor = doctorDoc
        ? { id:booking.doctorId, ...decodeFirestoreFields(doctorDoc.fields || {}) }
        : booking.doctorId === "legacy-primary" && clinic.doctorName
          ? { id:"legacy-primary", doctorId:"legacy-primary", clinicId:booking.clinicId, name:clinic.doctorName,
              specialization:clinic.doctorSpecialization || "", active:true }
          : null;
      if (!transactionalDoctor || transactionalDoctor.active !== true || transactionalDoctor.isRemoved === true ||
          (transactionalDoctor.clinicId && transactionalDoctor.clinicId !== booking.clinicId)) throw new Error("DOCTOR_UNAVAILABLE");
      if (!isDoctorScheduledOnDate(transactionalDoctor, booking.operatingDate)) throw new Error("DOCTOR_NOT_SCHEDULED");
      if (idemDoc) {
        const idem = decodeFirestoreFields(idemDoc.fields || {});
        const prior = await fsDoc(env, clinicPath + "/appointments/" + idem.appointmentId, tx);
        if (!prior) throw new Error("IDEMPOTENCY_RECORD_INCOMPLETE");
        const priorFields = decodeFirestoreFields(prior.fields || {});
        await firestoreRequest(env, ":rollback", { method:"POST", body:JSON.stringify({ transaction:tx }) });
        return { appointmentId:idem.appointmentId, queueNumber:priorFields.queueNumber, queueLabel:priorFields.queueLabel || (priorFields.doctorId ? formatDoctorQueueLabel(priorFields.queueNumber, priorFields.doctorId) : "Q-" + String(priorFields.queueNumber || 0).padStart(3, "0")), bookingRef:priorFields.bookingRef, doctorName:priorFields.doctorName || transactionalDoctor.name, doctorSpecialization:priorFields.doctorSpecialization || transactionalDoctor.specialization || "", reused:true };
      }
      const availability = availabilityDoc ? decodeFirestoreFields(availabilityDoc.fields || {}) : null;
      const doctorAvailability = doctorAvailabilityDoc ? decodeFirestoreFields(doctorAvailabilityDoc.fields || {}) : null;
      const resolvedAvail = resolveDoctorDateAvailability({
        clinic, doctor: transactionalDoctor, doctorAvailability, clinicAvailability: availability,
        operatingDate: booking.operatingDate
      });
      if (!resolvedAvail.bookable) {
        if (resolvedAvail.status === "HOSPITAL_CLOSED" && clinic.sundayClosed === true && isSunday(booking.operatingDate)) {
          throw new Error("CLINIC_CLOSED_SUNDAY");
        }
        throw new Error("DATE_UNAVAILABLE");
      }

      const legacyCounter = legacyCounterDoc ? decodeFirestoreFields(legacyCounterDoc.fields || {}) : {};
      const clinicLegacyQueue = clinic.activeOperatingDate === booking.operatingDate ? Number(clinic.currentQueueNumber || 0) : 0;
      const issuedCount = clinicIssuedCount(legacyCounter, clinicLegacyQueue);
      if (issuedCount >= Number(clinic.dailyCapacity || 0)) throw new Error("DAILY_CAPACITY_FULL");
      const current = counterDoc ? decodeFirestoreFields(counterDoc.fields || {}) : { lastQueueNumber:0 };
      const nextQueue = Number(current.lastQueueNumber || 0) + 1;

      const appointmentPath = clinicPath + "/appointments/" + appointmentId;
      const queueLabel = formatDoctorQueueLabel(nextQueue, transactionalDoctor.id);
      const appointment = {
        clinicId:booking.clinicId, doctorId:transactionalDoctor.id, doctorName:transactionalDoctor.name,
        doctorSpecialization:transactionalDoctor.specialization || "", doctorUid:transactionalDoctor.uid || "",
        bookedByUid:identity.uid, staffUids:clinic.staffUids || [],
        operatingDate:booking.operatingDate, queueNumber:nextQueue, queueLabel, bookingRef,
        bookingSource:"ONLINE", patientName:booking.patientName, mobileNumber:booking.mobileNumber,
        villageOrTown:booking.villageOrTown, mobileOwnership:booking.mobileOwnership,
        queueStatus:"WAITING", paymentStatus:"PENDING", paymentMethod:"NONE",
        advanceAmountInr:Number(clinic.minAdvanceInr || 0), paidAmountInr:0,
        refundedAmountInr:0, paymentReference:"",
        arrived:false, emergencyPriority:false, absentReturnPriority:false,
        overrideUsed:false, overrideType:"NONE", overrideReason:"", overrideByUid:"",
        idempotencyKey:idemKey, createdAt:now, updatedAt:now
      };
      const counter = { clinicId:booking.clinicId, doctorId:transactionalDoctor.id, dateKey:booking.operatingDate,
        lastQueueNumber:nextQueue, lastAppointmentId:appointmentId, updatedAt:now };
      const clinicCapacityCounter = {
        ...legacyCounter,
        clinicId:booking.clinicId,
        dateKey:booking.operatingDate,
        totalIssuedCount:issuedCount + 1,
        updatedAt:now
      };
      const idem = { clinicId:booking.clinicId, dateKey:booking.operatingDate,
        appointmentId, queueNumber:nextQueue, bookedByUid:identity.uid, createdAt:now };
      const writes = [
        { update:{ name:fsName(env,appointmentPath), fields:firestoreFields(appointment) }, currentDocument:{ exists:false } },
        { update:{ name:fsName(env,counterPath), fields:firestoreFields(counter) }, currentDocument:{ exists:Boolean(counterDoc) } },
        { update:{ name:fsName(env,legacyCounterPath), fields:firestoreFields(clinicCapacityCounter) }, currentDocument:{ exists:Boolean(legacyCounterDoc) } },
        { update:{ name:fsName(env,idemPath), fields:firestoreFields(idem) }, currentDocument:{ exists:false } }
      ];
      await firestoreRequest(env, ":commit", { method:"POST", body:JSON.stringify({ transaction:tx, writes }) });
      return {
        appointmentId, queueNumber:nextQueue, queueLabel, bookingRef,
        doctorName:transactionalDoctor.name, doctorSpecialization:transactionalDoctor.specialization || "",
        reused:false
      };
    } catch (error) {
      try { await firestoreRequest(env, ":rollback", { method:"POST", body:JSON.stringify({ transaction:tx }) }); } catch {}
      if (attempt < 2 && /FIRESTORE_REQUEST_FAILED/.test(error.message || "")) continue;
      throw error;
    }
  }
  throw new Error("BOOKING_CONFLICT_RETRY");
}

async function createWalkInBooking(env, identity, input) {
  const booking = validateWalkInBooking(input);
  const clinicPath = "clinics/" + booking.clinicId;
  const clinic = await getClinic(env, booking.clinicId);
  if (!clinic || clinic.active !== true) throw new Error("CLINIC_NOT_FOUND");
  if (clinic.ownerUid !== identity.uid && !(Array.isArray(clinic.receptionistUids) && clinic.receptionistUids.includes(identity.uid))) throw new Error("FORBIDDEN");
  const doctor = await getClinicDoctor(env, booking.clinicId, booking.doctorId);
  if (!doctor || doctor.active !== true || doctor.isRemoved === true || (doctor.clinicId && doctor.clinicId !== booking.clinicId)) throw new Error("DOCTOR_UNAVAILABLE");
  if (!isDoctorScheduledOnDate(doctor, booking.operatingDate)) throw new Error("DOCTOR_NOT_SCHEDULED");

  const counterId = doctorQueueCounterDocumentId(booking.operatingDate, booking.doctorId);
  const counterPath = clinicPath + "/queueCounters/" + counterId;
  const legacyPath = clinicPath + "/queueCounters/" + booking.operatingDate;
  const doctorAvailabilityPath = clinicPath + "/doctorAvailability/" + doctorAvailabilityDocumentId(booking.doctorId, booking.operatingDate);
  const onlineKey = onlineIdempotencyKey(booking.clinicId, booking);
  const onlinePath = clinicPath + "/idempotency/" + onlineKey;
  const idemKey = walkInIdempotencyKey(booking);
  const idemPath = clinicPath + "/idempotency/" + idemKey;
  const legacyIdemPath = clinicPath + "/idempotency/" + legacyWalkInIdempotencyKey(booking);
  const appointmentId = crypto.randomUUID().replace(/-/g, "");
  const bookingRef = "CQ-" + crypto.randomUUID().slice(0, 8).replace(/-/g, "").toUpperCase();
  const now = new Date();

  for (let attempt = 0; attempt < 3; attempt++) {
    const begin = await firestoreRequest(env, ":beginTransaction", { method:"POST", body:JSON.stringify({ options:{ readWrite:{} } }) });
    const tx = begin?.transaction;
    if (!tx) throw new Error("FIRESTORE_TRANSACTION_FAILED");
    try {
      const doctorPath = clinicPath + "/doctors/" + booking.doctorId;
      const [clinicDoc, onlineDoc, idemDoc, legacyIdemDoc, availabilityDoc, doctorAvailabilityDoc, counterDoc, legacyDoc, doctorDoc] = await Promise.all([
        fsDoc(env, clinicPath, tx), fsDoc(env, onlinePath, tx), fsDoc(env, idemPath, tx), fsDoc(env, legacyIdemPath, tx),
        fsDoc(env, clinicPath + "/availability/" + booking.operatingDate, tx),
        fsDoc(env, doctorAvailabilityPath, tx),
        fsDoc(env, counterPath, tx), fsDoc(env, legacyPath, tx),
        fsDoc(env, doctorPath, tx)
      ]);
      if (!clinicDoc) throw new Error("CLINIC_NOT_FOUND");
      const c = decodeFirestoreFields(clinicDoc.fields || {});
      if (c.active !== true) throw new Error("CLINIC_UNAVAILABLE");
      if (c.ownerUid !== identity.uid && !(Array.isArray(c.receptionistUids) && c.receptionistUids.includes(identity.uid))) throw new Error("FORBIDDEN");
      const transactionalDoctor = doctorDoc
        ? { id:booking.doctorId, ...decodeFirestoreFields(doctorDoc.fields || {}) }
        : booking.doctorId === "legacy-primary" && c.doctorName
          ? { id:"legacy-primary", doctorId:"legacy-primary", clinicId:booking.clinicId, name:c.doctorName,
              specialization:c.doctorSpecialization || "", active:true }
          : null;
      if (!transactionalDoctor || transactionalDoctor.active !== true || transactionalDoctor.isRemoved === true ||
          (transactionalDoctor.clinicId && transactionalDoctor.clinicId !== booking.clinicId)) throw new Error("DOCTOR_UNAVAILABLE");
      if (!isDoctorScheduledOnDate(transactionalDoctor, booking.operatingDate)) throw new Error("DOCTOR_NOT_SCHEDULED");

      const reusable = onlineDoc || idemDoc || legacyIdemDoc;
      if (reusable) {
        const priorId = fsValue(reusable.fields, "appointmentId");
        const prior = priorId ? await fsDoc(env, clinicPath + "/appointments/" + priorId, tx) : null;
        if (!prior) throw new Error("IDEMPOTENCY_RECORD_INCOMPLETE");
        const p = decodeFirestoreFields(prior.fields || {});
        await firestoreRequest(env, ":rollback", { method:"POST", body:JSON.stringify({ transaction:tx }) });
        return { appointmentId:priorId, queueNumber:p.queueNumber,
          queueLabel:p.queueLabel || (p.doctorId ? formatDoctorQueueLabel(p.queueNumber, p.doctorId) : "Q-" + String(p.queueNumber || 0).padStart(3, "0")),
          bookingRef:p.bookingRef, doctorId:p.doctorId || "", doctorName:p.doctorName || "",
          doctorSpecialization:p.doctorSpecialization || "", operatingDate:p.operatingDate || booking.operatingDate,
          bookingSource:p.bookingSource || "WALK_IN", queueStatus:p.queueStatus || "WAITING",
          paymentStatus:p.paymentStatus || "PENDING", paymentMethod:p.paymentMethod || "NONE", paidAmountInr:p.paidAmountInr || 0,
          arrived:p.arrived === true, overrideUsed:p.overrideUsed === true, overrideType:p.overrideType || "NONE",
          overrideReason:p.overrideReason || "", overrideByUid:p.overrideByUid || "", historicalUnassigned:!p.doctorId, reused:true };
      }

      const availability = availabilityDoc ? decodeFirestoreFields(availabilityDoc.fields || {}) : null;
      const doctorAvailability = doctorAvailabilityDoc ? decodeFirestoreFields(doctorAvailabilityDoc.fields || {}) : null;
      const effectiveStatus = doctorAvailability?.status || availability?.status || null;
      const legacy = legacyDoc ? decodeFirestoreFields(legacyDoc.fields || {}) : {};
      const clinicQueue = c.activeOperatingDate === booking.operatingDate ? Number(c.currentQueueNumber || 0) : 0;
      const issued = clinicIssuedCount(legacy, clinicQueue);
      const requiredOverride = ["OUT_OF_TOWN", "ON_LEAVE", "UNAVAILABLE", "TEMPORARILY_UNAVAILABLE"].includes(effectiveStatus) ? "OUT_OF_TOWN_EXCEPTION"
        : effectiveStatus === "HOSPITAL_CLOSED" ? "SUNDAY_HOLIDAY"
        : c.sundayClosed === true && isSunday(booking.operatingDate) && !isBookableAvailabilityStatus(effectiveStatus) ? "SUNDAY_HOLIDAY"
        : issued >= Number(c.dailyCapacity || 0) ? "WEEKDAY_CAPACITY" : "NONE";
      if (booking.overrideType !== requiredOverride) throw new Error(requiredOverride === "NONE" ? "UNNECESSARY_OVERRIDE" : "WALK_IN_OVERRIDE_REQUIRED");

      const current = counterDoc ? decodeFirestoreFields(counterDoc.fields || {}) : { lastQueueNumber:0 };
      const nextQueue = Number(current.lastQueueNumber || 0) + 1;
      const queueLabel = formatDoctorQueueLabel(nextQueue, transactionalDoctor.id);
      const staffUids = Array.isArray(c.staffUids) ? c.staffUids : [];
      const appointment = {
        clinicId:booking.clinicId, doctorId:transactionalDoctor.id, doctorName:transactionalDoctor.name,
        doctorSpecialization:transactionalDoctor.specialization || "", doctorUid:transactionalDoctor.uid || "",
        bookedByUid:identity.uid, staffUids, operatingDate:booking.operatingDate, queueNumber:nextQueue, queueLabel, bookingRef,
        bookingSource:"WALK_IN", patientName:booking.patientName, mobileNumber:booking.mobileNumber,
        villageOrTown:booking.villageOrTown, mobileOwnership:booking.mobileOwnership, queueStatus:"WAITING",
        paymentStatus:booking.paymentVerifiedNow ? "VERIFIED" : "PENDING",
        paymentMethod:booking.paymentVerifiedNow ? booking.paymentMethod : "NONE",
        advanceAmountInr:Number(c.minAdvanceInr || 0), paidAmountInr:booking.paymentVerifiedNow ? booking.paidAmountInr : 0,
        refundedAmountInr:0, paymentReference:"",
        arrived:true, emergencyPriority:false, absentReturnPriority:false, overrideUsed:requiredOverride !== "NONE",
        overrideType:requiredOverride, overrideReason:requiredOverride === "NONE" ? "" : booking.overrideReason,
        overrideByUid:requiredOverride === "NONE" ? "" : identity.uid, idempotencyKey:idemKey, createdAt:now, updatedAt:now
      };
      const counter = { clinicId:booking.clinicId, doctorId:transactionalDoctor.id, dateKey:booking.operatingDate, lastQueueNumber:nextQueue, lastAppointmentId:appointmentId, updatedAt:now };
      const capacityCounter = { ...legacy, clinicId:booking.clinicId, dateKey:booking.operatingDate, totalIssuedCount:issued + 1, updatedAt:now };
      const idem = { clinicId:booking.clinicId, dateKey:booking.operatingDate, appointmentId, queueNumber:nextQueue, bookedByUid:identity.uid, createdAt:now };
      const writes = [
        { update:{ name:fsName(env,clinicPath + "/appointments/" + appointmentId), fields:firestoreFields(appointment) }, currentDocument:{ exists:false } },
        { update:{ name:fsName(env,counterPath), fields:firestoreFields(counter) }, currentDocument:{ exists:Boolean(counterDoc) } },
        { update:{ name:fsName(env,legacyPath), fields:firestoreFields(capacityCounter) }, currentDocument:{ exists:Boolean(legacyDoc) } },
        { update:{ name:fsName(env,idemPath), fields:firestoreFields(idem) }, currentDocument:{ exists:false } }
      ];
      if (requiredOverride !== "NONE" || booking.paymentVerifiedNow) {
        const detailParts = [];
        if (requiredOverride !== "NONE") detailParts.push("OVERRIDE_WALK_IN " + requiredOverride + ": " + booking.overrideReason);
        if (booking.paymentVerifiedNow) detailParts.push("PAYMENT_VERIFIED " + booking.paymentMethod + " INR " + booking.paidAmountInr);
        const auditId = crypto.randomUUID().replace(/-/g, "");
        writes.push({ update:{ name:fsName(env,clinicPath + "/auditLogs/" + auditId), fields:firestoreFields({
          clinicId:booking.clinicId, staffUids, actorUid:identity.uid, actorRole:"RECEPTIONIST",
          action:booking.paymentVerifiedNow ? "REGISTER_WALK_IN_AND_VERIFY_PAYMENT" : "OVERRIDE_WALK_IN",
          targetId:appointmentId, details:detailParts.join("; "), createdAt:now
        }) }, currentDocument:{ exists:false } });
      }
      await firestoreRequest(env, ":commit", { method:"POST", body:JSON.stringify({ transaction:tx, writes }) });
      return { appointmentId, queueNumber:nextQueue, queueLabel, bookingRef,
        doctorId:transactionalDoctor.id, doctorName:transactionalDoctor.name,
        doctorSpecialization:transactionalDoctor.specialization || "", operatingDate:booking.operatingDate,
        bookingSource:"WALK_IN", queueStatus:"WAITING",
        paymentStatus:booking.paymentVerifiedNow ? "VERIFIED" : "PENDING",
        paymentMethod:booking.paymentVerifiedNow ? booking.paymentMethod : "NONE",
        paidAmountInr:booking.paymentVerifiedNow ? booking.paidAmountInr : 0,
        arrived:true, overrideUsed:requiredOverride !== "NONE", overrideType:requiredOverride,
        overrideReason:requiredOverride === "NONE" ? "" : booking.overrideReason,
        overrideByUid:requiredOverride === "NONE" ? "" : identity.uid, reused:false };
    } catch (error) {
      try { await firestoreRequest(env, ":rollback", { method:"POST", body:JSON.stringify({ transaction:tx }) }); } catch {}
      if (attempt < 2 && /FIRESTORE_REQUEST_FAILED/.test(error.message || "")) continue;
      throw error;
    }
  }
  throw new Error("BOOKING_CONFLICT_RETRY");
}

async function reassignAppointment(env, identity, input) {
  const request = validateAppointmentReassignment(input);
  const clinicPath = "clinics/" + String(input?.clinicId || "");
  if (!validId(String(input?.clinicId || ""))) throw new Error("INVALID_CLINIC");
  const clinicId = String(input.clinicId);
  const key = reassignmentIdempotencyKey(clinicId, request.requestId);
  const idemPath = clinicPath + "/idempotency/" + key;
  const appointmentPath = clinicPath + "/appointments/" + request.appointmentId;
  const destinationCounterPath = clinicPath + "/queueCounters/" + doctorQueueCounterDocumentId(request.operatingDate, request.doctorId);
  const capacityPath = clinicPath + "/queueCounters/" + request.operatingDate;
  const availabilityPath = clinicPath + "/availability/" + request.operatingDate;
  const doctorAvailabilityPath = clinicPath + "/doctorAvailability/" + doctorAvailabilityDocumentId(request.doctorId, request.operatingDate);
  const doctorPath = clinicPath + "/doctors/" + request.doctorId;
  const now = new Date();

  for (let attempt = 0; attempt < 3; attempt++) {
    const begin = await firestoreRequest(env, ":beginTransaction", { method:"POST", body:JSON.stringify({ options:{ readWrite:{} } }) });
    const tx = begin?.transaction;
    if (!tx) throw new Error("FIRESTORE_TRANSACTION_FAILED");
    try {
      const [clinicDoc, appointmentDoc, idemDoc, doctorDoc, destinationCounterDoc, capacityDoc, availabilityDoc, doctorAvailabilityDoc] = await Promise.all([
        fsDoc(env, clinicPath, tx), fsDoc(env, appointmentPath, tx), fsDoc(env, idemPath, tx),
        fsDoc(env, doctorPath, tx), fsDoc(env, destinationCounterPath, tx),
        fsDoc(env, capacityPath, tx), fsDoc(env, availabilityPath, tx), fsDoc(env, doctorAvailabilityPath, tx)
      ]);
      if (!clinicDoc) throw new Error("CLINIC_NOT_FOUND");
      const clinic = decodeFirestoreFields(clinicDoc.fields || {});
      if (clinic.active !== true) throw new Error("CLINIC_UNAVAILABLE");
      if (clinic.ownerUid !== identity.uid && !(Array.isArray(clinic.receptionistUids) && clinic.receptionistUids.includes(identity.uid))) throw new Error("FORBIDDEN");
      if (idemDoc) {
        const idem = decodeFirestoreFields(idemDoc.fields || {});
        const prior = appointmentDoc ? decodeFirestoreFields(appointmentDoc.fields || {}) : null;
        await firestoreRequest(env, ":rollback", { method:"POST", body:JSON.stringify({ transaction:tx }) });
        if (!prior || idem.appointmentId !== request.appointmentId || idem.doctorId !== request.doctorId || idem.operatingDate !== request.operatingDate) throw new Error("IDEMPOTENCY_CONFLICT");
        return { appointmentId:request.appointmentId, queueNumber:idem.queueNumber, queueLabel:idem.queueLabel, doctorId:idem.doctorId, doctorName:idem.doctorName, operatingDate:idem.operatingDate, reused:true };
      }
      if (!appointmentDoc) throw new Error("APPOINTMENT_NOT_FOUND");
      const appointment = decodeFirestoreFields(appointmentDoc.fields || {});
      if (appointment.clinicId !== clinicId) throw new Error("APPOINTMENT_NOT_FOUND");
      if (!appointment.doctorId) throw new Error("APPOINTMENT_UNASSIGNED");
      if (["CANCELLED","COMPLETED","IN_CONSULTATION"].includes(appointment.queueStatus)) throw new Error("APPOINTMENT_NOT_RESCHEDULABLE");
      const doctor = doctorDoc ? { id:request.doctorId, ...decodeFirestoreFields(doctorDoc.fields || {}) }
        : request.doctorId === "legacy-primary" && clinic.doctorName
          ? { id:"legacy-primary", doctorId:"legacy-primary", clinicId, name:clinic.doctorName, specialization:clinic.doctorSpecialization || "", active:true }
          : null;
      if (!doctor || doctor.active !== true || doctor.isRemoved === true || (doctor.clinicId && doctor.clinicId !== clinicId)) throw new Error("DOCTOR_UNAVAILABLE");
      if (!isDoctorScheduledOnDate(doctor, request.operatingDate)) throw new Error("DOCTOR_NOT_SCHEDULED");
      const availability = availabilityDoc ? decodeFirestoreFields(availabilityDoc.fields || {}) : null;
      const doctorAvailability = doctorAvailabilityDoc ? decodeFirestoreFields(doctorAvailabilityDoc.fields || {}) : null;
      const resolvedAvail = resolveDoctorDateAvailability({
        clinic, doctor, doctorAvailability, clinicAvailability: availability, operatingDate: request.operatingDate
      });
      if (!resolvedAvail.bookable) {
        if (resolvedAvail.status === "HOSPITAL_CLOSED" && clinic.sundayClosed === true && isSunday(request.operatingDate)) {
          throw new Error("CLINIC_CLOSED_SUNDAY");
        }
        throw new Error("DATE_UNAVAILABLE");
      }

      const sameOperatingDate = appointment.operatingDate === request.operatingDate;
      const sameQueue = sameOperatingDate && appointment.doctorId === request.doctorId;
      if (sameQueue) throw new Error("APPOINTMENT_ALREADY_IN_DESTINATION_QUEUE");
      const capacity = capacityDoc ? decodeFirestoreFields(capacityDoc.fields || {}) : {};
      if (!sameOperatingDate) {
        const currentClinicQueue = clinic.activeOperatingDate === request.operatingDate ? Number(clinic.currentQueueNumber || 0) : 0;
        if (clinicIssuedCount(capacity, currentClinicQueue) >= Number(clinic.dailyCapacity || 0)) throw new Error("DAILY_CAPACITY_FULL");
      }
      const counter = destinationCounterDoc ? decodeFirestoreFields(destinationCounterDoc.fields || {}) : { lastQueueNumber:0 };
      const nextQueue = Number(counter.lastQueueNumber || 0) + 1;
      const queueLabel = formatDoctorQueueLabel(nextQueue, doctor.id);
      const history = Array.isArray(appointment.reassignmentHistory) ? appointment.reassignmentHistory : [];
      const historyEntry = {
        fromDoctorId:appointment.doctorId, fromDoctorName:appointment.doctorName || "",
        fromOperatingDate:appointment.operatingDate, fromQueueNumber:appointment.queueNumber,
        fromQueueLabel:appointment.queueLabel || formatDoctorQueueLabel(appointment.queueNumber, appointment.doctorId),
        toDoctorId:doctor.id, toDoctorName:doctor.name, toOperatingDate:request.operatingDate,
        toQueueNumber:nextQueue, toQueueLabel:queueLabel, reason:request.reason,
        actorUid:identity.uid, requestId:request.requestId, changedAt:now
      };
      const updatedFields = {
        doctorId:doctor.id, doctorName:doctor.name, doctorSpecialization:doctor.specialization || "",
        doctorUid:doctor.uid || "",
        operatingDate:request.operatingDate, queueNumber:nextQueue, queueLabel,
        reassignmentHistory:[...history, historyEntry], updatedAt:now
      };
      const nextCounter = { clinicId, doctorId:doctor.id, dateKey:request.operatingDate,
        lastQueueNumber:nextQueue, lastAppointmentId:request.appointmentId, updatedAt:now };
      const idem = { clinicId, appointmentId:request.appointmentId, requestId:request.requestId,
        queueNumber:nextQueue, queueLabel, doctorId:doctor.id, doctorName:doctor.name, operatingDate:request.operatingDate, actorUid:identity.uid, createdAt:now };
      const auditId = crypto.randomUUID().replace(/-/g, "");
      const staffUids = Array.isArray(clinic.staffUids) ? clinic.staffUids : [];
      const writes = [
        { update:{ name:fsName(env,appointmentPath), fields:firestoreFields(updatedFields) },
          updateMask:{ fieldPaths:Object.keys(updatedFields) } },
        { update:{ name:fsName(env,destinationCounterPath), fields:firestoreFields(nextCounter) }, currentDocument:{ exists:Boolean(destinationCounterDoc) } },
        { update:{ name:fsName(env,idemPath), fields:firestoreFields(idem) }, currentDocument:{ exists:false } },
        { update:{ name:fsName(env,clinicPath + "/auditLogs/" + auditId), fields:firestoreFields({
          clinicId, staffUids, actorUid:identity.uid, actorRole:clinic.ownerUid === identity.uid ? "OWNER" : "RECEPTIONIST",
          action:"REASSIGN_APPOINTMENT", targetId:request.appointmentId, details:request.reason,
          fromDoctorId:appointment.doctorId, toDoctorId:doctor.id,
          fromOperatingDate:appointment.operatingDate, toOperatingDate:request.operatingDate,
          fromQueueLabel:appointment.queueLabel || "", toQueueLabel:queueLabel, createdAt:now
        }) }, currentDocument:{ exists:false } }
      ];
      if (!sameOperatingDate) {
        const currentClinicQueue = clinic.activeOperatingDate === request.operatingDate ? Number(clinic.currentQueueNumber || 0) : 0;
        const issued = clinicIssuedCount(capacity, currentClinicQueue);
        writes.push({ update:{ name:fsName(env,capacityPath), fields:firestoreFields({
          ...capacity, clinicId, dateKey:request.operatingDate, totalIssuedCount:issued + 1, updatedAt:now
        }) }, currentDocument:{ exists:Boolean(capacityDoc) } });
      }
      await firestoreRequest(env, ":commit", { method:"POST", body:JSON.stringify({ transaction:tx, writes }) });
      return { appointmentId:request.appointmentId, queueNumber:nextQueue, queueLabel,
        doctorId:doctor.id, doctorName:doctor.name, doctorSpecialization:doctor.specialization || "",
        operatingDate:request.operatingDate, reused:false };
    } catch (error) {
      try { await firestoreRequest(env, ":rollback", { method:"POST", body:JSON.stringify({ transaction:tx }) }); } catch {}
      if (attempt < 2 && /FIRESTORE_REQUEST_FAILED/.test(error.message || "")) continue;
      throw error;
    }
  }
  throw new Error("BOOKING_CONFLICT_RETRY");
}

async function routeData(request, env, identity) {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length === 3 && parts[1] === "appointments" && parts[2] === "reassign" && request.method === "POST") {
    let body; try { body = await request.json(); } catch { throw new Error("INVALID_JSON"); }
    return { reassignment: await reassignAppointment(env, identity, body) };
  }
  if (parts.length === 3 && parts[1] === "bookings" && parts[2] === "walk-in" && request.method === "POST") {
    let body; try { body = await request.json(); } catch { throw new Error("INVALID_JSON"); }
    return { booking: await createWalkInBooking(env, identity, body) };
  }
  if (parts.length === 3 && parts[1] === "bookings" && parts[2] === "online" && request.method === "POST") {
    let body; try { body = await request.json(); } catch { throw new Error("INVALID_JSON"); }
    return { booking: await createOnlineBooking(env, identity, body) };
  }
  if (parts.length === 2 && parts[1] === "clinics" && request.method === "GET") {
    const clinics = await listActiveClinics(env);
    return { clinics: clinics.map(clinic => ({ id: clinic.id, ...pick(clinic, clinicPublicFields) })) };
  }
  if (parts.length === 4 && parts[1] === "clinics" && parts[3] === "doctors" && request.method === "GET") {
    const clinicId = parts[2];
    if (!validId(clinicId)) throw new Error("INVALID_CLINIC");
    const clinic = await getClinic(env, clinicId);
    if (!clinic || clinic.active !== true) throw new Error("CLINIC_NOT_FOUND");
    const directory = await listClinicDoctorDirectory(env, clinicId);
    return {
      doctors: directory.doctors.map(doctor => pick(doctor, doctorPublicFields)),
      diagnostics: directory.diagnostics
    };
  }
  if (parts.length === 3 && parts[1] === "clinics" && request.method === "GET") {
    const clinicId = parts[2];
    if (!validId(clinicId)) throw new Error("INVALID_CLINIC");
    const clinic = await getClinic(env, clinicId);
    if (!clinic || clinic.active !== true) throw new Error("CLINIC_NOT_FOUND");
    return { clinic: { id: clinicId, ...pick(clinic, clinicPublicFields) } };
  }
  if (parts.length === 7 && parts[1] === "clinics" && parts[3] === "doctors" && parts[5] === "availability" && request.method === "GET") {
    const [clinicId, doctorId, dateKey] = [parts[2], parts[4], parts[6]];
    if (!validId(clinicId) || !validId(doctorId) || !/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(dateKey)) throw new Error("INVALID_PATH");
    const clinic = await getClinic(env, clinicId);
    if (!clinic || clinic.active !== true) throw new Error("CLINIC_NOT_FOUND");
    const doctor = await getClinicDoctor(env, clinicId, doctorId);
    if (!doctor) throw new Error("DOCTOR_UNAVAILABLE");
    const [doctorAvailability, clinicAvailability] = await Promise.all([
      getClinicSubdocument(env, clinicId, "doctorAvailability", doctorAvailabilityDocumentId(doctorId, dateKey)),
      getClinicSubdocument(env, clinicId, "availability", dateKey)
    ]);
    const resolved = resolveDoctorDateAvailability({ clinic, doctor, doctorAvailability, clinicAvailability, operatingDate: dateKey });
    return { availability: { ...(doctorAvailability || clinicAvailability || {}), ...resolved } };
  }
  if (parts.length === 5 && parts[1] === "clinics" && parts[3] === "availability" && request.method === "GET") {
    const [clinicId, dateKey] = [parts[2], parts[4]];
    const requestedDoctorId = url.searchParams.get("doctorId");
    if (!validId(clinicId) || !/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(dateKey)) throw new Error("INVALID_PATH");
    if (requestedDoctorId && !validId(requestedDoctorId)) throw new Error("INVALID_DOCTOR");
    const clinic = await getClinic(env, clinicId);
    if (!clinic || clinic.active !== true) throw new Error("CLINIC_NOT_FOUND");
    const clinicAvailability = await getClinicSubdocument(env, clinicId, "availability", dateKey);
    if (requestedDoctorId) {
      const doctor = await getClinicDoctor(env, clinicId, requestedDoctorId);
      const doctorAvailability = await getClinicSubdocument(env, clinicId, "doctorAvailability", doctorAvailabilityDocumentId(requestedDoctorId, dateKey));
      if (doctor) {
        const resolved = resolveDoctorDateAvailability({ clinic, doctor, doctorAvailability, clinicAvailability, operatingDate: dateKey });
        return { availability: { ...(doctorAvailability || clinicAvailability || {}), ...resolved } };
      }
      return { availability: doctorAvailability || clinicAvailability };
    }
    return { availability: clinicAvailability };
  }
  if (parts.length === 5 && parts[1] === "clinics" && parts[3] === "appointments" && request.method === "GET") {
    const [clinicId, appointmentId] = [parts[2], parts[4]];
    if (!validId(clinicId) || !validId(appointmentId)) throw new Error("INVALID_PATH");
    const clinic = await getClinic(env, clinicId);
    if (!clinic || clinic.active !== true) throw new Error("CLINIC_NOT_FOUND");
    const appointment = await getClinicSubdocument(env, clinicId, "appointments", appointmentId);
    if (!appointment) throw new Error("APPOINTMENT_NOT_FOUND");
    const isStaff = clinic.ownerUid === identity.uid ||
      (Array.isArray(clinic.staffUids) && clinic.staffUids.includes(identity.uid));
    if (!isStaff && appointment.bookedByUid !== identity.uid) throw new Error("FORBIDDEN");
    return { appointment: pick(appointment, ["queueNumber","queueLabel","queueStatus","paymentStatus","patientName","operatingDate","bookingRef","doctorId","doctorName","doctorSpecialization"]) };
  }
  throw new Error("NOT_FOUND");
}


// Cache only public clinic directory and date-availability snapshots at the edge.
// Authentication and license verification still run on every request. Online
// booking continues to validate availability inside its Firestore transaction.
async function routeDataWithEdgeCache(request, env, identity) {
  const url = new URL(request.url);
  const directoryMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors$/.exec(url.pathname);
  const availabilityMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors\/([A-Za-z0-9_-]{1,128})\/availability\/(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))$/.exec(url.pathname);
  const cache = globalThis.caches?.default;
  if ((!directoryMatch && !availabilityMatch) || !cache || request.method !== "GET") {
    return routeData(request, env, identity);
  }

  const isDirectory = Boolean(directoryMatch);
  const clinicId = (directoryMatch || availabilityMatch)[1];
  const cachePath = isDirectory
    ? "/__clinicqueue_edge_cache/v1/clinics/" + encodeURIComponent(clinicId) + "/doctors"
    : "/__clinicqueue_edge_cache/v1/clinics/" + encodeURIComponent(clinicId) + "/doctors/" +
      encodeURIComponent(availabilityMatch[2]) + "/availability/" + availabilityMatch[3];
  const ttlSeconds = isDirectory ? 90 : 45;
  const cacheKey = new Request(new URL(cachePath, url.origin).toString(), { method: "GET" });

  try {
    const cached = await cache.match(cacheKey);
    if (cached) return await cached.json();
  } catch (error) {
    console.warn("Clinic public edge-cache read skipped:", error?.message || error);
  }

  const data = await routeData(request, env, identity);
  try {
    await cache.put(cacheKey, new Response(JSON.stringify(data), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=" + ttlSeconds
      }
    }));
  } catch (error) {
    console.warn("Clinic public edge-cache write skipped:", error?.message || error);
  }
  return data;
}

export default {
  async fetch(request, env) {
    let headers;
    try { headers = corsHeaders(request, env.ALLOWED_PWA_ORIGIN); }
    catch { return json({ error: "CORS_DENIED" }, 403); }
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ service: "clinicqueue-licensed-api", ready: Boolean(env.FIREBASE_SERVICE_ACCOUNT_JSON && env.CLINIC_PROJECT_ID && env.FIRESTORE_DATABASE_ID && env.MASTER_LICENSE_API_URL), dataApi: true }, 200, headers);
    }
    if (request.method !== "GET" && !(request.method === "POST" && ["/v1/session","/v1/bookings/online","/v1/bookings/walk-in","/v1/appointments/reassign"].includes(url.pathname))) {
      return json({ error: "NOT_FOUND" }, 404, headers);
    }
    let diagnosticStage = "request";
    try {
      diagnosticStage = "firebase-authentication";
      const expectedProjectId = (typeof env.CLINIC_PROJECT_ID === "string" && env.CLINIC_PROJECT_ID.trim()) || PROJECT_ID;
      const identity = await authenticate(request, expectedProjectId);
      if (url.pathname === "/v1/session" && request.method === "POST") {
        let sessionBody = {};
        try {
          const rawBody = await request.text();
          if (rawBody && rawBody.trim().length > 0) sessionBody = JSON.parse(rawBody);
        } catch {
          throw new Error("INVALID_JSON");
        }
        const requestedProjectId = typeof sessionBody?.projectId === "string" ? sessionBody.projectId.trim() : null;
        const license = await verifyMasterLicense(env, { bypassCache: true, requestedProjectId });
        const claimsCurrent = isLicenseClaimsCurrent(identity.claims, Date.now(), expectedProjectId);
        const bindings = await syncVerifiedStaffBindings(env, identity);
        const customToken = claimsCurrent ? null : await createLicensedCustomToken(env, identity.uid, Date.now(), expectedProjectId);
        return json({ authenticated: true, licensed: true, status: license.status, uid: identity.uid,
          email: identity.email, emailVerified: identity.emailVerified,
          claimedDoctorIds: bindings.claimedDoctorIds,
          claimedReceptionistIds: bindings.claimedReceptionistIds,
          projectId: expectedProjectId, licenseType: license.licenseType,
          expiresAt: license.expiresAt, customToken }, 200, headers);
      }
      diagnosticStage = "master-license-verification";
      await verifyMasterLicense(env);
      diagnosticStage = "clinic-firestore-read";
      const data = await routeDataWithEdgeCache(request, env, identity);
      return json(data, 200, headers);
    } catch (error) {
      if (error instanceof LicenseRejectionError) {
        return json({
          error: error.message,
          licensed: false,
          status: error.details?.status || "INVALID",
          licenseType: error.details?.licenseType ?? null,
          expiresAt: error.details?.expiresAt ?? null
        }, 403, headers);
      }
      const code = error?.message || "SESSION_REJECTED";
      console.error("Clinic API request failed", {
        stage: diagnosticStage,
        code: String(code).slice(0, 100),
        path: url.pathname,
        method: request.method
      });
      const status = ["UNAUTHENTICATED","TOKEN_EXPIRED","WRONG_PROJECT","INVALID_SUBJECT","INVALID_ISSUED_AT","INVALID_AUTH_TIME"].includes(code) ? 401 :
        ["LICENSE_NOT_ACTIVE","LICENSE_PAUSED","LICENSE_EXPIRED","LICENSE_NOT_FOUND","FORBIDDEN","CLINIC_UNAVAILABLE","DATE_UNAVAILABLE","CLINIC_CLOSED_SUNDAY","DOCTOR_UNAVAILABLE","DOCTOR_NOT_SCHEDULED"].includes(code) ? 403 :
        ["CLINIC_NOT_FOUND","APPOINTMENT_NOT_FOUND","NOT_FOUND"].includes(code) ? 404 :
        ["INVALID_CLINIC","INVALID_PATH","INVALID_JSON","INVALID_PATIENT_NAME","INVALID_MOBILE","INVALID_VILLAGE","INVALID_DATE","INVALID_REQUEST_ID","INVALID_DOCTOR","INVALID_APPOINTMENT","INVALID_REASSIGNMENT_REASON"].includes(code) ? 400 :
        ["DAILY_CAPACITY_FULL","WALK_IN_OVERRIDE_REQUIRED","UNNECESSARY_OVERRIDE","IDEMPOTENCY_CONFLICT","APPOINTMENT_UNASSIGNED","APPOINTMENT_NOT_RESCHEDULABLE","APPOINTMENT_ALREADY_IN_DESTINATION_QUEUE"].includes(code) ? 409 :
        ["INVALID_OVERRIDE","INVALID_OVERRIDE_REASON","INVALID_PAYMENT"].includes(code) ? 400 : 503;
      return json({ error: code }, status, headers);
    }
  }
};
