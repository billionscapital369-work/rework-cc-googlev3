/**
 * ClinicQueue — Cloudflare Worker API & Live Queue Router
 *
 * Unified edge entry point providing:
 *   - Export of ClinicQueueRoom Durable Object class
 *   - First-party authentication & JWT session management (PBKDF2-SHA256, token rotation, OIDC account claims, staff invitations)
 *   - Master Licence verification against clinicqueue-license-api ({ projectId } contract)
 *   - D1 SQLite directory & appointment queries with tenant/clinic membership checks
 *   - Durable Object routing for live queue manipulation (online/walk-in booking, reassignments, call-next)
 *   - Authenticated hibernated WebSocket upgrade routing for real-time queue synchronization
 *   - Strict fail-closed CORS, PII-scrubbed public responses, and zero default secrets or demo/mock fallback
 */

import { ClinicQueueRoom } from "./clinic-queue-room.js";
import { AuthService } from "./auth/auth-service.js";
import { assertSecureJwtSecret, verifyAccessToken } from "./auth/token-manager.js";
import { closeDailyRegister } from "./d1-outbox-consumer.js";
import { parseAllowedOrigins } from "./config-guard.js";
import { fetchAndVerifyMasterLicense } from "./license-client.js";

export { ClinicQueueRoom };

const MASTER_LICENSE_CACHE_TTL_MS = 5_000;
let cachedMasterLicenseKey = "";
let cachedMasterLicense = null;
let cachedMasterLicenseUntil = 0;

export function resetMasterLicenseCacheForTest() {
  cachedMasterLicenseKey = "";
  cachedMasterLicense = null;
  cachedMasterLicenseUntil = 0;
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers
    }
  });
}

function resolveCors(request, env) {
  const origin = request.headers.get("Origin");
  const baseHeaders = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400"
  };

  if (!origin) {
    return { allowed: true, headers: baseHeaders };
  }

  let allowedOrigins = [];
  try {
    allowedOrigins = parseAllowedOrigins(env?.ALLOWED_ORIGINS, {
      allowLocalhost: env?.ALLOW_DEV_LOCALHOST_ORIGINS === "true"
    });
  } catch {
    return { allowed: false, headers: baseHeaders };
  }

  if (!allowedOrigins.includes(origin)) {
    return { allowed: false, headers: baseHeaders };
  }

  return {
    allowed: true,
    headers: {
      ...baseHeaders,
      "Access-Control-Allow-Origin": origin
    }
  };
}

async function verifyMasterLicense(env, { bypassCache = false } = {}) {
  const now = Date.now();
  const usingCustomFetch = typeof env?.__TEST_FETCH_IMPL === "function";
  const cacheKey = `${env?.CLINIC_PROJECT_ID || ""}|${env?.MASTER_LICENSE_API_URL || ""}`;

  if (
    !bypassCache &&
    !usingCustomFetch &&
    cachedMasterLicense &&
    cachedMasterLicenseKey === cacheKey &&
    cachedMasterLicenseUntil > now
  ) {
    return cachedMasterLicense;
  }

  try {
    const result = await fetchAndVerifyMasterLicense(env, {
      fetchImpl: env?.__TEST_FETCH_IMPL || globalThis.fetch,
      nowMs: now
    });
    if (!usingCustomFetch) {
      cachedMasterLicenseKey = cacheKey;
      cachedMasterLicense = result;
      cachedMasterLicenseUntil = now + MASTER_LICENSE_CACHE_TTL_MS;
    }
    return result;
  } catch (err) {
    cachedMasterLicenseKey = "";
    cachedMasterLicense = null;
    cachedMasterLicenseUntil = 0;
    throw err;
  }
}

function requireJwtSecret(env) {
  return assertSecureJwtSecret(env?.SESSION_JWT_SECRET);
}

function initAuthService(env) {
  const jwtSecret = requireJwtSecret(env);
  return new AuthService(env.DB, jwtSecret, {
    googleClientId: env?.GOOGLE_CLIENT_ID || "",
    idpVerifier: env?.__TEST_IDP_VERIFIER || null
  });
}

function extractClientIp(request, env) {
  const cfIp = (request.headers.get("CF-Connecting-IP") || "").trim();
  if (cfIp) return cfIp;
  return (env?.__TEST_CLIENT_IP || "127.0.0.1").trim();
}

function extractBearerToken(request) {
  const authHeader = request.headers.get("Authorization") || "";
  const headerMatch = /^Bearer\s+([A-Za-z0-9._~-]+)$/i.exec(authHeader.trim());
  if (headerMatch) {
    return { token: headerMatch[1], matchedSubprotocol: null };
  }

  const wsProtocolHeader = request.headers.get("Sec-WebSocket-Protocol") || "";
  if (wsProtocolHeader) {
    const parts = wsProtocolHeader
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      if (part.startsWith("bearer.") && part.length > "bearer.".length) {
        return {
          token: part.slice("bearer.".length),
          matchedSubprotocol: part
        };
      }
    }
  }

  return { token: null, matchedSubprotocol: null };
}

async function authenticateRequest(request, env) {
  const { token } = extractBearerToken(request);
  if (!token) {
    throw new Error("UNAUTHENTICATED");
  }
  const jwtSecret = requireJwtSecret(env);
  return verifyAccessToken(token, jwtSecret);
}

async function getClinicMembership(db, clinicId, uid) {
  const clinic = await db
    .prepare("SELECT id, owner_uid, active FROM clinics WHERE id = ?")
    .bind(clinicId)
    .first();
  if (!clinic) {
    return { clinicExists: false, isMember: false, isOwner: false, isReceptionist: false, isDoctor: false, isStaff: false, clinicRole: null };
  }

  const isOwnerCol = clinic.owner_uid === uid;
  const membership = await db
    .prepare(
      "SELECT is_owner, is_staff, is_doctor, is_receptionist, active FROM clinic_memberships WHERE clinic_id = ? AND uid = ?"
    )
    .bind(clinicId, uid)
    .first();

  const doctorRow = await db
    .prepare("SELECT doctor_id FROM doctors WHERE clinic_id = ? AND uid = ? AND active = 1 AND is_removed = 0 LIMIT 1")
    .bind(clinicId, uid)
    .first();

  const memActive = membership && membership.active === 1;
  const isOwner = isOwnerCol || (memActive && membership.is_owner === 1);
  const isReceptionist = Boolean(memActive && membership.is_receptionist === 1);
  const isDoctor = Boolean((memActive && membership.is_doctor === 1) || doctorRow);
  const isStaff = Boolean(isOwner || isReceptionist || isDoctor || (memActive && membership.is_staff === 1));

  let clinicRole = null;
  if (isOwner) clinicRole = "OWNER";
  else if (isReceptionist) clinicRole = "RECEPTIONIST";
  else if (isDoctor) clinicRole = "DOCTOR";
  else if (isStaff) clinicRole = "STAFF";

  return {
    clinicExists: true,
    clinicActive: clinic.active === 1,
    isMember: isStaff,
    isOwner,
    isReceptionist,
    isDoctor,
    isStaff,
    clinicRole
  };
}

const validId = (val) => typeof val === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(val);
const validDate = (val) => typeof val === "string" && /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(val);

async function parseJsonBody(request) {
  try {
    const data = await request.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("INVALID_JSON_BODY");
    }
    return data;
  } catch {
    throw new Error("INVALID_JSON_BODY");
  }
}

export default {
  async fetch(request, env, ctx) {
    const corsResult = resolveCors(request, env);
    const cors = corsResult.headers;

    if (!corsResult.allowed) {
      return json({ error: "CORS_DENIED" }, 403, cors);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // Health check
    if (request.method === "GET" && path === "/health") {
      return json(
        {
          service: "clinicqueue-cloudflare-backend",
          status: "healthy",
          freePlanReady: true,
          timestamp: new Date().toISOString()
        },
        200,
        cors
      );
    }

    try {
      // -------------------------------------------------------------
      // 1. AUTHENTICATION ROUTES (/v1/auth/*)
      // -------------------------------------------------------------
      if (path.startsWith("/v1/auth/")) {
        const authService = initAuthService(env);
        const subpath = path.slice("/v1/auth/".length);

        if (subpath === "register" && request.method === "POST") {
          const body = await parseJsonBody(request);
          const result = await authService.registerUser({
            email: body.email,
            password: body.password,
            role: body.role
          });
          return json(result, 201, cors);
        }

        if (subpath === "login" && request.method === "POST") {
          const body = await parseJsonBody(request);
          const clientIp = extractClientIp(request, env);
          const result = await authService.login({
            email: body.email,
            password: body.password,
            clientIp
          });
          return json(result, 200, cors);
        }

        if (subpath === "refresh" && request.method === "POST") {
          const body = await parseJsonBody(request);
          const result = await authService.refreshSession(body.refreshToken);
          return json(result, 200, cors);
        }

        if (subpath === "logout" && request.method === "POST") {
          const body = await request.json().catch(() => ({}));
          const result = await authService.logout(body?.refreshToken || "");
          return json(result, 200, cors);
        }

        if (subpath === "request-password-reset" && request.method === "POST") {
          const body = await parseJsonBody(request);
          const result = await authService.requestPasswordReset(body.email);
          return json(result, 200, cors);
        }

        if (subpath === "reset-password" && request.method === "POST") {
          const body = await parseJsonBody(request);
          const result = await authService.resetPassword(body.resetToken, body.newPassword);
          return json(result, 200, cors);
        }

        if (subpath === "claim-account" && request.method === "POST") {
          const body = await parseJsonBody(request);
          if ("testJwks" in body || "expectedGoogleClientId" in body || "jwksUrl" in body || "issuer" in body) {
            return json({ error: "FORBIDDEN_CALLER_IDP_OVERRIDE" }, 403, cors);
          }
          const result = await authService.claimAccount({
            rawCompoundClaimToken: body.rawCompoundClaimToken || body.claimToken || body.token,
            newPassword: body.newPassword,
            verifiedIdentityProofToken: body.verifiedIdentityProofToken || body.idToken
          });
          return json(result, 200, cors);
        }

        if (subpath === "invitations" && request.method === "POST") {
          const identity = await authenticateRequest(request, env);
          const body = await parseJsonBody(request);
          const result = await authService.createStaffInvitation({
            actorIdentity: identity,
            clinicId: body.clinicId,
            targetEmail: body.targetEmail,
            role: body.role,
            targetUid: body.targetUid,
            expiresInHours: body.expiresInHours
          });
          return json(result, 201, cors);
        }

        if (subpath === "invitations/accept" && request.method === "POST") {
          const identity = await authenticateRequest(request, env);
          const body = await parseJsonBody(request);
          const result = await authService.acceptStaffInvitation({
            actorIdentity: identity,
            inviteToken: body.inviteToken || body.token
          });
          if (env.CLINIC_QUEUE_ROOM && result.clinicId) {
            try {
              const id = env.CLINIC_QUEUE_ROOM.idFromName(result.clinicId);
              const room = env.CLINIC_QUEUE_ROOM.get(id);
              await room.fetch(
                new Request("https://internal/sync-membership", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    uid: result.uid,
                    isOwner: false,
                    isStaff: true,
                    isDoctor: result.role === "DOCTOR",
                    isReceptionist: result.role === "RECEPTIONIST",
                    active: true
                  })
                })
              );
            } catch {
              // D1 is already updated authoritatively; cold DO hydration loads clinic_memberships
            }
          }
          return json(result, 200, cors);
        }

        if (subpath === "me" && request.method === "GET") {
          const identity = await authenticateRequest(request, env);
          const user = await env.DB.prepare(
            "SELECT uid, email, role, status, created_at FROM auth_users WHERE uid = ?"
          )
            .bind(identity.uid)
            .first();

          const membership = await env.DB.prepare(
            "SELECT clinic_id, is_owner, is_receptionist, is_doctor FROM clinic_memberships WHERE uid = ? AND active = 1 LIMIT 1"
          )
            .bind(identity.uid)
            .first();

          if (!user) {
            return json(
              {
                user: {
                  uid: identity.uid,
                  email: identity.email,
                  role: identity.role || "PATIENT",
                  clinicId: membership?.clinic_id || null
                }
              },
              200,
              cors
            );
          }

          return json(
            {
              user: {
                ...user,
                clinicId: membership?.clinic_id || null
              }
            },
            200,
            cors
          );
        }

        return json({ error: "AUTH_ROUTE_NOT_FOUND" }, 404, cors);
      }

      // -------------------------------------------------------------
      // 2. LICENCE ROUTE (/v1/licence/status)
      // -------------------------------------------------------------
      if (path === "/v1/licence/status" && request.method === "GET") {
        const status = await verifyMasterLicense(env);
        return json(status, 200, cors);
      }

      // Check Master Licence before all clinic/queue operations
      await verifyMasterLicense(env);

      // -------------------------------------------------------------
      // 3. PUBLIC DIRECTORY & CLINIC QUERIES (/v1/clinics/*)
      // -------------------------------------------------------------
      if (path === "/v1/clinics" && request.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT id, clinic_name, town_or_city, address, contact_number, whatsapp_number, email, working_days, working_hours, clinic_info, active, theme_id, daily_capacity, sunday_closed FROM clinics WHERE active = 1"
        ).all();
        return json({ clinics: rows.results || [] }, 200, cors);
      }

      const clinicDocMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})$/.exec(path);
      if (clinicDocMatch && request.method === "GET") {
        const clinicId = clinicDocMatch[1];
        const clinic = await env.DB.prepare("SELECT * FROM clinics WHERE id = ? AND active = 1")
          .bind(clinicId)
          .first();
        if (!clinic) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        return json({ clinic }, 200, cors);
      }

      const clinicDoctorsMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors$/.exec(path);
      if (clinicDoctorsMatch && request.method === "GET") {
        const clinicId = clinicDoctorsMatch[1];
        const doctors = await env.DB.prepare(
          "SELECT doctor_id AS id, doctor_id AS doctorId, name, designation, specialization, qualification, contact_number, description, active, working_days_json AS workingDays, start_time AS startTime, end_time AS endTime, current_location_status, consultation_status, active_operating_date, current_queue_number, current_appointment_id FROM doctors WHERE clinic_id = ? AND active = 1 AND is_removed = 0"
        )
          .bind(clinicId)
          .all();
        return json({ doctors: doctors.results || [] }, 200, cors);
      }

      const clinicDoctorAvailMatch =
        /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors\/([A-Za-z0-9_-]{1,128})\/availability\/(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))$/.exec(
          path
        );
      if (clinicDoctorAvailMatch && request.method === "GET") {
        const [, clinicId, doctorId, dateKey] = clinicDoctorAvailMatch;
        const [clinicAvail, docAvail] = await Promise.all([
          env.DB.prepare("SELECT * FROM clinic_availability_plans WHERE clinic_id = ? AND date_key = ?")
            .bind(clinicId, dateKey)
            .first(),
          env.DB.prepare(
            "SELECT * FROM doctor_availability_plans WHERE clinic_id = ? AND doctor_id = ? AND date_key = ?"
          )
            .bind(clinicId, doctorId, dateKey)
            .first()
        ]);
        const avail = docAvail || clinicAvail || { status: "AVAILABLE", bookable: true };
        return json({ availability: avail }, 200, cors);
      }

      const clinicAppointmentMatch =
        /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/appointments\/([A-Za-z0-9_-]{1,128})$/.exec(path);
      if (clinicAppointmentMatch && request.method === "GET") {
        const [, clinicId, appointmentId] = clinicAppointmentMatch;
        const identity = await authenticateRequest(request, env);
        const appt = await env.DB.prepare("SELECT * FROM appointments WHERE clinic_id = ? AND id = ?")
          .bind(clinicId, appointmentId)
          .first();
        if (!appt) return json({ error: "APPOINTMENT_NOT_FOUND" }, 404, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.isStaff && appt.booked_by_uid !== identity.uid) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        return json({ appointment: appt }, 200, cors);
      }

      // -------------------------------------------------------------
      // 4. LIVE QUEUE & BOOKING ROUTES (Routed to Durable Object)
      // -------------------------------------------------------------
      const getQueueRoom = (clinicId) => {
        if (!validId(clinicId)) throw new Error("INVALID_CLINIC");
        if (!env.CLINIC_QUEUE_ROOM) throw new Error("CLINIC_QUEUE_ROOM_BINDING_MISSING");
        const id = env.CLINIC_QUEUE_ROOM.idFromName(clinicId);
        return env.CLINIC_QUEUE_ROOM.get(id);
      };

      // WebSocket Upgrade: /v1/queue/ws?clinicId=...&doctorId=...&operatingDate=...
      if (path === "/v1/queue/ws") {
        const clinicId = url.searchParams.get("clinicId");
        const doctorId = url.searchParams.get("doctorId") || "";
        const operatingDate = url.searchParams.get("operatingDate") || "";
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);
        if ((doctorId && !validId(doctorId)) || (operatingDate && !validDate(operatingDate))) {
          return json({ error: "INVALID_PARAMS" }, 400, cors);
        }

        // Fail closed: require authenticated JWT
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) {
          return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        }

        const claimedRoleHeader = (request.headers.get("X-Role") || "").toUpperCase();
        if (["OWNER", "DOCTOR", "RECEPTIONIST", "ADMIN"].includes(claimedRoleHeader) && !membership.isStaff) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const authoritativeRole = membership.clinicRole || "PATIENT";
        const room = getQueueRoom(clinicId);
        const forwardReq = new Request(request.url, {
          method: "GET",
          headers: {
            Upgrade: "websocket",
            "X-Verified-Uid": identity.uid,
            "X-Verified-Role": authoritativeRole,
            "X-Verified-Token-Exp": String(identity.exp)
          }
        });
        const wsResponse = await room.fetch(forwardReq);
        const { matchedSubprotocol } = extractBearerToken(request);
        if (matchedSubprotocol && wsResponse.status === 101 && !wsResponse.headers.get("Sec-WebSocket-Protocol")) {
          const headers = new Headers(wsResponse.headers);
          headers.set("Sec-WebSocket-Protocol", matchedSubprotocol);
          return new Response(null, { status: 101, webSocket: wsResponse.webSocket, headers });
        }
        return wsResponse;
      }

      // Snapshot: GET /v1/queue/live?clinicId=...&doctorId=...&operatingDate=...
      if (path === "/v1/queue/live" && request.method === "GET") {
        const clinicId = url.searchParams.get("clinicId");
        const doctorId = url.searchParams.get("doctorId") || "";
        const operatingDate = url.searchParams.get("operatingDate") || "";
        if (!validId(clinicId) || !validDate(operatingDate) || (doctorId && !validId(doctorId))) {
          return json({ error: "INVALID_PARAMS" }, 400, cors);
        }
        const room = getQueueRoom(clinicId);
        if (typeof room.getDoctorQueueSnapshot === "function") {
          const snapshot = await room.getDoctorQueueSnapshot(operatingDate, doctorId);
          return json({ snapshot }, 200, cors);
        }
        return room.fetch(
          new Request(
            `https://internal/snapshot?operatingDate=${encodeURIComponent(operatingDate)}&doctorId=${encodeURIComponent(doctorId)}`
          )
        );
      }

      // Online Booking: POST /v1/bookings/online
      if (path === "/v1/bookings/online" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const room = getQueueRoom(clinicId);
        if (typeof room.bookOnline === "function") {
          const result = await room.bookOnline(identity, body);
          return json({ booking: result }, 201, cors);
        }
        return room.fetch(
          new Request("https://internal/book-online", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity, input: body })
          })
        );
      }

      // Walk-in Booking: POST /v1/bookings/walk-in
      if (path === "/v1/bookings/walk-in" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner && !membership.isReceptionist) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const room = getQueueRoom(clinicId);
        if (typeof room.bookWalkIn === "function") {
          const result = await room.bookWalkIn(identity, body);
          return json({ booking: result }, 201, cors);
        }
        return room.fetch(
          new Request("https://internal/book-walk-in", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity, input: body })
          })
        );
      }

      // Reassign Appointment: POST /v1/appointments/reassign
      if (path === "/v1/appointments/reassign" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner && !membership.isReceptionist) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const room = getQueueRoom(clinicId);
        if (typeof room.reassignAppointment === "function") {
          const result = await room.reassignAppointment(identity, clinicId, body);
          return json({ reassignment: result }, 200, cors);
        }
        return room.fetch(
          new Request("https://internal/reassign", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity, clinicId, input: body })
          })
        );
      }

      // Call Next Patient: POST /v1/queue/call-next
      if (path === "/v1/queue/call-next" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner && !membership.isReceptionist && !membership.isDoctor) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const room = getQueueRoom(clinicId);
        if (typeof room.callNextPatient === "function") {
          const result = await room.callNextPatient(identity, body);
          return json({ called: result }, 200, cors);
        }
        return room.fetch(
          new Request("https://internal/call-next", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity, ...body })
          })
        );
      }

      // -------------------------------------------------------------
      // 5. DAILY CLOSE & REPORTS (/v1/daily-close, /v1/reports/daily)
      // -------------------------------------------------------------
      if (path === "/v1/daily-close" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const { clinicId, operatingDate } = body;
        if (!validId(clinicId) || !validDate(operatingDate)) {
          return json({ error: "INVALID_PARAMS" }, 400, cors);
        }

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner && !membership.isReceptionist) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const room = getQueueRoom(clinicId);
        const result = await closeDailyRegister(env.DB, room, {
          clinicId,
          operatingDate,
          actorUid: identity.uid,
          actorRole: membership.clinicRole || "RECEPTIONIST"
        });
        return json(result, 200, cors);
      }

      if (path === "/v1/reports/daily" && request.method === "GET") {
        const identity = await authenticateRequest(request, env);
        const clinicId = url.searchParams.get("clinicId");
        const operatingDate = url.searchParams.get("operatingDate");
        if (!validId(clinicId) || !validDate(operatingDate)) {
          return json({ error: "INVALID_PARAMS" }, 400, cors);
        }

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const report = await env.DB.prepare(
          `SELECT
            COUNT(*) AS total_appointments,
            COALESCE(SUM(CASE WHEN queue_status = 'COMPLETED' THEN 1 ELSE 0 END), 0) AS completed_count,
            COALESCE(SUM(CASE WHEN queue_status = 'CANCELLED' THEN 1 ELSE 0 END), 0) AS cancelled_count,
            COALESCE(SUM(CASE WHEN queue_status = 'ABSENT' THEN 1 ELSE 0 END), 0) AS absent_count,
            COALESCE(SUM(paid_amount_inr), 0) AS total_collected_inr,
            COALESCE(SUM(refunded_amount_inr), 0) AS total_refunded_inr
           FROM appointments
           WHERE clinic_id = ? AND operating_date = ?`
        )
          .bind(clinicId, operatingDate)
          .first();

        return json({ report }, 200, cors);
      }

      return json({ error: "NOT_FOUND" }, 404, cors);
    } catch (err) {
      const code = err?.message || "INTERNAL_ERROR";
      const status =
        [
          "UNAUTHENTICATED",
          "TOKEN_EXPIRED",
          "INVALID_CREDENTIALS",
          "INVALID_TOKEN",
          "INVALID_TOKEN_SIGNATURE",
          "INVALID_TOKEN_FORMAT",
          "INVALID_TOKEN_HEADER",
          "INVALID_TOKEN_PAYLOAD",
          "INVALID_TOKEN_CLAIMS",
          "INVALID_TOKEN_ISSUER",
          "INVALID_TOKEN_AUDIENCE",
          "TOKEN_MISSING_EXPIRATION",
          "UNSUPPORTED_JWT_ALGORITHM",
          "REFRESH_TOKEN_REUSE_DETECTED",
          "REFRESH_TOKEN_EXPIRED"
        ].includes(code) ? 401 :
        [
          "FORBIDDEN",
          "FORBIDDEN_ROLE_ASSIGNMENT",
          "FORBIDDEN_NOT_ADMIN",
          "FORBIDDEN_NOT_CLINIC_ADMIN",
          "FORBIDDEN_CALLER_IDP_OVERRIDE",
          "INVITATION_IDENTITY_MISMATCH",
          "ACCOUNT_DISABLED",
          "ACCOUNT_NOT_CLAIMED",
          "LICENSE_EXPIRED",
          "LICENSE_PAUSED",
          "LICENSE_NOT_FOUND",
          "LICENSE_INVALID",
          "WRONG_PROJECT",
          "INVALID_PROJECT_ID",
          "CLINIC_PROJECT_ID_MISSING",
          "IDENTITY_PROOF_VERIFICATION_FAILED",
          "MANDATORY_ACCOUNT_IDENTITY_MISMATCH"
        ].includes(code) ? 403 :
        ["CLINIC_NOT_FOUND", "APPOINTMENT_NOT_FOUND", "NOT_FOUND", "INVITATION_NOT_FOUND"].includes(code) ? 404 :
        [
          "INVALID_CLINIC",
          "INVALID_PARAMS",
          "INVALID_DATE",
          "INVALID_JSON_BODY",
          "INVALID_INPUT",
          "INVALID_EMAIL",
          "WEAK_PASSWORD",
          "INVALID_ROLE",
          "INVALID_INVITE_ROLE",
          "MISSING_REQUIRED_FIELDS",
          "INVALID_OR_EXPIRED_RESET_TOKEN",
          "INVALID_OR_EXPIRED_CLAIM_TOKEN",
          "INVALID_OR_EXPIRED_INVITATION"
        ].includes(code) ? 400 :
        ["EMAIL_ALREADY_REGISTERED", "DUPLICATE_ACCOUNT_CONFLICT", "DAILY_CAPACITY_FULL", "OUTBOX_PENDING_FOR_DAILY_CLOSE", "DOCTOR_ALREADY_IN_CONSULTATION"].includes(code) ? 409 :
        code === "TOO_MANY_REQUESTS" ? 429 :
        code === "LICENSE_SERVICE_UNAVAILABLE" ? 503 :
        code === "SECURE_JWT_SECRET_REQUIRED" ? 500 :
        500;

      return json({ error: code }, status, cors);
    }
  }
};
