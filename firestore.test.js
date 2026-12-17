const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
function licensedContext(uid, extraClaims = {}) {
  return testEnv.authenticatedContext(uid, {
    clinicqueue_license: true,
    clinicqueue_project: "gen-lang-client-0473210133",
    clinicqueue_checked_at: Date.now(),
    clinicqueue_expires_at: Date.now() + 60 * 60 * 1000,
    ...extraClaims,
  });
}
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const DOCTOR_UID = "doctor_uid_1";
const RECEPTION_UID = "reception_uid_1";
const PATIENT_A_UID = "patient_a_uid";
const PATIENT_B_UID = "patient_b_uid";
const OTHER_CLINIC_STAFF_UID = "other_clinic_staff_uid";

const CLINIC_ID = "clinic_shree_sai";
const DATE_KEY = "2026-12-12";
const FUTURE_DATE_KEY = "2026-12-18";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function pastDate(msAgo = 5000) {
  return new Date(Date.now() - msAgo);
}

function validClinicPayload(ownerUid = DOCTOR_UID, overrides = {}) {
  const ts = pastDate(10000);
  return {
    ownerUid,
    staffUids: [DOCTOR_UID, RECEPTION_UID],
    doctorUids: [DOCTOR_UID],
    receptionistUids: [RECEPTION_UID],
    active: true,
    clinicName: "Shree Sai Rural Clinic",
    townOrCity: "Dharwad",
    doctorName: "Dr. Mahesh Kulkarni",
    doctorSpecialization: "General Physician",
    upiId: "shreesaiclinic@upi",
    upiPayeeName: "Shree Sai Clinic",
    minAdvanceInr: 100,
    dailyCapacity: 40,
    sundayClosed: true,
    doctorLocationStatus: "IN_TOWN",
    consultationStatus: "NOT_STARTED",
    activeOperatingDate: DATE_KEY,
    currentQueueNumber: 0,
    currentAppointmentId: "",
    extendedHoursNote: "",
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function validAppointmentPayload({
  bookedByUid = PATIENT_A_UID,
  staffUids = [DOCTOR_UID, RECEPTION_UID],
  operatingDate = DATE_KEY,
  queueNumber = 1,
  bookingRef = "CQ-8F3K9A2M",
  bookingSource = "ONLINE",
  patientName = "Ramesh Patil",
  mobileNumber = "9876543210",
  villageOrTown = "Kalghatgi",
  mobileOwnership = "PATIENT_OWN",
  paymentStatus = "PENDING",
  paymentMethod = "NONE",
  advanceAmountInr = 100,
  paidAmountInr = 0,
  arrived = false,
  overrideUsed = false,
  overrideType = "NONE",
  overrideReason = "",
  overrideByUid = "",
  idempotencyKey = "online_20261212_9876543210_ramesh",
} = {}) {
  const ts = pastDate(5000);
  return {
    clinicId: CLINIC_ID,
    bookedByUid,
    staffUids,
    operatingDate,
    queueNumber,
    bookingRef,
    bookingSource,
    patientName,
    mobileNumber,
    villageOrTown,
    mobileOwnership,
    queueStatus: "WAITING",
    paymentStatus,
    paymentMethod,
    advanceAmountInr,
    paidAmountInr,
    arrived,
    emergencyPriority: false,
    absentReturnPriority: false,
    overrideUsed,
    overrideType,
    overrideReason,
    overrideByUid,
    idempotencyKey,
    createdAt: ts,
    updatedAt: ts,
  };
}

function addAtomicBookingToBatch(
  db,
  {
    appointmentId,
    queueNumber,
    isFirstOfDay = queueNumber === 1,
    operatingDate = DATE_KEY,
    bookedByUid = PATIENT_A_UID,
    idempotencyKey,
    appointmentOverrides = {},
  }
) {
  const clinicRef = db.collection("clinics").doc(CLINIC_ID);
  const counterRef = clinicRef.collection("queueCounters").doc(operatingDate);
  const idemRef = clinicRef.collection("idempotency").doc(idempotencyKey);
  const apptRef = clinicRef.collection("appointments").doc(appointmentId);
  const batch = db.batch();
  const ts = pastDate(2000);

  if (isFirstOfDay) {
    batch.set(counterRef, {
      clinicId: CLINIC_ID,
      dateKey: operatingDate,
      lastQueueNumber: queueNumber,
      lastAppointmentId: appointmentId,
      updatedAt: ts,
    });
  } else {
    batch.update(counterRef, {
      lastQueueNumber: queueNumber,
      lastAppointmentId: appointmentId,
      updatedAt: ts,
    });
  }

  batch.set(
    apptRef,
    validAppointmentPayload({
      bookedByUid,
      operatingDate,
      queueNumber,
      idempotencyKey,
      ...appointmentOverrides,
    })
  );

  batch.set(idemRef, {
    clinicId: CLINIC_ID,
    dateKey: operatingDate,
    appointmentId,
    queueNumber,
    bookedByUid,
    createdAt: ts,
  });

  return { batch, apptRef, counterRef, idemRef };
}

async function seedClinic(overrides = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("clinics")
      .doc(CLINIC_ID)
      .set(validClinicPayload(DOCTOR_UID, overrides));
  });
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  if (testEnv) await testEnv.clearFirestore();
});

// 1. Unauthenticated access denied everywhere
test("Authenticated users without a current Licensed claim are denied Firestore access", async () => {
  await seedClinic();
  const unlicensedDb = testEnv.authenticatedContext("unlicensed_user").firestore();
  await assertFails(unlicensedDb.collection("clinics").doc(CLINIC_ID).get());

  const expiredDb = licensedContext("expired_user", {
    clinicqueue_expires_at: Date.now() - 1000,
  }).firestore();
  await assertFails(expiredDb.collection("clinics").doc(CLINIC_ID).get());

  const wrongProjectDb = licensedContext("wrong_project_user", {
    clinicqueue_project: "another-firebase-project",
  }).firestore();
  await assertFails(wrongProjectDb.collection("clinics").doc(CLINIC_ID).get());

  const boundaryDb = licensedContext("boundary_expiry_user", {
    clinicqueue_expires_at: Date.now(),
  }).firestore();
  await assertFails(boundaryDb.collection("clinics").doc(CLINIC_ID).get());
});


test("A project-scoped token without the active licence flag is denied", async () => {
  await seedClinic();
  const db = testEnv.authenticatedContext("missing_license_flag", {
    clinicqueue_project: "gen-lang-client-0473210133",
    clinicqueue_expires_at: Date.now() + 60 * 60 * 1000,
  }).firestore();
  await assertFails(db.collection("clinics").doc(CLINIC_ID).get());
});

test("Unauthenticated users are blocked from all collections", async () => {
  await seedClinic();
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("clinics").where("active", "==", true).get());
  await assertFails(unauthDb.collection("clinics").doc(CLINIC_ID).get());
  await assertFails(
    unauthDb.collection("clinics").doc(CLINIC_ID).collection("appointments").get()
  );
});

// 2. Clinic discovery query alignment & shadow field rejection
test("Clinic creation, filtered discovery succeed; unfiltered list and shadow fields fail", async () => {
  const docDb = licensedContext(DOCTOR_UID).firestore();
  await assertSucceeds(docDb.collection("clinics").doc(CLINIC_ID).set(validClinicPayload()));

  await assertFails(
    docDb.collection("clinics").doc("clinic_shadow").set({
      ...validClinicPayload(),
      isVerified: true,
    })
  );

  const patientDb = licensedContext(PATIENT_A_UID).firestore();
  await assertSucceeds(patientDb.collection("clinics").where("active", "==", true).get());
  await assertFails(patientDb.collection("clinics").get());
});

test("Clinic owner can save a valid uploaded UPI QR image; malformed or oversized images are rejected", async () => {
  await seedClinic();
  const ownerDb = licensedContext(DOCTOR_UID).firestore();
  const clinicRef = ownerDb.collection("clinics").doc(CLINIC_ID);

  await assertSucceeds(clinicRef.update({
    upiQrImageData: "data:image/jpeg;base64,ZmFrZQ==",
    updatedAt: pastDate(1000),
  }));

  await assertFails(clinicRef.update({
    upiQrImageData: "javascript:alert(1)",
    updatedAt: pastDate(900),
  }));

  await assertFails(clinicRef.update({
    upiQrImageData: "data:image/jpeg;base64," + "A".repeat(650_001),
    updatedAt: pastDate(800),
  }));
});

// 2b. Reproduce the complete Android ClinicRepository.updateClinicSettings write.
test("Clinic owner can save QR through the complete Android clinic-settings update", async () => {
  await seedClinic();
  const ownerDb = licensedContext(DOCTOR_UID).firestore();
  const clinicRef = ownerDb.collection("clinics").doc(CLINIC_ID);

  await assertSucceeds(clinicRef.update({
    clinicName: "Shree Sai Rural Clinic",
    townOrCity: "Dharwad",
    doctorName: "Dr. Mahesh Kulkarni",
    doctorSpecialization: "General Physician",
    upiId: "shreesaiclinic@upi",
    upiPayeeName: "Shree Sai Clinic",
    upiQrImageData: "data:image/jpeg;base64,ZmFrZQ==",
    minAdvanceInr: 100,
    dailyCapacity: 40,
    sundayClosed: true,
    staffUids: [DOCTOR_UID, RECEPTION_UID],
    doctorUids: [DOCTOR_UID],
    receptionistUids: [DOCTOR_UID, RECEPTION_UID],
    updatedAt: new Date(),
  }));

  const saved = await clinicRef.get();
  if (saved.data().upiQrImageData !== "data:image/jpeg;base64,ZmFrZQ==") {
    throw new Error("QR image data was not persisted by the complete settings update.");
  }
});
 
test("Clinic owner can select one of the four approved themes; invalid themes and patient changes are rejected", async () => {
  await seedClinic();
  const ownerDb = licensedContext(DOCTOR_UID).firestore();
  const patientDb = licensedContext(PATIENT_A_UID).firestore();
  const clinicRef = ownerDb.collection("clinics").doc(CLINIC_ID);

  await assertSucceeds(clinicRef.update({
    themeId: "chocolate-citrus",
    updatedAt: pastDate(700),
  }));
  await assertSucceeds(clinicRef.update({
    themeId: "modern-vibrant",
    updatedAt: pastDate(600),
  }));
  await assertSucceeds(clinicRef.update({
    themeId: "gold-navy",
    updatedAt: pastDate(500),
  }));
  await assertSucceeds(clinicRef.update({
    themeId: "teal",
    updatedAt: pastDate(400),
  }));

  await assertFails(clinicRef.update({
    themeId: "unapproved-theme",
    updatedAt: pastDate(300),
  }));
  await assertFails(patientDb.collection("clinics").doc(CLINIC_ID).update({
    themeId: "gold-navy",
    updatedAt: pastDate(200),
  }));
});


// 3. Atomic online booking transaction + unified queue counter + idempotency + no self-verification
test("Patient online booking succeeds atomically; client cannot self-verify payment or forge advance amount", async () => {
  await seedClinic();
  const patientDb = licensedContext(PATIENT_A_UID).firestore();
  const clinicRef = patientDb.collection("clinics").doc(CLINIC_ID);
  const idemKey = "online_20261212_9876543210_ramesh";

  // Missing idempotency & availability docs can be checked inside transaction
  await assertSucceeds(clinicRef.collection("idempotency").doc(idemKey).get());
  await assertSucceeds(clinicRef.collection("availability").doc(DATE_KEY).get());

  // Atomic commit succeeds
  const { batch, apptRef } = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_1",
    queueNumber: 1,
    idempotencyKey: idemKey,
  });
  await assertSucceeds(batch.commit());

  // Patient marks UPI opened (PENDING -> INITIATED): allowed
  await assertSucceeds(
    apptRef.update({
      paymentStatus: "INITIATED",
      paymentMethod: "UPI",
      updatedAt: pastDate(1000),
    })
  );

  // Patient CANNOT falsely mark payment VERIFIED
  await assertFails(
    apptRef.update({
      paymentStatus: "VERIFIED",
      paidAmountInr: 100,
      updatedAt: pastDate(500),
    })
  );

  // Patient CANNOT create an online booking pre-marked VERIFIED
  const badPay = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_bad_pay",
    queueNumber: 2,
    isFirstOfDay: false,
    idempotencyKey: "online_bad_pay",
    appointmentOverrides: { paymentStatus: "VERIFIED", paidAmountInr: 100 },
  });
  await assertFails(badPay.batch.commit());

  // Patient CANNOT forge a lower advanceAmountInr than clinic config
  const badAdv = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_bad_adv",
    queueNumber: 2,
    isFirstOfDay: false,
    idempotencyKey: "online_bad_adv",
    appointmentOverrides: { advanceAmountInr: 0 },
  });
  await assertFails(badAdv.batch.commit());
});

// 4. Transactional coupling: counter cannot be burned alone, queue numbers cannot be forged/skipped, idempotency cannot be skipped
test("Strict transactional coupling blocks standalone counter burn, forged queueNumber, and missing idempotency", async () => {
  await seedClinic();
  const patientDb = licensedContext(PATIENT_A_UID).firestore();
  const clinicRef = patientDb.collection("clinics").doc(CLINIC_ID);
  const counterRef = clinicRef.collection("queueCounters").doc(DATE_KEY);

  // Standalone counter write without creating an appointment MUST fail
  await assertFails(
    counterRef.set({
      clinicId: CLINIC_ID,
      dateKey: DATE_KEY,
      lastQueueNumber: 1,
      lastAppointmentId: "nonexistent_appt",
      updatedAt: pastDate(2000),
    })
  );

  // Appointment created with mismatched queueNumber (counter=1, appt=5) MUST fail
  const mismatchBatch = patientDb.batch();
  mismatchBatch.set(counterRef, {
    clinicId: CLINIC_ID,
    dateKey: DATE_KEY,
    lastQueueNumber: 1,
    lastAppointmentId: "appt_mismatch",
    updatedAt: pastDate(2000),
  });
  mismatchBatch.set(
    clinicRef.collection("appointments").doc("appt_mismatch"),
    validAppointmentPayload({ queueNumber: 5, idempotencyKey: "idem_mismatch" })
  );
  mismatchBatch.set(clinicRef.collection("idempotency").doc("idem_mismatch"), {
    clinicId: CLINIC_ID,
    dateKey: DATE_KEY,
    appointmentId: "appt_mismatch",
    queueNumber: 5,
    bookedByUid: PATIENT_A_UID,
    createdAt: pastDate(2000),
  });
  await assertFails(mismatchBatch.commit());

  // Appointment created WITHOUT idempotency doc MUST fail
  const noIdemBatch = patientDb.batch();
  noIdemBatch.set(counterRef, {
    clinicId: CLINIC_ID,
    dateKey: DATE_KEY,
    lastQueueNumber: 1,
    lastAppointmentId: "appt_no_idem",
    updatedAt: pastDate(2000),
  });
  noIdemBatch.set(
    clinicRef.collection("appointments").doc("appt_no_idem"),
    validAppointmentPayload({ queueNumber: 1, idempotencyKey: "missing_idem" })
  );
  await assertFails(noIdemBatch.commit());

  // Valid Q-1 succeeds, then skipping to Q-3 MUST fail
  const q1 = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_q1",
    queueNumber: 1,
    idempotencyKey: "idem_q1",
  });
  await assertSucceeds(q1.batch.commit());

  const q3Skip = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_q3_skip",
    queueNumber: 3,
    isFirstOfDay: false,
    idempotencyKey: "idem_q3_skip",
  });
  await assertFails(q3Skip.batch.commit());
});

// 5. Server-side capacity enforcement & audited walk-in override
test("Daily capacity blocks excess online bookings and un-overridden walk-ins; audited override succeeds", async () => {
  await seedClinic({ dailyCapacity: 1 });
  const patientDb = licensedContext(PATIENT_A_UID).firestore();
  const receptionDb = licensedContext(RECEPTION_UID).firestore();

  // Q-1 online booking within capacity (1) succeeds
  const q1 = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_cap_1",
    queueNumber: 1,
    idempotencyKey: "idem_cap_1",
  });
  await assertSucceeds(q1.batch.commit());

  // Q-2 online booking exceeds dailyCapacity (1) -> DENIED
  const q2Online = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_cap_2_online",
    queueNumber: 2,
    isFirstOfDay: false,
    idempotencyKey: "idem_cap_2_online",
    appointmentOverrides: { patientName: "Suresh Gowda" },
  });
  await assertFails(q2Online.batch.commit());

  // Q-2 walk-in WITHOUT override -> DENIED
  const q2WalkInNoOverride = addAtomicBookingToBatch(receptionDb, {
    appointmentId: "appt_cap_2_walkin_no_ov",
    queueNumber: 2,
    isFirstOfDay: false,
    bookedByUid: RECEPTION_UID,
    idempotencyKey: "idem_cap_2_walkin_no_ov",
    appointmentOverrides: {
      bookingSource: "WALK_IN",
      arrived: true,
      overrideUsed: false,
      overrideType: "NONE",
    },
  });
  await assertFails(q2WalkInNoOverride.batch.commit());

  // Q-2 walk-in WITH explicit audited override -> ALLOWED
  const q2WalkInOverride = addAtomicBookingToBatch(receptionDb, {
    appointmentId: "appt_cap_2_walkin_ov",
    queueNumber: 2,
    isFirstOfDay: false,
    bookedByUid: RECEPTION_UID,
    idempotencyKey: "idem_cap_2_walkin_ov",
    appointmentOverrides: {
      bookingSource: "WALK_IN",
      arrived: true,
      paymentStatus: "VERIFIED",
      paymentMethod: "CASH",
      paidAmountInr: 100,
      overrideUsed: true,
      overrideType: "WEEKDAY_CAPACITY",
      overrideReason: "Senior citizen arrived from nearby village",
      overrideByUid: RECEPTION_UID,
    },
  });
  await assertSucceeds(q2WalkInOverride.batch.commit());
});

// 6. PII Isolation: Cross-patient and Cross-clinic protection
test("PII Isolation: Patient B and other clinic staff cannot read Patient A appointment", async () => {
  await seedClinic();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const clinicRef = ctx.firestore().collection("clinics").doc(CLINIC_ID);
    await clinicRef.collection("appointments").doc("appt_1").set(validAppointmentPayload());
  });

  const patientADb = licensedContext(PATIENT_A_UID).firestore();
  const patientBDb = licensedContext(PATIENT_B_UID).firestore();
  const otherStaffDb = licensedContext(OTHER_CLINIC_STAFF_UID).firestore();
  const receptionDb = licensedContext(RECEPTION_UID).firestore();

  await assertSucceeds(
    patientADb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .where("bookedByUid", "==", PATIENT_A_UID)
      .get()
  );

  await assertSucceeds(
    receptionDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .where("staffUids", "array-contains", RECEPTION_UID)
      .get()
  );

  await assertFails(
    patientBDb.collection("clinics").doc(CLINIC_ID).collection("appointments").doc("appt_1").get()
  );
  await assertFails(
    patientBDb.collection("clinics").doc(CLINIC_ID).collection("appointments").get()
  );
  await assertFails(
    otherStaffDb.collection("clinics").doc(CLINIC_ID).collection("appointments").doc("appt_1").get()
  );
});

// 7. Receptionist walk-in, payment verification, and terminal state locking
test("Receptionist registers walk-in, verifies payment, and completed appointments cannot be deleted or reverted", async () => {
  await seedClinic();
  const receptionDb = licensedContext(RECEPTION_UID).firestore();

  const walkIn = addAtomicBookingToBatch(receptionDb, {
    appointmentId: "walkin_1",
    queueNumber: 1,
    bookedByUid: RECEPTION_UID,
    idempotencyKey: "walkin_20261212_9876543210_1",
    appointmentOverrides: {
      bookingSource: "WALK_IN",
      arrived: true,
      paymentStatus: "VERIFIED",
      paymentMethod: "CASH",
      paidAmountInr: 100,
      overrideUsed: true,
      overrideType: "WEEKDAY_CAPACITY",
      overrideReason: "Elderly village patient arrived after cutoff",
      overrideByUid: RECEPTION_UID,
    },
  });
  await assertSucceeds(walkIn.batch.commit());

  const doctorDb = licensedContext(DOCTOR_UID).firestore();
  const docApptRef = doctorDb
    .collection("clinics")
    .doc(CLINIC_ID)
    .collection("appointments")
    .doc("walkin_1");

  await assertSucceeds(
    docApptRef.update({ queueStatus: "IN_CONSULTATION", updatedAt: pastDate(1000) })
  );
  await assertSucceeds(
    docApptRef.update({ queueStatus: "COMPLETED", updatedAt: pastDate(500) })
  );

  // Completed record CANNOT be deleted (even by admin)
  await assertFails(docApptRef.delete());
  const adminDb = licensedContext("real_admin_uid", {
      email: "ezygames1234@gmail.com",
      email_verified: true,
    })
    .firestore();
  await assertFails(
    adminDb.collection("clinics").doc(CLINIC_ID).collection("appointments").doc("walkin_1").delete()
  );

  // Non-admin staff CANNOT revert COMPLETED back to WAITING
  await assertFails(
    receptionDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .doc("walkin_1")
      .update({ queueStatus: "WAITING", updatedAt: pastDate(200) })
  );
});

// 8. Doctor future availability blocks online booking on server, and real server reset restores booking
test("Doctor availability blocks online booking on server; server-side reset re-opens booking", async () => {
  await seedClinic();
  const doctorDb = licensedContext(DOCTOR_UID).firestore();
  const patientDb = licensedContext(PATIENT_A_UID).firestore();

  const availDoc = doctorDb
    .collection("clinics")
    .doc(CLINIC_ID)
    .collection("availability")
    .doc(FUTURE_DATE_KEY);

  await assertSucceeds(
    availDoc.set({
      clinicId: CLINIC_ID,
      dateKey: FUTURE_DATE_KEY,
      status: "OUT_OF_TOWN",
      returnDate: "2026-12-21",
      planGroupId: "plan_1",
      note: "Medical conference in Hubballi",
      updatedByUid: DOCTOR_UID,
      createdAt: pastDate(2000),
      updatedAt: pastDate(2000),
    })
  );

  // Online booking on OUT_OF_TOWN date MUST be rejected by server rules
  const blockedOnline = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_blocked_avail",
    queueNumber: 1,
    operatingDate: FUTURE_DATE_KEY,
    idempotencyKey: "idem_blocked_avail",
  });
  await assertFails(blockedOnline.batch.commit());

  // Patient reads availability cleanly, but cannot delete/tamper
  await assertSucceeds(
    patientDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("availability")
      .where("clinicId", "==", CLINIC_ID)
      .get()
  );
  await assertFails(
    patientDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("availability")
      .doc(FUTURE_DATE_KEY)
      .delete()
  );

  // Doctor resets availability plan on server
  await assertSucceeds(availDoc.delete());

  // Online booking on FUTURE_DATE_KEY now SUCCEEDS after server reset
  const reopenedOnline = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_reopened_avail",
    queueNumber: 1,
    operatingDate: FUTURE_DATE_KEY,
    idempotencyKey: "idem_reopened_avail",
  });
  await assertSucceeds(reopenedOnline.batch.commit());
});

// 9. Email spoofing test for bootstrapped admin
test("Unverified email cannot spoof bootstrapped admin", async () => {
  await seedClinic();
  const spoofDb = licensedContext("spoof_uid", {
      email: "ezygames1234@gmail.com",
      email_verified: false,
    })
    .firestore();

  await assertFails(
    spoofDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .update({ clinicName: "Hijacked Clinic", updatedAt: pastDate(500) })
  );

  const realAdminDb = licensedContext("real_admin_uid", {
      email: "ezygames1234@gmail.com",
      email_verified: true,
    })
    .firestore();

  await assertSucceeds(
    realAdminDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .update({ clinicName: "Shree Sai Hospital", updatedAt: pastDate(500) })
  );
});

// 10. Audit log immutability
test("Audit logs can be appended by clinic staff but never updated or deleted", async () => {
  await seedClinic();
  const receptionDb = licensedContext(RECEPTION_UID).firestore();
  const logRef = receptionDb
    .collection("clinics")
    .doc(CLINIC_ID)
    .collection("auditLogs")
    .doc("log_1");

  await assertSucceeds(
    logRef.set({
      clinicId: CLINIC_ID,
      staffUids: [DOCTOR_UID, RECEPTION_UID],
      actorUid: RECEPTION_UID,
      actorRole: "RECEPTIONIST",
      action: "OVERRIDE_WALK_IN",
      targetId: "walkin_1",
      details: "Sunday emergency override approved",
      createdAt: pastDate(1000),
    })
  );

  await assertFails(logRef.update({ details: "Tampered" }));
  await assertFails(logRef.delete());
});

// 11. Strict Role Separation: Dedicated Doctor vs Dedicated Receptionist
test("Strict role separation: doctor cannot verify payments or register walk-ins; receptionist cannot control consultation or availability", async () => {
  const OWNER_UID = "clinic_owner_uid";
  await seedClinic({
    ownerUid: OWNER_UID,
    staffUids: [OWNER_UID, DOCTOR_UID, RECEPTION_UID],
    doctorUids: [OWNER_UID, DOCTOR_UID],
    receptionistUids: [OWNER_UID, RECEPTION_UID],
  });

  const patientDb = licensedContext(PATIENT_A_UID).firestore();
  const doctorDb = licensedContext(DOCTOR_UID).firestore();
  const receptionDb = licensedContext(RECEPTION_UID).firestore();

  // Seed one online appointment Q-1
  const q1 = addAtomicBookingToBatch(patientDb, {
    appointmentId: "appt_role_1",
    queueNumber: 1,
    idempotencyKey: "idem_role_1",
    appointmentOverrides: { staffUids: [OWNER_UID, DOCTOR_UID, RECEPTION_UID] },
  });
  await assertSucceeds(q1.batch.commit());

  // Doctor-only UID CANNOT verify payment on appointment
  await assertFails(
    doctorDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .doc("appt_role_1")
      .update({
        paymentStatus: "VERIFIED",
        paymentMethod: "UPI",
        paidAmountInr: 100,
        updatedAt: pastDate(1000),
      })
  );

  // Doctor-only UID CANNOT register a WALK_IN booking
  const docWalkIn = addAtomicBookingToBatch(doctorDb, {
    appointmentId: "appt_doc_walkin",
    queueNumber: 2,
    isFirstOfDay: false,
    bookedByUid: DOCTOR_UID,
    idempotencyKey: "idem_doc_walkin",
    appointmentOverrides: {
      staffUids: [OWNER_UID, DOCTOR_UID, RECEPTION_UID],
      bookingSource: "WALK_IN",
      arrived: true,
    },
  });
  await assertFails(docWalkIn.batch.commit());

  // Receptionist-only UID CANNOT change clinic consultationStatus or availability
  await assertFails(
    receptionDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .update({ consultationStatus: "IN_PROGRESS", updatedAt: pastDate(1000) })
  );
  await assertFails(
    receptionDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("availability")
      .doc(FUTURE_DATE_KEY)
      .set({
        clinicId: CLINIC_ID,
        dateKey: FUTURE_DATE_KEY,
        status: "ON_LEAVE",
        returnDate: "",
        planGroupId: "p1",
        note: "Unauthorized",
        updatedByUid: RECEPTION_UID,
        createdAt: pastDate(1000),
        updatedAt: pastDate(1000),
      })
  );

  // Receptionist-only UID CANNOT start or complete consultation on appointment
  await assertFails(
    receptionDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .doc("appt_role_1")
      .update({ queueStatus: "IN_CONSULTATION", updatedAt: pastDate(1000) })
  );
  await assertFails(
    receptionDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .doc("appt_role_1")
      .update({ queueStatus: "COMPLETED", updatedAt: pastDate(1000) })
  );

  // Receptionist CAN verify payment and arrival
  await assertSucceeds(
    receptionDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .doc("appt_role_1")
      .update({
        arrived: true,
        paymentStatus: "VERIFIED",
        paymentMethod: "UPI",
        paidAmountInr: 100,
        updatedAt: pastDate(800),
      })
  );

  // Doctor CAN start and complete consultation
  await assertSucceeds(
    doctorDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .doc("appt_role_1")
      .update({ queueStatus: "IN_CONSULTATION", updatedAt: pastDate(600) })
  );
  await assertSucceeds(
    doctorDb
      .collection("clinics")
      .doc(CLINIC_ID)
      .collection("appointments")
      .doc("appt_role_1")
      .update({ queueStatus: "COMPLETED", updatedAt: pastDate(400) })
  );
});

// 12. Real Concurrent Transactional Bookings + Concurrent Duplicate Confirmations
test("Concurrent transactional bookings allocate unique Q-1..Q-5; duplicate parallel confirmations reuse single Q-N", async () => {
  await seedClinic();

  async function runTransactionalBooking(uid, patientName, mobile, idemKey) {
    const db = licensedContext(uid).firestore();
    const clinicRef = db.collection("clinics").doc(CLINIC_ID);
    const counterRef = clinicRef.collection("queueCounters").doc(DATE_KEY);
    const idemRef = clinicRef.collection("idempotency").doc(idemKey);
    const apptsCol = clinicRef.collection("appointments");

    for (let attempt = 1; attempt <= 8; attempt++) {
      try {
        return await db.runTransaction(async (tx) => {
          const clinicSnap = await tx.get(clinicRef);
          const clinic = clinicSnap.data();

          const idemSnap = await tx.get(idemRef);
          if (idemSnap.exists) {
            return {
              appointmentId: idemSnap.data().appointmentId,
              queueNumber: idemSnap.data().queueNumber,
              reused: true,
            };
          }

          const counterSnap = await tx.get(counterRef);
          const nextQ = counterSnap.exists ? counterSnap.data().lastQueueNumber + 1 : 1;
          const newApptRef = apptsCol.doc();
          const ts = pastDate(1000);

          if (counterSnap.exists) {
            tx.update(counterRef, {
              lastQueueNumber: nextQ,
              lastAppointmentId: newApptRef.id,
              updatedAt: ts,
            });
          } else {
            tx.set(counterRef, {
              clinicId: CLINIC_ID,
              dateKey: DATE_KEY,
              lastQueueNumber: 1,
              lastAppointmentId: newApptRef.id,
              updatedAt: ts,
            });
          }

          tx.set(
            newApptRef,
            validAppointmentPayload({
              bookedByUid: uid,
              queueNumber: nextQ,
              patientName,
              mobileNumber: mobile,
              idempotencyKey: idemKey,
              staffUids: clinic.staffUids,
            })
          );

          tx.set(idemRef, {
            clinicId: CLINIC_ID,
            dateKey: DATE_KEY,
            appointmentId: newApptRef.id,
            queueNumber: nextQ,
            bookedByUid: uid,
            createdAt: ts,
          });

          return { appointmentId: newApptRef.id, queueNumber: nextQ, reused: false };
        });
      } catch (err) {
        const code = err && err.code;
        if (attempt < 8 && (code === "aborted" || code === "permission-denied" || code === "failed-precondition")) {
          await new Promise((r) => setTimeout(r, 30 * attempt + Math.floor(Math.random() * 40)));
          continue;
        }
        throw err;
      }
    }
    throw new Error("Exceeded concurrency retries");
  }

  // A) 5 concurrent distinct patients booking at the exact same instant
  const concurrentDistinct = await Promise.all([
    runTransactionalBooking("pat_1", "Anita Desai", "9876543211", "idem_conc_1"),
    runTransactionalBooking("pat_2", "Basavaraj K", "9876543212", "idem_conc_2"),
    runTransactionalBooking("pat_3", "Chaitra Rao", "9876543213", "idem_conc_3"),
    runTransactionalBooking("pat_4", "Deepak Nair", "9876543214", "idem_conc_4"),
    runTransactionalBooking("pat_5", "Eshwar Gowda", "9876543215", "idem_conc_5"),
  ]);

  const issuedNumbers = concurrentDistinct.map((r) => r.queueNumber).sort((a, b) => a - b);
  if (JSON.stringify(issuedNumbers) !== JSON.stringify([1, 2, 3, 4, 5])) {
    throw new Error(`Expected strictly unique [1,2,3,4,5], got ${JSON.stringify(issuedNumbers)}`);
  }

  // B) 4 parallel duplicate taps sharing the exact same idempotency key
  const duplicateCalls = await Promise.all([
    runTransactionalBooking(PATIENT_A_UID, "Ramesh Patil", "9876543210", "idem_dup_race"),
    runTransactionalBooking(PATIENT_A_UID, "Ramesh Patil", "9876543210", "idem_dup_race"),
    runTransactionalBooking(PATIENT_A_UID, "Ramesh Patil", "9876543210", "idem_dup_race"),
    runTransactionalBooking(PATIENT_A_UID, "Ramesh Patil", "9876543210", "idem_dup_race"),
  ]);

  const uniqueApptIds = new Set(duplicateCalls.map((r) => r.appointmentId));
  const uniqueQueues = new Set(duplicateCalls.map((r) => r.queueNumber));
  if (uniqueApptIds.size !== 1 || uniqueQueues.size !== 1 || [...uniqueQueues][0] !== 6) {
    throw new Error(`Duplicate race created multiple tokens: ${JSON.stringify(duplicateCalls)}`);
  }
  const createdCount = duplicateCalls.filter((r) => !r.reused).length;
  if (createdCount !== 1) {
    throw new Error(`Expected exactly 1 new creation and 3 reuses, got createdCount=${createdCount}`);
  }
});


test("Legacy clinic missing a required date field can save QR without weakening populated-field validation", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const legacy = validClinicPayload();
    delete legacy.activeOperatingDate;
    await ctx.firestore().collection("clinics").doc(CLINIC_ID).set(legacy);
  });
  const ownerDb = licensedContext(DOCTOR_UID).firestore();
  const clinicRef = ownerDb.collection("clinics").doc(CLINIC_ID);

  await assertSucceeds(clinicRef.update({
    upiQrImageData: "data:image/jpeg;base64,ZmFrZQ==",
    updatedAt: pastDate(1000),
  }));

  await seedClinic();
  const currentClinicRef = ownerDb.collection("clinics").doc(CLINIC_ID);
  await assertFails(currentClinicRef.update({
    activeOperatingDate: null,
    updatedAt: pastDate(900),
  }));
});

// 13. Multi-doctor profile management, UID linking, and strict Doctor A vs Doctor B appointment isolation
test("Multi-doctor isolation: Doctor A cannot update Doctor B appointments or availability; Admin can manage profiles without deleting history", async () => {
  const OWNER_UID = "owner_uid_multi";
  const DOC_A_UID = "doc_a_uid";
  const DOC_B_UID = "doc_b_uid";
  await seedClinic({
    ownerUid: OWNER_UID,
    staffUids: [OWNER_UID, DOC_A_UID, DOC_B_UID, RECEPTION_UID],
    doctorUids: [OWNER_UID, DOC_A_UID, DOC_B_UID],
    receptionistUids: [OWNER_UID, RECEPTION_UID],
  });

  const ownerDb = licensedContext(OWNER_UID).firestore();
  const docADb = licensedContext(DOC_A_UID).firestore();
  const docBDb = licensedContext(DOC_B_UID).firestore();
  const patientDb = licensedContext(PATIENT_A_UID).firestore();

  const clinicRefOwner = ownerDb.collection("clinics").doc(CLINIC_ID);
  await assertSucceeds(
    clinicRefOwner.collection("doctors").doc("DR001").set({
      clinicId: CLINIC_ID,
      doctorId: "DR001",
      uid: DOC_A_UID,
      email: "dra@clinic.test",
      name: "Dr. Asha Verma",
      designation: "Senior Physician",
      specialization: "General Medicine",
      qualification: "MBBS, MD",
      contactNumber: "9876500001",
      photoImageData: "",
      description: "General physician",
      active: true,
      workingDays: [1, 2, 3, 4, 5, 6],
      startTime: "09:00",
      endTime: "17:00",
      currentLocationStatus: "IN_CLINIC",
      consultationStatus: "NOT_STARTED",
      activeOperatingDate: DATE_KEY,
      currentQueueNumber: 0,
      currentAppointmentId: "",
      extendedHoursNote: "",
      createdAt: pastDate(4000),
      updatedAt: pastDate(4000),
    })
  );
  await assertSucceeds(
    clinicRefOwner.collection("doctors").doc("DR002").set({
      clinicId: CLINIC_ID,
      doctorId: "DR002",
      uid: DOC_B_UID,
      email: "drb@clinic.test",
      name: "Dr. Kiran Kulkarni",
      designation: "Pediatrician",
      specialization: "Pediatrics",
      qualification: "MBBS, DCH",
      contactNumber: "9876500002",
      photoImageData: "",
      description: "Child specialist",
      active: true,
      workingDays: [1, 2, 3, 4, 5, 6],
      startTime: "10:00",
      endTime: "18:00",
      currentLocationStatus: "IN_CLINIC",
      consultationStatus: "NOT_STARTED",
      activeOperatingDate: DATE_KEY,
      currentQueueNumber: 0,
      currentAppointmentId: "",
      extendedHoursNote: "",
      createdAt: pastDate(4000),
      updatedAt: pastDate(4000),
    })
  );

  // Hard delete of doctor profile is forbidden
  await assertFails(clinicRefOwner.collection("doctors").doc("DR001").delete());

  // Seed Doctor B appointment
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("clinics").doc(CLINIC_ID).collection("appointments").doc("appt_drb").set({
      ...validAppointmentPayload({
        staffUids: [OWNER_UID, DOC_A_UID, DOC_B_UID, RECEPTION_UID],
        queueNumber: 1,
        idempotencyKey: "idem_drb_1",
      }),
      doctorId: "DR002",
      doctorName: "Dr. Kiran Kulkarni",
      doctorSpecialization: "Pediatrics",
      doctorUid: DOC_B_UID,
      queueLabel: "D-DR002-001",
    });
  });

  // Doctor A CANNOT mutate Doctor B's appointment
  await assertFails(
    docADb.collection("clinics").doc(CLINIC_ID).collection("appointments").doc("appt_drb").update({
      queueStatus: "IN_CONSULTATION",
      updatedAt: pastDate(500),
    })
  );

  // Doctor B CAN mutate Doctor B's own appointment
  await assertSucceeds(
    docBDb.collection("clinics").doc(CLINIC_ID).collection("appointments").doc("appt_drb").update({
      queueStatus: "IN_CONSULTATION",
      updatedAt: pastDate(500),
    })
  );

  // Doctor A CANNOT overwrite Doctor B's availability
  await assertFails(
    docADb.collection("clinics").doc(CLINIC_ID).collection("doctorAvailability").doc(`DR002__${FUTURE_DATE_KEY}`).set({
      clinicId: CLINIC_ID,
      doctorId: "DR002",
      dateKey: FUTURE_DATE_KEY,
      status: "ON_LEAVE",
      returnDate: "",
      planGroupId: "p1",
      note: "Sabotage",
      updatedByUid: DOC_A_UID,
      createdAt: pastDate(1000),
      updatedAt: pastDate(1000),
    })
  );

  // Doctor B CAN set own per-doctor availability
  await assertSucceeds(
    docBDb.collection("clinics").doc(CLINIC_ID).collection("doctorAvailability").doc(`DR002__${FUTURE_DATE_KEY}`).set({
      clinicId: CLINIC_ID,
      doctorId: "DR002",
      dateKey: FUTURE_DATE_KEY,
      status: "OUT_OF_TOWN",
      returnDate: "2026-12-21",
      planGroupId: "p2",
      note: "Workshop",
      updatedByUid: DOC_B_UID,
      createdAt: pastDate(1000),
      updatedAt: pastDate(1000),
    })
  );

  // Patient can read active doctors list
  await assertSucceeds(
    patientDb.collection("clinics").doc(CLINIC_ID).collection("doctors").where("active", "==", true).get()
  );
});

// 14. Receptionist directory and Refund / Reversal payment reconciliation
test("Receptionist directory management and payment REFUNDED/REVERSED reconciliation succeed cleanly", async () => {
  const OWNER_UID = "owner_uid_rec";
  await seedClinic({
    ownerUid: OWNER_UID,
    staffUids: [OWNER_UID, DOCTOR_UID, RECEPTION_UID],
    doctorUids: [OWNER_UID, DOCTOR_UID],
    receptionistUids: [OWNER_UID, RECEPTION_UID],
  });

  const ownerDb = licensedContext(OWNER_UID).firestore();
  const receptionDb = licensedContext(RECEPTION_UID).firestore();

  const recRef = ownerDb.collection("clinics").doc(CLINIC_ID).collection("receptionists").doc("REC001");
  await assertSucceeds(recRef.set({
    clinicId: CLINIC_ID,
    receptionistId: "REC001",
    uid: RECEPTION_UID,
    name: "Kavita Joshi",
    email: "kavita@clinic.test",
    contactNumber: "9876500099",
    active: true,
    createdAt: pastDate(2000),
    updatedAt: pastDate(2000),
  }));
  await assertFails(recRef.delete());

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("clinics").doc(CLINIC_ID).collection("appointments").doc("appt_refund").set({
      ...validAppointmentPayload({
        staffUids: [OWNER_UID, DOCTOR_UID, RECEPTION_UID],
        paymentStatus: "VERIFIED",
        paymentMethod: "UPI",
        paidAmountInr: 200,
      }),
      queueStatus: "COMPLETED",
    });
  });

  await assertSucceeds(
    receptionDb.collection("clinics").doc(CLINIC_ID).collection("appointments").doc("appt_refund").update({
      paymentStatus: "REFUNDED",
      refundedAmountInr: 200,
      paymentReference: "REF-UPI-9981",
      paymentUpdatedByUid: RECEPTION_UID,
      paymentUpdatedAt: pastDate(400),
      updatedAt: pastDate(400),
    })
  );

  // Full Phase 1 clinic profile update (logo, contact, hours, working days, clinic info)
  await assertSucceeds(
    ownerDb.collection("clinics").doc(CLINIC_ID).update({
      clinicName: "Nirmala Heart & Child Care",
      townOrCity: "Vijayapura",
      logoImageData: "data:image/jpeg;base64,ZmFrZUxvZ28=",
      address: "Station Road, Near Gol Gumbaz, Vijayapura",
      contactNumber: "9845012345",
      whatsappNumber: "9845012345",
      email: "care@nirmalaclinic.in",
      workingDays: [1, 2, 3, 4, 5, 6],
      workingHours: "09:00 AM - 08:00 PM",
      clinicInfo: "Multi-specialty outpatient clinic.",
      setupCompleted: true,
      updatedAt: pastDate(300),
    })
  );
});

// 15. Multi-clinic Drive metadata, outreach campaigns, patientDirectory, patientTokens, and removed doctor hiding
test("Drive isolation fields, campaigns, patientDirectory, patientTokens, and removed doctor hiding enforce strict access", async () => {
  await seedClinic();
  const ownerDb = licensedContext(DOCTOR_UID).firestore();
  const patientADb = licensedContext(PATIENT_A_UID).firestore();
  const patientBDb = licensedContext(PATIENT_B_UID).firestore();

  // Owner updates Drive and outreach settings
  await assertSucceeds(
    ownerDb.collection("clinics").doc(CLINIC_ID).update({
      driveConnected: true,
      driveAccountEmail: "clinic1@gmail.com",
      driveFolderName: "ClinicQueue – Shree Sai Rural Clinic",
      autoBackupEnabled: true,
      whatsappEnabled: false,
      whatsappApiKey: "",
      voiceAlertsEnabled: true,
      updatedAt: pastDate(200),
    })
  );

  // Patient cannot update Drive settings
  await assertFails(
    patientADb.collection("clinics").doc(CLINIC_ID).update({
      driveConnected: false,
      updatedAt: pastDate(100),
    })
  );

  // Removed doctors are blocked from patient reads
  await assertSucceeds(
    ownerDb.collection("clinics").doc(CLINIC_ID).collection("doctors").doc("doc_removed_test").set({
      clinicId: CLINIC_ID,
      doctorId: "DR002",
      name: "Dr. Archived",
      specialization: "General",
      active: false,
      isRemoved: true,
      removedAt: DATE_KEY,
      workingDays: [1, 2, 3],
      startTime: "09:00",
      endTime: "17:00",
      createdAt: pastDate(1000),
      updatedAt: pastDate(500),
    })
  );
  await assertFails(
    patientADb.collection("clinics").doc(CLINIC_ID).collection("doctors").doc("doc_removed_test").get()
  );

  // Campaigns & patientDirectory restricted to clinic staff
  await assertSucceeds(
    ownerDb.collection("clinics").doc(CLINIC_ID).collection("campaigns").doc("camp_1").set({
      clinicId: CLINIC_ID,
      campaignType: "HEALTH_CAMP",
      title: "Eye Screening Camp",
      messageText: "Free checkup this Sunday at 10 AM.",
      status: "SENT",
      sentAt: DATE_KEY,
      createdAt: pastDate(200),
    })
  );
  await assertFails(
    patientADb.collection("clinics").doc(CLINIC_ID).collection("campaigns").doc("camp_1").get()
  );

  await assertSucceeds(
    ownerDb.collection("clinics").doc(CLINIC_ID).collection("patientDirectory").doc("pat_9876543210").set({
      clinicId: CLINIC_ID,
      patientId: "PAT-3210",
      name: "Ramesh Patil",
      mobileNumber: "9876543210",
      village: "Kalghatgi",
      updatedAt: pastDate(200),
    })
  );
  await assertFails(
    patientADb.collection("clinics").doc(CLINIC_ID).collection("patientDirectory").get()
  );

  // Patient A can register own FCM token, cannot read/write Patient B's token
  await assertSucceeds(
    patientADb.collection("clinics").doc(CLINIC_ID).collection("patientTokens").doc(PATIENT_A_UID).set({
      clinicId: CLINIC_ID,
      uid: PATIENT_A_UID,
      fcmToken: "fcm_sample_token_patient_a_1234567890",
      notificationsPermitted: true,
      platform: "ANDROID",
      updatedAt: pastDate(150),
    })
  );
  await assertFails(
    patientBDb.collection("clinics").doc(CLINIC_ID).collection("patientTokens").doc(PATIENT_A_UID).get()
  );
  await assertFails(
    patientBDb.collection("clinics").doc(CLINIC_ID).collection("patientTokens").doc(PATIENT_A_UID).set({
      clinicId: CLINIC_ID,
      uid: PATIENT_A_UID,
      fcmToken: "hijacked_token_1234567890",
      notificationsPermitted: true,
      updatedAt: pastDate(100),
    })
  );
});
