import test from "node:test";
import assert from "node:assert/strict";
import worker, { resetMasterLicenseCacheForTest } from "../src/index.js";
import { ClinicQueueRoom } from "../src/clinic-queue-room.js";
import { D1OutboxConsumer } from "../src/d1-outbox-consumer.js";
import { D1SqliteAdapter, applyMigrationsToD1, createDoCtxHarness } from "./helpers/sqlite-harness.js";

function createMasterLicenseFetch({ valid = true, status = "ACTIVE", projectId = "gen-lang-client-0473210133" } = {}) {
  return async () =>
    new Response(
      JSON.stringify({
        valid,
        status,
        licenseType: "TRIAL",
        projectId,
        expiresAt: Date.now() + 86_400_000
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
}

function createRoomNamespace(d1, { jwtSecret }) {
  const rooms = new Map();
  const consumer = new D1OutboxConsumer(d1);
  return {
    idFromName(name) {
      return name;
    },
    get(id) {
      if (!rooms.has(id)) {
        const harness = createDoCtxHarness();
        rooms.set(id, new ClinicQueueRoom(harness.ctx, { DB: d1, OUTBOX_CONSUMER: consumer, SESSION_JWT_SECRET: jwtSecret }));
      }
      return rooms.get(id);
    },
    evict(id) {
      rooms.delete(id);
    }
  };
}

async function req(env, path, { method = "GET", token = "", body = null } = {}) {
  const headers = { "CF-Connecting-IP": "198.51.100.77" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers["Content-Type"] = "application/json";
  const request = new Request(`https://worker.example.com${path}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const response = await worker.fetch(request, env);
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

test("Worker parity routes: clinic CRUD, staff management, PII scrubbing, consultation lifecycle, payments, daily close, and DO eviction recovery", async () => {
  resetMasterLicenseCacheForTest();
  const d1 = new D1SqliteAdapter(":memory:");
  applyMigrationsToD1(d1);
  const jwtSecret = "mock_super_secure_jwt_secret_32_bytes_long_here";
  const roomNamespace = createRoomNamespace(d1, { jwtSecret });

  const env = {
    DB: d1,
    CLINIC_QUEUE_ROOM: roomNamespace,
    MASTER_LICENSE_API_URL: "https://clinicqueue-license-api.billionscapital369.workers.dev",
    CLINIC_PROJECT_ID: "gen-lang-client-0473210133",
    ALLOWED_ORIGINS: "https://clinicqueue.example.com",
    SESSION_JWT_SECRET: jwtSecret,
    GOOGLE_CLIENT_ID: "mock-google-client-id.apps.googleusercontent.com",
    __TEST_FETCH_IMPL: createMasterLicenseFetch()
  };

  // Register & log in Owner + Patient
  await req(env, "/v1/auth/register", {
    method: "POST",
    body: { email: "owner@clinic.test", password: "OwnerPassword123!" }
  });
  const ownerLogin = await req(env, "/v1/auth/login", {
    method: "POST",
    body: { email: "owner@clinic.test", password: "OwnerPassword123!" }
  });
  const ownerToken = ownerLogin.data.accessToken;

  await req(env, "/v1/auth/register", {
    method: "POST",
    body: { email: "patient@clinic.test", password: "PatientPassword123!" }
  });
  const patientLogin = await req(env, "/v1/auth/login", {
    method: "POST",
    body: { email: "patient@clinic.test", password: "PatientPassword123!" }
  });
  const patientToken = patientLogin.data.accessToken;

  // 1. Owner creates a clinic
  const createRes = await req(env, "/v1/clinics", {
    method: "POST",
    token: ownerToken,
    body: {
      clinicId: "clinic-parity",
      clinicName: "Parity Health",
      townOrCity: "Dharwad",
      doctorName: "Dr. Meera",
      doctorSpecialization: "General Medicine",
      upiId: "parity@upi",
      upiPayeeName: "Parity Health",
      dailyCapacity: 30,
      minAdvanceInr: 150,
      whatsappApiKey: "SECRET_WA_KEY_DO_NOT_LEAK"
    }
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.data.clinicId, "clinic-parity");

  // 2. Owner updates clinic & outreach settings
  const patchRes = await req(env, "/v1/clinics/clinic-parity", {
    method: "PATCH",
    token: ownerToken,
    body: {
      clinicName: "Parity Health Updated",
      whatsappApiKey: "SECRET_WA_KEY_DO_NOT_LEAK",
      logoImageData: "data:image/png;base64,LOGO"
    }
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.data.clinic.clinic_name, "Parity Health Updated");

  // 3. Add 2nd doctor, receptionist, availability plan
  const addDocRes = await req(env, "/v1/clinics/clinic-parity/doctors", {
    method: "POST",
    token: ownerToken,
    body: { name: "Dr. Rao", specialization: "Pediatrics", workingDays: [1, 2, 3, 4, 5, 6] }
  });
  assert.equal(addDocRes.status, 201);
  const secondDoctorId = addDocRes.data.doctor.doctorId;
  assert.equal(secondDoctorId, "DR002");

  const addRecRes = await req(env, "/v1/clinics/clinic-parity/receptionists", {
    method: "POST",
    token: ownerToken,
    body: { name: "Sita Desk", email: "sita@clinic.test" }
  });
  assert.equal(addRecRes.status, 201);
  const recId = addRecRes.data.receptionist.receptionist_id;
  assert.equal(recId, "REC001");

  const availPut = await req(env, "/v1/clinics/clinic-parity/doctors/DR002/availability", {
    method: "PUT",
    token: ownerToken,
    body: { dates: ["2026-12-26"], status: "ON_LEAVE", note: "Workshop" }
  });
  assert.equal(availPut.status, 200);

  // 4. Patient books online -> can see own booking & initiate UPI, but /state hides clinic staff secrets/PII!
  const opDate = "2026-12-18";
  const bookRes = await req(env, "/v1/bookings/online", {
    method: "POST",
    token: patientToken,
    body: {
      clinicId: "clinic-parity",
      doctorId: "DR001",
      patientName: "Asha Patient",
      mobileNumber: "9876543210",
      villageOrTown: "Hubli",
      operatingDate: opDate,
      requestId: "req_parity_online_01"
    }
  });
  assert.equal(bookRes.status, 201);
  const apptId = bookRes.data.booking.appointmentId;
  assert.equal(bookRes.data.booking.queueNumber, 1);

  const patientState = await req(env, `/v1/clinics/clinic-parity/state?operatingDate=${opDate}`, {
    token: patientToken
  });
  assert.equal(patientState.status, 200);
  assert.equal(patientState.data.membership.isStaff, false);
  assert.equal(patientState.data.staffAppointments.length, 0);
  assert.equal(patientState.data.patientDirectory.length, 0);
  assert.equal(patientState.data.clinic.whatsapp_api_key, undefined);
  assert.equal(patientState.data.myAppointments.length, 1);

  const mineRes = await req(env, "/v1/appointments/mine", { token: patientToken });
  assert.equal(mineRes.status, 200);
  assert.equal(mineRes.data.appointments.length, 1);

  const upiRes = await req(env, "/v1/appointments/mark-upi-initiated", {
    method: "POST",
    token: patientToken,
    body: { clinicId: "clinic-parity", appointmentId: apptId }
  });
  assert.equal(upiRes.status, 200);
  assert.equal(upiRes.data.appointment.paymentStatus, "INITIATED");

  // 5. Patient CANNOT delete doctor or start consultation (403)
  const forbiddenDel = await req(env, `/v1/clinics/clinic-parity/doctors/${secondDoctorId}`, {
    method: "DELETE",
    token: patientToken
  });
  assert.equal(forbiddenDel.status, 403);

  // 6. Doctor with active appointment CANNOT be deleted (409)
  const activeDocDel = await req(env, "/v1/clinics/clinic-parity/doctors/DR001", {
    method: "DELETE",
    token: ownerToken
  });
  assert.equal(activeDocDel.status, 409);

  // 7. Evict DO isolate cleanly & trigger consultation lifecycle, payment verification, voice alerts, campaigns & daily close!
  roomNamespace.evict("clinic-parity");

  const startRes = await req(env, "/v1/queue/start-consultation", {
    method: "POST",
    token: ownerToken,
    body: { clinicId: "clinic-parity", appointmentId: apptId, doctorId: "DR001" }
  });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.consultation.queueNumber, 1);

  const verifyPayRes = await req(env, "/v1/appointments/verify-payment", {
    method: "POST",
    token: ownerToken,
    body: {
      clinicId: "clinic-parity",
      appointmentId: apptId,
      markArrived: true,
      paymentStatus: "VERIFIED",
      paymentMethod: "UPI",
      paidAmountInr: 150,
      paymentReference: "UTR998877"
    }
  });
  assert.equal(verifyPayRes.status, 200);
  assert.equal(verifyPayRes.data.appointment.paidAmountInr, 150);

  const completeRes = await req(env, "/v1/queue/complete-consultation", {
    method: "POST",
    token: ownerToken,
    body: { clinicId: "clinic-parity", appointmentId: apptId, doctorId: "DR001" }
  });
  assert.equal(completeRes.status, 200);

  const pauseRes = await req(env, "/v1/queue/session-state", {
    method: "POST",
    token: ownerToken,
    body: {
      clinicId: "clinic-parity",
      doctorId: "DR001",
      consultationStatus: "FINISHED",
      operatingDate: opDate,
      extendedNote: "All seen"
    }
  });
  assert.equal(pauseRes.status, 200);

  const locRes = await req(env, "/v1/clinics/clinic-parity/doctors/DR001/location", {
    method: "PATCH",
    token: ownerToken,
    body: { locationStatus: "IN_CLINIC" }
  });
  assert.equal(locRes.status, 200);

  const voiceRes = await req(env, "/v1/clinics/clinic-parity/voice-alerts", {
    method: "POST",
    token: ownerToken,
    body: {
      alerts: [
        {
          appointmentId: apptId,
          doctorId: "DR001",
          patientName: "Asha Patient",
          queueNumber: 1,
          queueLabel: "D-DR001-001",
          queuePosition: 1,
          announcementText: "Token 1 please enter chamber"
        }
      ]
    }
  });
  assert.equal(voiceRes.status, 201);
  assert.equal(voiceRes.data.dispatched, 1);

  const restorePts = await req(env, "/v1/clinics/clinic-parity/patients/restore", {
    method: "POST",
    token: ownerToken,
    body: {
      patients: [{ patientId: "pt-1", name: "Asha Patient", mobileNumber: "9876543210", village: "Hubli" }]
    }
  });
  assert.equal(restorePts.status, 200);
  assert.equal(restorePts.data.restored, 1);

  const campRes = await req(env, "/v1/clinics/clinic-parity/campaigns", {
    method: "POST",
    token: ownerToken,
    body: { title: "Followup", messageText: "Clinic open tomorrow", recipientCount: 1 }
  });
  assert.equal(campRes.status, 201);

  const closeRes = await req(env, "/v1/daily-close", {
    method: "POST",
    token: ownerToken,
    body: { clinicId: "clinic-parity", operatingDate: opDate }
  });
  assert.equal(closeRes.status, 200);
  assert.equal(closeRes.data.closure.net_verified_inr, 150);

  // 8. Owner sees full staff state; expired/revoked Master Licence fails closed (403)
  const ownerState = await req(env, `/v1/clinics/clinic-parity/state?operatingDate=${opDate}`, {
    token: ownerToken
  });
  assert.equal(ownerState.status, 200);
  assert.equal(ownerState.data.membership.isOwner, true);
  assert.equal(ownerState.data.staffAppointments.length, 1);
  assert.equal(ownerState.data.patientDirectory.length, 1);
  assert.equal(ownerState.data.campaigns.length, 1);
  assert.equal(ownerState.data.voiceAlertLogs.length, 1);
  assert.equal(ownerState.data.dailyClosures.length, 1);

  // Delete DR002 (no active appointments)
  const delDoc2 = await req(env, `/v1/clinics/clinic-parity/doctors/${secondDoctorId}`, {
    method: "DELETE",
    token: ownerToken
  });
  assert.equal(delDoc2.status, 200);

  // Fail-closed licence test
  resetMasterLicenseCacheForTest();
  const blockedRes = await req(
    { ...env, __TEST_FETCH_IMPL: createMasterLicenseFetch({ valid: false, status: "PAUSED" }) },
    "/v1/clinics"
  );
  assert.equal(blockedRes.status, 403);
  assert.equal(blockedRes.data.error, "LICENSE_PAUSED");
});
