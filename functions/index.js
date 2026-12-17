const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const crypto = require("node:crypto");
const { validateBooking, onlineIdempotencyKey, validateRequestId, requiredWalkInOverride, resolveWalkInPayment, matchesExistingOnlineBooking } = require("./booking-core");
const { isLicenseClaimsCurrent, createLicenseClaims } = require("./license-core");
const { getAuth } = require("firebase-admin/auth");
const { getMessaging } = require("firebase-admin/messaging");

initializeApp();
const databaseId = process.env.FIRESTORE_DATABASE_ID || "ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f";
const db = getFirestore(undefined, databaseId);

function fail(code, message) { throw new HttpsError(code, message); }
const LICENSE_API_URL = process.env.CLINICQUEUE_LICENSE_API_URL ||
  "https://clinicqueue-license-api.billionscapital369.workers.dev";
const LICENSE_CLAIM_TTL_MS = 20 * 60 * 1000;

exports.activateClinicLicense = onCall({ region: "asia-south1", enforceAppCheck: false }, async (request) => {
  if (!request.auth) fail("unauthenticated", "Sign in before checking the clinic licence.");
  const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT;
  if (projectId !== "gen-lang-client-0473210133") {
    fail("failed-precondition", "This Licensed app is not configured for its registered Firebase project.");
  }
  let verification;
  try {
    const response = await fetch(LICENSE_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error("Licence service returned HTTP " + response.status);
    verification = await response.json();
  } catch (error) {
    console.error("Licence verification unavailable", error.message);
    fail("unavailable", "Licence verification is temporarily unavailable. Check your connection and retry.");
  }
  if (verification?.valid !== true || verification?.status !== "ACTIVE") {
    const status = typeof verification?.status === "string" ? verification.status : "VERIFICATION_ERROR";
    fail("permission-denied", "ClinicQueue licence is not active (" + status + "). Contact the licence administrator.");
  }
  const userRecord = await getAuth().getUser(request.auth.uid);
  const claims = createLicenseClaims(userRecord.customClaims || {}, projectId, Date.now(), LICENSE_CLAIM_TTL_MS);
  await getAuth().setCustomUserClaims(request.auth.uid, claims);
  return { active: true, projectId, expiresAt: claims.clinicqueue_expires_at };
});

function requireLicensedSession(request) {
  if (!request.auth || !isLicenseClaimsCurrent(request.auth.token || {}, "gen-lang-client-0473210133", Date.now())) {
    fail("permission-denied", "Your ClinicQueue licence session is missing or expired. Sign in again to verify the licence.");
  }
}

function isClinicReceptionist(clinic, uid) {
  return clinic.ownerUid === uid ||
    (Array.isArray(clinic.receptionistUids) && clinic.receptionistUids.includes(uid));
}
function isDoctorOrReceptionist(clinic, uid) {
  return clinic.ownerUid === uid ||
    (Array.isArray(clinic.doctorUids) && clinic.doctorUids.includes(uid)) ||
    (Array.isArray(clinic.receptionistUids) && clinic.receptionistUids.includes(uid));
}

/**
 * Allocates one shared queue number for an online booking or a genuine walk-in.
 * All three clients must call this endpoint; payment is deliberately NOT verified here.
 * Repeated online requests for the same patient/date, or repeated walk-in request IDs,
 * return the original appointment instead of allocating another number.
 */
exports.createQueueBooking = onCall({ region: "asia-south1", enforceAppCheck: false }, async (request) => {
  if (!request.auth) fail("unauthenticated", "Sign in before booking.");
  requireLicensedSession(request);
  const uid = request.auth.uid;
  const clinicId = String(request.data?.clinicId || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(clinicId)) fail("invalid-argument", "Invalid clinic.");
  let booking;
  try { booking = validateBooking(request.data || {}); }
  catch (error) { fail("invalid-argument", error.message); }

  const source = booking.bookingSource;
  const clinicRef = db.collection("clinics").doc(clinicId);
  const counterRef = clinicRef.collection("queueCounters").doc(booking.operatingDate);
  const availabilityRef = clinicRef.collection("availability").doc(booking.operatingDate);
  let idempotencyKey;
  try {
    idempotencyKey = source === "ONLINE"
      ? onlineIdempotencyKey(clinicId, booking)
      : validateRequestId(request.data?.requestId);
  } catch (error) { fail("invalid-argument", error.message); }
  const idemRef = clinicRef.collection("idempotency").doc(idempotencyKey);
  const appointments = clinicRef.collection("appointments");

  try {
    return await db.runTransaction(async (tx) => {
      const [clinicNow, idemSnap, availabilitySnap, counterSnap, sameMobileAppointments] = await Promise.all([
        tx.get(clinicRef), tx.get(idemRef), tx.get(availabilityRef), tx.get(counterRef),
        tx.get(appointments.where("mobileNumber", "==", booking.mobileNumber))
      ]);
      if (!clinicNow.exists) fail("not-found", "Clinic not found.");
      const liveClinic = clinicNow.data();
      if (liveClinic.active !== true) fail("failed-precondition", "Clinic is unavailable.");
      if (source === "WALK_IN" && !isDoctorOrReceptionist(liveClinic, uid)) {
        fail("permission-denied", "Only clinic doctors or receptionists can register walk-ins.");
      }
      if (idemSnap.exists) {
        const priorId = idemSnap.get("appointmentId");
        const prior = await tx.get(appointments.doc(priorId));
        if (!prior.exists) fail("data-loss", "Booking guard exists but its appointment is missing. Contact reception.");
        return { appointmentId: prior.id, queueNumber: prior.get("queueNumber"), bookingRef: prior.get("bookingRef"), reused: true };
      }
      if (sameMobileAppointments) {
        const existingOnline = sameMobileAppointments.docs.find((doc) =>
          matchesExistingOnlineBooking(doc.data(), booking)
        );
        if (existingOnline) {
          return {
            appointmentId:existingOnline.id,
            queueNumber:existingOnline.get("queueNumber"),
            bookingRef:existingOnline.get("bookingRef"),
            reused:true,
            existingOnlineBooking:true
          };
        }
      }
      const nextQueue = Number(counterSnap.exists ? counterSnap.get("lastQueueNumber") || 0 : 0) + 1;
      const availability = availabilitySnap.exists ? availabilitySnap.data() : null;
      let overrideType = "NONE";
      let overrideReason = "";
      if (source === "ONLINE") {
        if (availability && availability.status !== "IN_TOWN") {
          const returnDate = availability.returnDate;
          fail("failed-precondition", "Online booking is unavailable for this date." + (returnDate ? " Expected return: " + returnDate : ""));
        }
        const [year, month, day] = booking.operatingDate.split("-").map(Number);
        const isSunday = new Date(Date.UTC(year, month - 1, day)).getUTCDay() === 0;
        if (liveClinic.sundayClosed === true && isSunday) fail("failed-precondition", "The clinic is closed on Sundays.");
        if (nextQueue > Number(liveClinic.dailyCapacity || 0)) fail("resource-exhausted", "Daily queue capacity is full. Please contact reception.");
      } else {
        const requiredOverride = requiredWalkInOverride(liveClinic, booking.operatingDate, availability, nextQueue);
        const requestedOverride = String(request.data?.overrideType || "NONE");
        overrideReason = String(request.data?.overrideReason || "").trim();
        if (requiredOverride !== "NONE" && requestedOverride !== requiredOverride) {
          fail("failed-precondition", "Receptionist/doctor authorization is required: " + requiredOverride + ".");
        }
        if (requiredOverride === "NONE" && requestedOverride !== "NONE") {
          fail("invalid-argument", "An override is not required for this booking.");
        }
        if (requiredOverride !== "NONE" && overrideReason.length < 3) {
          fail("invalid-argument", "Enter an override reason of at least 3 characters.");
        }
        overrideType = requiredOverride;
      }
      const appointmentRef = appointments.doc();
      const bookingRef = "CQ-" + crypto.randomBytes(4).toString("hex").toUpperCase();
      const now = FieldValue.serverTimestamp();
      let payment = { paymentStatus:"PENDING", paymentMethod:"NONE", paidAmountInr:0 };
      if (source === "WALK_IN") {
        try {
          payment = resolveWalkInPayment(request.data || {}, isClinicReceptionist(liveClinic, uid));
        } catch (error) { fail("permission-denied", error.message); }
      } else if (request.data?.upiAlreadyOpened === true) {
        payment = { paymentStatus:"INITIATED", paymentMethod:"UPI", paidAmountInr:0 };
      }
      tx.set(appointmentRef, {
        clinicId, bookedByUid: uid, staffUids: liveClinic.staffUids || [],
        operatingDate: booking.operatingDate, queueNumber: nextQueue, bookingRef,
        bookingSource: source, patientName: booking.patientName,
        mobileNumber: booking.mobileNumber, villageOrTown: booking.villageOrTown,
        mobileOwnership: request.data?.mobileOwnership === "FAMILY_MEMBER" ? "FAMILY_MEMBER" : "PATIENT_OWN",
        queueStatus: "WAITING", paymentStatus:payment.paymentStatus, paymentMethod:payment.paymentMethod,
        advanceAmountInr: Number(liveClinic.minAdvanceInr || 0), paidAmountInr:payment.paidAmountInr,
        arrived: source === "WALK_IN", emergencyPriority: false, absentReturnPriority: false,
        overrideUsed: overrideType !== "NONE", overrideType, overrideReason, overrideByUid: overrideType === "NONE" ? "" : uid,
        idempotencyKey, createdAt: now, updatedAt: now
      });
      if (source === "WALK_IN" && (overrideType !== "NONE" || payment.paymentStatus === "VERIFIED")) {
        const audit = clinicRef.collection("auditLogs").doc();
        const actions = [];
        if (overrideType !== "NONE") actions.push("OVERRIDE_WALK_IN " + overrideType + ": " + overrideReason);
        if (payment.paymentStatus === "VERIFIED") actions.push("PAYMENT_VERIFIED " + payment.paymentMethod + " INR " + payment.paidAmountInr);
        tx.set(audit, {
          clinicId, staffUids:liveClinic.staffUids || [], actorUid:uid,
          actorRole:isClinicReceptionist(liveClinic, uid) ? "RECEPTIONIST" : "DOCTOR",
          action:payment.paymentStatus === "VERIFIED" ? "REGISTER_WALK_IN_AND_VERIFY_PAYMENT" : "OVERRIDE_WALK_IN",
          targetId:appointmentRef.id, details:actions.join("; "), createdAt:now
        });
      }
      if (counterSnap.exists) {
        tx.update(counterRef, { lastQueueNumber:nextQueue, lastAppointmentId:appointmentRef.id, updatedAt:now });
      } else {
        tx.create(counterRef, { clinicId, dateKey:booking.operatingDate, lastQueueNumber:nextQueue, lastAppointmentId:appointmentRef.id, updatedAt:now });
      }
      tx.create(idemRef, {
        clinicId, dateKey:booking.operatingDate, appointmentId:appointmentRef.id,
        queueNumber:nextQueue, bookedByUid:uid, createdAt:now
      });
      return { appointmentId:appointmentRef.id, queueNumber:nextQueue, bookingRef, reused:false };
    });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    console.error("createQueueBooking failed", { clinicId, source, code:error.code || "unknown" });
    fail("internal", "Booking could not be completed. Please retry or contact reception.");
  }
});

const KANNADA_READINESS_ANNOUNCEMENT = "ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.";

exports.sendQueueVoiceAlerts = onCall({ region: "asia-south1", enforceAppCheck: false }, async (request) => {
  if (!request.auth) fail("unauthenticated", "Sign in before dispatching patient queue alerts.");
  requireLicensedSession(request);
  const uid = request.auth.uid;

  const clinicId = String(request.data?.clinicId || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(clinicId)) fail("invalid-argument", "Invalid clinic.");
  const doctorId = String(request.data?.doctorId || "");
  const queueEventId = String(request.data?.queueEventId || "").trim();
  if (!queueEventId || queueEventId.length > 160) {
    fail("invalid-argument", "Missing or invalid queueEventId.");
  }

  const rawTargets = Array.isArray(request.data?.targets) ? request.data.targets : [];
  if (rawTargets.length === 0 || rawTargets.length > 2) {
    fail("invalid-argument", "Targets must contain 1 or 2 queue appointments.");
  }

  const clinicRef = db.collection("clinics").doc(clinicId);
  const clinicSnap = await clinicRef.get();
  if (!clinicSnap.exists) fail("not-found", "Clinic not found.");
  const liveClinic = clinicSnap.data();
  if (!isDoctorOrReceptionist(liveClinic, uid)) {
    fail("permission-denied", "Only clinic doctors or receptionists can send patient readiness alerts.");
  }

  const nowIso = new Date().toISOString();
  const staffUids = Array.isArray(liveClinic.staffUids) ? liveClinic.staffUids : [];
  const results = [];

  for (const target of rawTargets) {
    const appointmentId = String(target?.appointmentId || "");
    const queuePosition = Number(target?.queuePosition || 1) === 2 ? 2 : 1;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(appointmentId)) continue;

    const apptRef = clinicRef.collection("appointments").doc(appointmentId);
    const apptSnap = await apptRef.get();
    if (!apptSnap.exists) continue;

    const appt = apptSnap.data();
    if (appt.queueStatus !== "WAITING") continue;
    if (appt.voiceAlertEventId && appt.voiceAlertEventId === queueEventId) {
      // Already processed this exact queue event for this appointment
      continue;
    }

    const queueLabel = String(appt.queueLabel || ("Q-" + String(appt.queueNumber || 0)));
    const patientName = String(appt.patientName || "");
    const mobileNumber = String(appt.mobileNumber || "");
    const targetUid = String(appt.bookedByUid || "");

    let deliveryStatus = "NO_REGISTERED_DEVICE";
    let fcmDispatched = false;

    if (targetUid) {
      const tokenSnap = await clinicRef.collection("patientTokens").doc(targetUid).get();
      const tokenData = tokenSnap.exists ? tokenSnap.data() : null;
      const fcmToken = tokenData && typeof tokenData.fcmToken === "string" ? tokenData.fcmToken.trim() : "";
      const notificationsPermitted = tokenData ? tokenData.notificationsPermitted !== false : false;

      if (!fcmToken) {
        deliveryStatus = "NO_REGISTERED_DEVICE";
      } else if (!notificationsPermitted) {
        deliveryStatus = "NOTIFICATIONS_DISABLED";
      } else {
        try {
          await getMessaging().send({
            token: fcmToken,
            android: {
              priority: "high",
              ttl: 120000
            },
            data: {
              type: "KANNADA_VOICE_ALERT",
              clinicId,
              clinicName: String(liveClinic.clinicName || "ClinicQueue"),
              appointmentId,
              queueLabel,
              patientName,
              queuePosition: String(queuePosition),
              queueEventId,
              audioText: KANNADA_READINESS_ANNOUNCEMENT
            }
          });
          deliveryStatus = "SENT_FCM";
          fcmDispatched = true;
        } catch (err) {
          const code = err?.code || "";
          if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token") {
            deliveryStatus = "UNREGISTERED_TOKEN";
          } else {
            deliveryStatus = "FAILED";
          }
          console.warn("FCM dispatch failed for patient", { clinicId, appointmentId, code });
        }
      }
    }

    const logRef = clinicRef.collection("voiceAlertLogs").doc();
    const logPayload = {
      clinicId,
      staffUids,
      appointmentId,
      doctorId: doctorId || String(appt.doctorId || ""),
      patientName,
      mobileNumber,
      queueNumber: Number(appt.queueNumber || 0),
      queueLabel,
      queuePosition,
      announcementText: KANNADA_READINESS_ANNOUNCEMENT,
      deliveryStatus,
      audioPlayedLocally: false,
      fcmDispatched,
      queueEventId,
      timestamp: nowIso,
      createdAt: FieldValue.serverTimestamp()
    };

    await Promise.all([
      logRef.set(logPayload),
      apptRef.update({
        lastVoiceAlertAt: FieldValue.serverTimestamp(),
        voiceAlertPosition: queuePosition,
        voiceAlertEventId: queueEventId,
        updatedAt: FieldValue.serverTimestamp()
      })
    ]);

    results.push({
      logId: logRef.id,
      appointmentId,
      patientName,
      mobileNumber,
      queueNumber: Number(appt.queueNumber || 0),
      queueLabel,
      queuePosition,
      announcementText: KANNADA_READINESS_ANNOUNCEMENT,
      deliveryStatus,
      fcmDispatched,
      timestamp: nowIso
    });
  }

  return { results };
});


const { toPublicClinic } = require("./clinic-profile-core");

function requirePatientClinicSession(request) {
  if (!request.auth) fail("unauthenticated", "Start a patient session before loading the clinic.");
  if (!isLicenseClaimsCurrent(request.auth.token || {}, "gen-lang-client-0473210133", Date.now())) {
    fail("permission-denied", "The ClinicQueue patient session is not licensed or has expired.");
  }
}

function validClinicDocumentId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

exports.getPatientClinicProfile = onCall({ region: "asia-south1", enforceAppCheck: false }, async (request) => {
  requirePatientClinicSession(request);
  const clinicId = String(request.data?.clinicId || "").trim();
  if (!validClinicDocumentId(clinicId)) fail("invalid-argument", "Invalid clinic link.");
  const snap = await db.collection("clinics").doc(clinicId).get();
  if (!snap.exists) fail("not-found", "Clinic link not found or inactive.");
  const clinic = toPublicClinic(snap.id, snap.data());
  if (!clinic) fail("not-found", "Clinic link not found or inactive.");
  return { clinic };
});

exports.listPatientClinicProfiles = onCall({ region: "asia-south1", enforceAppCheck: false }, async (request) => {
  requirePatientClinicSession(request);
  const snap = await db.collection("clinics").where("active", "==", true).limit(100).get();
  const clinics = snap.docs.map((item) => toPublicClinic(item.id, item.data())).filter(Boolean);
  return { clinics };
});
