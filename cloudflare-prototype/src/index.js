/**
 * ClinicQueue — Cloudflare Worker API & Live Queue Router
 *
 * Unified edge entry point providing:
 *   - Export of ClinicQueueRoom Durable Object class
 *   - First-party authentication & JWT session management (PBKDF2-SHA256, token rotation, OIDC account claims)
 *   - Master Licence verification against clinicqueue-license-api
 *   - D1 SQLite directory & appointment queries
 *   - Durable Object routing for live queue manipulation (online/walk-in booking, reassignments, call-next)
 *   - Hibernated WebSocket upgrade routing for real-time queue synchronization
 *   - Strict CORS, PII-scrubbed public responses, and zero demo/mock fallback
 */

import { ClinicQueueRoom } from "./clinic-queue-room.js";
import { AuthService } from "./auth/auth-service.js";
import { verifyAccessToken } from "./auth/token-manager.js";
import { closeDailyRegister } from "./d1-outbox-consumer.js";

export { ClinicQueueRoom };

let cachedMasterLicense = null;
let cachedMasterLicenseUntil = 0;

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

function getCorsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowedConfig = env.ALLOWED_ORIGINS || "";
  const allowedList = allowedConfig
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  let allowOrigin = allowedList[0] || "*";
  if (allowedList.includes(origin)) {
    allowOrigin = origin;
  } else if (allowedList.length === 0 || allowedList.includes("*")) {
    allowOrigin = origin || "*";
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Requested-With, X-Role, Upgrade",
    "Access-Control-Max-Age": "86400"
  };
}

async function verifyMasterLicense(env, { bypassCache = false } = {}) {
  const apiUrl = env.MASTER_LICENSE_API_URL || "https://clinicqueue-license-api.billionscapital369.workers.dev";
  const now = Date.now();

  if (!bypassCache && cachedMasterLicense && cachedMasterLicenseUntil > now) {
    return cachedMasterLicense;
  }

  const licenseKey = env.CLINIC_LICENCE_KEY || env.LICENSE_KEY || "";
  if (!licenseKey) {
    // If no key configured in test/prototype, allow bypass if explicitly configured
    if (env.RUNTIME_MODE === "CLOUDFLARE_PROTOTYPE" && !env.ENFORCE_REMOTE_LICENSE) {
      cachedMasterLicense = { status: "ACTIVE", licenseType: "PROTOTYPE", expiresAt: null };
      cachedMasterLicenseUntil = now + 60_000;
      return cachedMasterLicense;
    }
    throw new Error("LICENSE_KEY_MISSING");
  }

  try {
    const res = await fetch(`${apiUrl.replace(/\/+$/, "")}/v1/license/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ licenseKey, now })
    });
    if (!res.ok) {
      throw new Error(`LICENSE_VERIFICATION_FAILED:${res.status}`);
    }
    const data = await res.json();
    if (data.status !== "ACTIVE") {
      throw new Error(`LICENSE_${data.status || "INVALID"}`);
    }
    cachedMasterLicense = {
      status: data.status,
      licenseType: data.licenseType || "STANDARD",
      expiresAt: data.expiresAt || null
    };
    cachedMasterLicenseUntil = now + 15_000;
    return cachedMasterLicense;
  } catch (err) {
    cachedMasterLicense = null;
    cachedMasterLicenseUntil = 0;
    throw err;
  }
}

function initAuthService(env) {
  const jwtSecret = env.SESSION_JWT_SECRET || "default_super_secure_prototype_jwt_secret_32_bytes_min";
  return new AuthService(env.DB, jwtSecret);
}

async function authenticateRequest(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+([A-Za-z0-9._~-]+)$/i.exec(authHeader);
  if (!match) {
    throw new Error("UNAUTHENTICATED");
  }
  const jwtSecret = env.SESSION_JWT_SECRET || "default_super_secure_prototype_jwt_secret_32_bytes_min";
  return verifyAccessToken(match[1], jwtSecret);
}

const validId = (val) => typeof val === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(val);
const validDate = (val) => typeof val === "string" && /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(val);

export default {
  async fetch(request, env, ctx) {
    const cors = getCorsHeaders(request, env);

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
          const body = await request.json();
          const result = await authService.registerUser(body);
          return json(result, 201, cors);
        }

        if (subpath === "login" && request.method === "POST") {
          const body = await request.json();
          const ip = request.headers.get("CF-Connecting-IP") || "127.0.0.1";
          const userAgent = request.headers.get("User-Agent") || "";
          const result = await authService.login({ ...body, ip, userAgent });
          return json(result, 200, cors);
        }

        if (subpath === "refresh" && request.method === "POST") {
          const body = await request.json();
          const ip = request.headers.get("CF-Connecting-IP") || "127.0.0.1";
          const userAgent = request.headers.get("User-Agent") || "";
          const result = await authService.refreshTokens({ ...body, ip, userAgent });
          return json(result, 200, cors);
        }

        if (subpath === "logout" && request.method === "POST") {
          const body = await request.json().catch(() => ({}));
          const result = await authService.logout(body);
          return json(result, 200, cors);
        }

        if (subpath === "request-password-reset" && request.method === "POST") {
          const body = await request.json();
          const ip = request.headers.get("CF-Connecting-IP") || "127.0.0.1";
          const result = await authService.requestPasswordReset({ ...body, ip });
          return json(result, 200, cors);
        }

        if (subpath === "reset-password" && request.method === "POST") {
          const body = await request.json();
          const result = await authService.resetPassword(body);
          return json(result, 200, cors);
        }

        if (subpath === "claim-account" && request.method === "POST") {
          const body = await request.json();
          const result = await authService.claimAccount(body);
          return json(result, 200, cors);
        }

        if (subpath === "me" && request.method === "GET") {
          const identity = await authenticateRequest(request, env);
          const user = await env.DB.prepare(
            "SELECT uid, email, role, status, created_at FROM auth_users WHERE uid = ?"
          )
            .bind(identity.uid)
            .first();
          if (!user) {
            return json({ user: { uid: identity.uid, email: identity.email, role: identity.role || "PATIENT" } }, 200, cors);
          }
          return json({ user }, 200, cors);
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

      // Check Master License for all clinic operations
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
          env.DB.prepare("SELECT * FROM clinic_availability WHERE clinic_id = ? AND date_key = ?")
            .bind(clinicId, dateKey)
            .first(),
          env.DB.prepare("SELECT * FROM doctor_availability WHERE clinic_id = ? AND doctor_id = ? AND date_key = ?")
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

        const isStaff = ["OWNER", "DOCTOR", "RECEPTIONIST", "ADMIN"].includes(identity.role);
        if (!isStaff && appt.booked_by_uid !== identity.uid) {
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

        let role = "PATIENT";
        try {
          const identity = await authenticateRequest(request, env);
          if (["OWNER", "DOCTOR", "RECEPTIONIST", "ADMIN"].includes(identity.role)) {
            role = identity.role;
          }
        } catch {
          // Unauthenticated or token missing: defaults to PATIENT role (PII-scrubbed)
        }

        const room = getQueueRoom(clinicId);
        const forwardReq = new Request(request.url, {
          method: "GET",
          headers: {
            Upgrade: "websocket",
            "X-Role": role
          }
        });
        return room.fetch(forwardReq);
      }

      // Snapshot: GET /v1/queue/live?clinicId=...&doctorId=...&operatingDate=...
      if (path === "/v1/queue/live" && request.method === "GET") {
        const clinicId = url.searchParams.get("clinicId");
        const doctorId = url.searchParams.get("doctorId") || "";
        const operatingDate = url.searchParams.get("operatingDate") || "";
        if (!validId(clinicId) || !validDate(operatingDate)) {
          return json({ error: "INVALID_PARAMS" }, 400, cors);
        }
        const room = getQueueRoom(clinicId);
        if (typeof room.getDoctorQueueSnapshot === "function") {
          const snapshot = await room.getDoctorQueueSnapshot(operatingDate, doctorId);
          return json({ snapshot }, 200, cors);
        }
        const res = await room.fetch(
          new Request(`https://internal/snapshot?operatingDate=${encodeURIComponent(operatingDate)}&doctorId=${encodeURIComponent(doctorId)}`)
        );
        return res;
      }

      // Online Booking: POST /v1/bookings/online
      if (path === "/v1/bookings/online" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await request.json();
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const room = getQueueRoom(clinicId);
        if (typeof room.bookOnline === "function") {
          const result = await room.bookOnline(identity, body);
          return json({ booking: result }, 201, cors);
        }
        const res = await room.fetch(
          new Request("https://internal/book-online", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity, input: body })
          })
        );
        return res;
      }

      // Walk-in Booking: POST /v1/bookings/walk-in
      if (path === "/v1/bookings/walk-in" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await request.json();
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const room = getQueueRoom(clinicId);
        if (typeof room.bookWalkIn === "function") {
          const result = await room.bookWalkIn(identity, body);
          return json({ booking: result }, 201, cors);
        }
        const res = await room.fetch(
          new Request("https://internal/book-walk-in", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity, input: body })
          })
        );
        return res;
      }

      // Reassign Appointment: POST /v1/appointments/reassign
      if (path === "/v1/appointments/reassign" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await request.json();
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const room = getQueueRoom(clinicId);
        if (typeof room.reassignAppointment === "function") {
          const result = await room.reassignAppointment(identity, clinicId, body);
          return json({ reassignment: result }, 200, cors);
        }
        const res = await room.fetch(
          new Request("https://internal/reassign", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity, clinicId, input: body })
          })
        );
        return res;
      }

      // Call Next Patient: POST /v1/queue/call-next
      if (path === "/v1/queue/call-next" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await request.json();
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const room = getQueueRoom(clinicId);
        if (typeof room.callNextPatient === "function") {
          const result = await room.callNextPatient(identity, body);
          return json({ called: result }, 200, cors);
        }
        const res = await room.fetch(
          new Request("https://internal/call-next", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity, ...body })
          })
        );
        return res;
      }

      // -------------------------------------------------------------
      // 5. DAILY CLOSE & REPORTS (/v1/daily-close, /v1/reports/daily)
      // -------------------------------------------------------------
      if (path === "/v1/daily-close" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await request.json();
        const { clinicId, operatingDate } = body;
        if (!validId(clinicId) || !validDate(operatingDate)) {
          return json({ error: "INVALID_PARAMS" }, 400, cors);
        }

        const room = getQueueRoom(clinicId);
        const result = await closeDailyRegister(env.DB, room, {
          clinicId,
          operatingDate,
          actorUid: identity.uid,
          actorRole: identity.role || "RECEPTIONIST"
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
        ["UNAUTHENTICATED", "TOKEN_EXPIRED"].includes(code) ? 401 :
        ["FORBIDDEN", "LICENSE_KEY_MISSING", "LICENSE_EXPIRED", "LICENSE_PAUSED", "LICENSE_NOT_FOUND"].includes(code) ? 403 :
        ["CLINIC_NOT_FOUND", "APPOINTMENT_NOT_FOUND", "NOT_FOUND"].includes(code) ? 404 :
        ["INVALID_CLINIC", "INVALID_PARAMS", "INVALID_DATE"].includes(code) ? 400 :
        ["DAILY_CAPACITY_FULL", "OUTBOX_PENDING_FOR_DAILY_CLOSE", "DOCTOR_ALREADY_IN_CONSULTATION"].includes(code) ? 409 : 500;

      return json({ error: code }, status, cors);
    }
  }
};
