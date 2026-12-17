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
      now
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
    clinicRole,
    doctorId: doctorRow?.doctor_id || ""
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

function generateId(prefix = "id") {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex}`;
}

async function loadClinicMediaMap(db, clinicId) {
  const rows = await db
    .prepare("SELECT entity_type, entity_id, data_url FROM clinic_media WHERE clinic_id = ?")
    .bind(clinicId)
    .all();
  const clinicMedia = {};
  const doctorPhotos = {};
  for (const row of rows.results || []) {
    if (row.entity_type === "DOCTOR_PHOTO") {
      doctorPhotos[row.entity_id] = row.data_url || "";
    } else {
      clinicMedia[row.entity_type] = row.data_url || "";
    }
  }
  return { clinicMedia, doctorPhotos };
}

function formatClinicRecord(row, { includeSecrets = false, clinicMedia = {} } = {}) {
  if (!row) return null;
  let workingDays = [1, 2, 3, 4, 5, 6];
  try {
    const parsed = JSON.parse(row.working_days_json || "[1,2,3,4,5,6]");
    if (Array.isArray(parsed)) workingDays = parsed;
  } catch {
    // Keep default working days
  }
  const copy = {
    ...row,
    workingDays,
    logoImageData: clinicMedia.CLINIC_LOGO || "",
    upiQrImageData: clinicMedia.CLINIC_UPI_QR || ""
  };
  if (!includeSecrets) {
    delete copy.whatsapp_api_key;
  }
  return copy;
}

function formatDoctorRecord(row, doctorPhotos = {}) {
  if (!row) return null;
  let workingDays = [1, 2, 3, 4, 5, 6];
  try {
    const parsed = JSON.parse(row.working_days_json || row.workingDays || "[1,2,3,4,5,6]");
    if (Array.isArray(parsed)) workingDays = parsed;
  } catch {
    // Keep default working days
  }
  const docId = row.doctor_id || row.doctorId || row.id;
  return {
    ...row,
    id: docId,
    doctorId: docId,
    workingDays,
    photoImageData: doctorPhotos[docId] || ""
  };
}

async function insertAuditLog(db, entry) {
  const now = entry.createdAt || new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO audit_logs (
        clinic_id, id, actor_uid, actor_role, action, target_id, details,
        from_doctor_id, to_doctor_id, from_operating_date, to_operating_date,
        from_queue_label, to_queue_label, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      entry.clinicId,
      entry.id || generateId("audit"),
      entry.actorUid,
      entry.actorRole || "SYSTEM",
      entry.action,
      entry.targetId || "",
      entry.details || "",
      entry.fromDoctorId || null,
      entry.toDoctorId || null,
      entry.fromOperatingDate || null,
      entry.toOperatingDate || null,
      entry.fromQueueLabel || null,
      entry.toQueueLabel || null,
      now
    )
    .run();
}

async function syncClinicMedia(db, clinicId, entityType, entityId, dataUrl, nowIso) {
  if (typeof dataUrl !== "string") return;
  const trimmed = dataUrl.trim();
  if (!trimmed) {
    await db
      .prepare("DELETE FROM clinic_media WHERE clinic_id = ? AND entity_type = ? AND entity_id = ?")
      .bind(clinicId, entityType, entityId)
      .run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO clinic_media (id, clinic_id, entity_type, entity_id, data_url, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(clinic_id, entity_type, entity_id) DO UPDATE SET
         data_url = excluded.data_url,
         updated_at = excluded.updated_at`
    )
    .bind(`${clinicId}_${entityType}_${entityId}`, clinicId, entityType, entityId, trimmed, nowIso)
    .run();
}

async function callDoMethod(env, clinicId, rpcMethod, rpcArgs, fetchPath, fetchBody) {
  if (!validId(clinicId)) throw new Error("INVALID_CLINIC");
  if (!env.CLINIC_QUEUE_ROOM) throw new Error("CLINIC_QUEUE_ROOM_BINDING_MISSING");
  const id = env.CLINIC_QUEUE_ROOM.idFromName(clinicId);
  const room = env.CLINIC_QUEUE_ROOM.get(id);
  if (typeof room[rpcMethod] === "function") {
    return { mode: "rpc", data: await room[rpcMethod](...rpcArgs) };
  }
  const res = await room.fetch(
    new Request(`https://internal${fetchPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fetchBody)
    })
  );
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || "DO_REQUEST_FAILED");
  }
  return { mode: "fetch", data: payload?.result ?? payload, rawPayload: payload };
}

async function syncDoFromD1(env, clinicId) {
  if (!env?.CLINIC_QUEUE_ROOM || !clinicId) return;
  try {
    const id = env.CLINIC_QUEUE_ROOM.idFromName(clinicId);
    const room = env.CLINIC_QUEUE_ROOM.get(id);
    if (typeof room.hydrateFromD1 === "function") {
      await room.hydrateFromD1(env.DB, clinicId, { forceReload: true });
    } else if (typeof room.fetch === "function") {
      await room.fetch(
        new Request("https://internal/sync-from-d1", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clinicId })
        })
      );
    }
  } catch {
    // Non-fatal: cold DO initialization also hydrates from D1
  }
}

async function broadcastDoEvent(env, clinicId, eventType, { operatingDate = "", doctorId = "", summary = {} } = {}) {
  if (!env?.CLINIC_QUEUE_ROOM || !clinicId) return;
  try {
    const id = env.CLINIC_QUEUE_ROOM.idFromName(clinicId);
    const room = env.CLINIC_QUEUE_ROOM.get(id);
    if (typeof room.broadcastQueueUpdate === "function") {
      room.broadcastQueueUpdate(clinicId, operatingDate || new Date().toISOString().slice(0, 10), doctorId, eventType, summary);
    } else if (typeof room.fetch === "function") {
      await room.fetch(
        new Request("https://internal/broadcast", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clinicId, operatingDate, doctorId, eventType, summary })
        })
      );
    }
  } catch {
    // Best-effort WS broadcast
  }
}

function nextPrefixedId(existingIds, prefix) {
  const used = new Set(
    existingIds
      .map((raw) => {
        const m = new RegExp(`^${prefix}(\\d+)$`, "i").exec(String(raw || "").trim());
        return m ? Number(m[1]) : null;
      })
      .filter((n) => Number.isInteger(n) && n > 0)
  );
  let candidate = 1;
  while (used.has(candidate)) candidate += 1;
  return `${prefix}${String(candidate).padStart(3, "0")}`;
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

        if (subpath === "claim-link" && request.method === "POST") {
          const body = await parseJsonBody(request);
          const result = await authService.generateAccountClaimLink({
            authorizationHeader: request.headers.get("Authorization") || "",
            uid: body.uid,
            email: body.email
          });
          return json(result, 201, cors);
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
                    clinicId: result.clinicId,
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

          const membershipsRes = await env.DB.prepare(
            "SELECT clinic_id, is_owner, is_staff, is_receptionist, is_doctor, active FROM clinic_memberships WHERE uid = ? AND active = 1 ORDER BY is_owner DESC, is_staff DESC"
          )
            .bind(identity.uid)
            .all();
          const memberships = membershipsRes?.results || [];
          const primaryClinicId = memberships[0]?.clinic_id || null;

          if (!user) {
            return json(
              {
                user: {
                  uid: identity.uid,
                  email: identity.email,
                  role: identity.role || "PATIENT",
                  clinicId: primaryClinicId
                },
                memberships
              },
              200,
              cors
            );
          }

          return json(
            {
              user: {
                ...user,
                clinicId: primaryClinicId
              },
              memberships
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
        return json({ licensed: true, active: true, valid: true, ...status }, 200, cors);
      }

      // Check Master Licence before all clinic/queue operations
      await verifyMasterLicense(env);

      // -------------------------------------------------------------
      // 3. DIRECTORY, CLINICS, STAFF & STATE QUERIES (/v1/clinics/*, /v1/appointments/mine)
      // -------------------------------------------------------------
      if (path === "/v1/clinics" && request.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT id, owner_uid, clinic_name, town_or_city, doctor_name, doctor_specialization, address, contact_number, whatsapp_number, email, working_days_json, working_hours, clinic_info, active, theme_id, upi_id, upi_payee_name, min_advance_inr, daily_capacity, sunday_closed, doctor_location_status, consultation_status, active_operating_date, current_queue_number, current_appointment_id, extended_hours_note FROM clinics WHERE active = 1"
        ).all();
        const mediaRows = await env.DB.prepare(
          "SELECT clinic_id, entity_type, data_url FROM clinic_media WHERE entity_type IN ('CLINIC_LOGO', 'CLINIC_UPI_QR')"
        ).all();
        const mediaByClinic = {};
        for (const m of mediaRows.results || []) {
          if (!mediaByClinic[m.clinic_id]) mediaByClinic[m.clinic_id] = {};
          mediaByClinic[m.clinic_id][m.entity_type] = m.data_url || "";
        }
        const clinics = (rows.results || []).map((row) =>
          formatClinicRecord(row, { includeSecrets: false, clinicMedia: mediaByClinic[row.id] || {} })
        );
        return json({ clinics }, 200, cors);
      }

      if (path === "/v1/clinics" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId && validId(body.clinicId) ? body.clinicId.trim() : generateId("clinic");
        const clinicName = String(body.clinicName || "").trim();
        const townOrCity = String(body.townOrCity || "").trim();
        const doctorName = String(body.doctorName || "").trim();
        const doctorSpecialization = String(body.doctorSpecialization || "").trim();
        const upiId = String(body.upiId || "").trim();
        const upiPayeeName = String(body.upiPayeeName || "").trim();
        if (!clinicName || !townOrCity || !doctorName || !doctorSpecialization || !upiId || !upiPayeeName) {
          return json({ error: "MISSING_REQUIRED_FIELDS" }, 400, cors);
        }

        const existingClinic = await env.DB.prepare("SELECT id FROM clinics WHERE id = ?").bind(clinicId).first();
        if (existingClinic) {
          return json({ error: "CLINIC_ALREADY_EXISTS" }, 409, cors);
        }

        const now = new Date().toISOString();
        const workingDays = Array.isArray(body.workingDays) && body.workingDays.length > 0 ? body.workingDays : [1, 2, 3, 4, 5, 6];
        const themeId = ["teal", "chocolate-citrus", "modern-vibrant", "gold-navy"].includes(body.themeId)
          ? body.themeId
          : "teal";
        const minAdvanceInr = Math.max(0, Math.min(50000, Number(body.minAdvanceInr ?? 100) || 100));
        const dailyCapacity = Math.max(1, Math.min(500, Number(body.dailyCapacity ?? 40) || 40));
        const sundayClosed = body.sundayClosed === false ? 0 : 1;

        await env.DB.prepare(
          `INSERT INTO clinics (
            id, owner_uid, active, theme_id, clinic_name, town_or_city, doctor_name, doctor_specialization,
            address, contact_number, whatsapp_number, email, working_days_json, working_hours, clinic_info,
            setup_completed, upi_id, upi_payee_name, min_advance_inr, daily_capacity, sunday_closed,
            doctor_location_status, consultation_status, active_operating_date, current_queue_number,
            current_appointment_id, extended_hours_note, voice_alerts_enabled, created_at, updated_at
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, 'IN_CLINIC', 'NOT_STARTED', '', 0, '', '', ?, ?, ?)`
        )
          .bind(
            clinicId,
            identity.uid,
            themeId,
            clinicName,
            townOrCity,
            doctorName,
            doctorSpecialization,
            String(body.address || "").trim(),
            String(body.contactNumber || "").trim(),
            String(body.whatsappNumber || "").trim(),
            String(body.email || identity.email || "").trim(),
            JSON.stringify(workingDays),
            String(body.workingHours || "09:00 AM - 07:00 PM").trim(),
            String(body.clinicInfo || "").trim(),
            upiId,
            upiPayeeName,
            minAdvanceInr,
            dailyCapacity,
            sundayClosed,
            body.voiceAlertsEnabled === false ? 0 : 1,
            now,
            now
          )
          .run();

        await env.DB.prepare(
          `INSERT INTO clinic_memberships (clinic_id, uid, is_owner, is_staff, is_doctor, is_receptionist, active, created_at, updated_at)
           VALUES (?, ?, 1, 1, 1, 1, 1, ?, ?)
           ON CONFLICT(clinic_id, uid) DO UPDATE SET
             is_owner = 1, is_staff = 1, is_doctor = 1, is_receptionist = 1, active = 1, updated_at = excluded.updated_at`
        )
          .bind(clinicId, identity.uid, now, now)
          .run();

        // Update caller role if currently PATIENT so staff workflows reflect clinic ownership
        await env.DB.prepare("UPDATE auth_users SET role = CASE WHEN role = 'PATIENT' THEN 'DOCTOR' ELSE role END, updated_at = ? WHERE uid = ?")
          .bind(now, identity.uid)
          .run();

        await env.DB.prepare(
          `INSERT INTO doctors (
            clinic_id, id, doctor_id, uid, email, name, designation, specialization, qualification,
            contact_number, description, active, working_days_json, start_time, end_time,
            current_location_status, consultation_status, active_operating_date, current_queue_number,
            current_appointment_id, extended_hours_note, is_removed, removed_at, created_at, updated_at
          ) VALUES (?, 'DR001', 'DR001', ?, ?, ?, 'Chief Consultant', ?, '', ?, ?, 1, ?, '09:00', '17:00', 'IN_CLINIC', 'NOT_STARTED', '', 0, '', '', 0, '', ?, ?)`
        )
          .bind(
            clinicId,
            identity.uid,
            String(body.email || identity.email || "").trim(),
            doctorName,
            doctorSpecialization,
            String(body.contactNumber || "").trim(),
            String(body.clinicInfo || "").trim(),
            JSON.stringify(workingDays),
            now,
            now
          )
          .run();

        if (typeof body.logoImageData === "string" && body.logoImageData.trim()) {
          await syncClinicMedia(env.DB, clinicId, "CLINIC_LOGO", "CLINIC_LOGO", body.logoImageData, now);
        }
        if (typeof body.upiQrImageData === "string" && body.upiQrImageData.trim()) {
          await syncClinicMedia(env.DB, clinicId, "CLINIC_UPI_QR", "CLINIC_UPI_QR", body.upiQrImageData, now);
        }

        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: "OWNER",
          action: "CLINIC_CREATED",
          targetId: clinicId,
          details: `Created clinic ${clinicName} (${townOrCity})`,
          createdAt: now
        });

        await syncDoFromD1(env, clinicId);
        const created = await env.DB.prepare("SELECT * FROM clinics WHERE id = ?").bind(clinicId).first();
        const { clinicMedia } = await loadClinicMediaMap(env.DB, clinicId);
        return json({ clinicId, clinic: formatClinicRecord(created, { includeSecrets: true, clinicMedia }) }, 201, cors);
      }

      if (path === "/v1/appointments/mine" && request.method === "GET") {
        const identity = await authenticateRequest(request, env);
        const rows = await env.DB.prepare(
          "SELECT * FROM appointments WHERE booked_by_uid = ? ORDER BY operating_date DESC, created_at DESC LIMIT 100"
        )
          .bind(identity.uid)
          .all();
        return json({ appointments: rows.results || [] }, 200, cors);
      }

      const clinicDocMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})$/.exec(path);
      if (clinicDocMatch && request.method === "GET") {
        const clinicId = clinicDocMatch[1];
        const clinic = await env.DB.prepare("SELECT * FROM clinics WHERE id = ? AND active = 1")
          .bind(clinicId)
          .first();
        if (!clinic) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);

        let isOwner = false;
        const { token } = extractBearerToken(request);
        if (token) {
          try {
            const identity = await verifyAccessToken(token, requireJwtSecret(env));
            const mem = await getClinicMembership(env.DB, clinicId, identity.uid);
            isOwner = mem.isOwner;
          } catch {
            // Public/expired token falls back to scrubbed view
          }
        }
        const { clinicMedia } = await loadClinicMediaMap(env.DB, clinicId);
        return json({ clinic: formatClinicRecord(clinic, { includeSecrets: isOwner, clinicMedia }) }, 200, cors);
      }

      if (clinicDocMatch && request.method === "PATCH") {
        const clinicId = clinicDocMatch[1];
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const current = await env.DB.prepare("SELECT * FROM clinics WHERE id = ?").bind(clinicId).first();
        const now = new Date().toISOString();

        const nextTheme = ["teal", "chocolate-citrus", "modern-vibrant", "gold-navy"].includes(body.themeId)
          ? body.themeId
          : current.theme_id;
        const workingDaysJson = Array.isArray(body.workingDays)
          ? JSON.stringify(body.workingDays)
          : current.working_days_json;

        await env.DB.prepare(
          `UPDATE clinics SET
            theme_id = ?, clinic_name = ?, town_or_city = ?, doctor_name = ?, doctor_specialization = ?,
            address = ?, contact_number = ?, whatsapp_number = ?, email = ?, working_days_json = ?,
            working_hours = ?, clinic_info = ?, upi_id = ?, upi_payee_name = ?, min_advance_inr = ?,
            daily_capacity = ?, sunday_closed = ?, drive_connected = ?, drive_account_email = ?,
            drive_folder_name = ?, drive_last_backup_at = ?, auto_backup_enabled = ?,
            whatsapp_enabled = ?, whatsapp_api_key = ?, voice_alerts_enabled = ?, updated_at = ?
           WHERE id = ?`
        )
          .bind(
            nextTheme,
            body.clinicName !== undefined ? String(body.clinicName).trim() : current.clinic_name,
            body.townOrCity !== undefined ? String(body.townOrCity).trim() : current.town_or_city,
            body.doctorName !== undefined ? String(body.doctorName).trim() : current.doctor_name,
            body.doctorSpecialization !== undefined ? String(body.doctorSpecialization).trim() : current.doctor_specialization,
            body.address !== undefined ? String(body.address).trim() : current.address,
            body.contactNumber !== undefined ? String(body.contactNumber).trim() : current.contact_number,
            body.whatsappNumber !== undefined ? String(body.whatsappNumber).trim() : current.whatsapp_number,
            body.email !== undefined ? String(body.email).trim() : current.email,
            workingDaysJson,
            body.workingHours !== undefined ? String(body.workingHours).trim() : current.working_hours,
            body.clinicInfo !== undefined ? String(body.clinicInfo).trim() : current.clinic_info,
            body.upiId !== undefined ? String(body.upiId).trim() : current.upi_id,
            body.upiPayeeName !== undefined ? String(body.upiPayeeName).trim() : current.upi_payee_name,
            body.minAdvanceInr !== undefined ? Math.max(0, Math.min(50000, Number(body.minAdvanceInr) || 0)) : current.min_advance_inr,
            body.dailyCapacity !== undefined ? Math.max(1, Math.min(500, Number(body.dailyCapacity) || 40)) : current.daily_capacity,
            body.sundayClosed !== undefined ? (body.sundayClosed ? 1 : 0) : current.sunday_closed,
            body.driveConnected !== undefined ? (body.driveConnected ? 1 : 0) : current.drive_connected,
            body.driveAccountEmail !== undefined ? String(body.driveAccountEmail).trim() : current.drive_account_email,
            body.driveFolderName !== undefined ? String(body.driveFolderName).trim() : current.drive_folder_name,
            body.driveLastBackupAt !== undefined ? String(body.driveLastBackupAt).trim() : current.drive_last_backup_at,
            body.autoBackupEnabled !== undefined ? (body.autoBackupEnabled ? 1 : 0) : current.auto_backup_enabled,
            body.whatsappEnabled !== undefined ? (body.whatsappEnabled ? 1 : 0) : current.whatsapp_enabled,
            body.whatsappApiKey !== undefined ? String(body.whatsappApiKey).trim() : current.whatsapp_api_key,
            body.voiceAlertsEnabled !== undefined ? (body.voiceAlertsEnabled ? 1 : 0) : current.voice_alerts_enabled,
            now,
            clinicId
          )
          .run();

        if (body.logoImageData !== undefined) {
          await syncClinicMedia(env.DB, clinicId, "CLINIC_LOGO", "CLINIC_LOGO", body.logoImageData, now);
        }
        if (body.upiQrImageData !== undefined) {
          await syncClinicMedia(env.DB, clinicId, "CLINIC_UPI_QR", "CLINIC_UPI_QR", body.upiQrImageData, now);
        }

        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: "OWNER",
          action: body.outreachOnly ? "OUTREACH_SETTINGS_UPDATED" : "CLINIC_UPDATED",
          targetId: clinicId,
          details: String(body.auditDetails || "Updated clinic configuration"),
          createdAt: now
        });

        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "CLINIC_STATE_UPDATED", {});
        const updated = await env.DB.prepare("SELECT * FROM clinics WHERE id = ?").bind(clinicId).first();
        const { clinicMedia } = await loadClinicMediaMap(env.DB, clinicId);
        return json({ clinic: formatClinicRecord(updated, { includeSecrets: true, clinicMedia }) }, 200, cors);
      }

      const clinicStateMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/state$/.exec(path);
      if (clinicStateMatch && request.method === "GET") {
        const clinicId = clinicStateMatch[1];
        const operatingDateFilter = url.searchParams.get("operatingDate") || "";
        if (operatingDateFilter && !validDate(operatingDateFilter)) {
          return json({ error: "INVALID_PARAMS" }, 400, cors);
        }
        const identity = await authenticateRequest(request, env);
        const clinic = await env.DB.prepare("SELECT * FROM clinics WHERE id = ? AND active = 1")
          .bind(clinicId)
          .first();
        if (!clinic) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        const [{ clinicMedia, doctorPhotos }, doctorsRes, clinicAvailRes, docAvailRes, myApptsRes] = await Promise.all([
          loadClinicMediaMap(env.DB, clinicId),
          env.DB.prepare("SELECT * FROM doctors WHERE clinic_id = ? AND is_removed = 0 ORDER BY doctor_id ASC")
            .bind(clinicId)
            .all(),
          env.DB.prepare("SELECT * FROM clinic_availability_plans WHERE clinic_id = ? ORDER BY date_key ASC")
            .bind(clinicId)
            .all(),
          env.DB.prepare("SELECT * FROM doctor_availability_plans WHERE clinic_id = ? ORDER BY date_key ASC")
            .bind(clinicId)
            .all(),
          env.DB.prepare("SELECT * FROM appointments WHERE booked_by_uid = ? ORDER BY operating_date DESC, created_at DESC LIMIT 100")
            .bind(identity.uid)
            .all()
        ]);

        let receptionists = [];
        let staffAppointments = [];
        let auditLogs = [];
        let patientDirectory = [];
        let voiceAlertLogs = [];
        let campaigns = [];
        let dailyClosures = [];

        if (membership.isStaff) {
          const apptsStmt = operatingDateFilter
            ? env.DB.prepare("SELECT * FROM appointments WHERE clinic_id = ? AND operating_date = ? ORDER BY queue_number ASC").bind(clinicId, operatingDateFilter)
            : env.DB.prepare("SELECT * FROM appointments WHERE clinic_id = ? ORDER BY operating_date DESC, queue_number ASC LIMIT 400").bind(clinicId);
          const [recRes, staffApptRes, auditRes, ptRes, voiceRes, campRes, closeRes] = await Promise.all([
            env.DB.prepare("SELECT * FROM receptionists WHERE clinic_id = ? ORDER BY receptionist_id ASC").bind(clinicId).all(),
            apptsStmt.all(),
            env.DB.prepare("SELECT * FROM audit_logs WHERE clinic_id = ? ORDER BY created_at DESC LIMIT 200").bind(clinicId).all(),
            env.DB.prepare("SELECT * FROM patient_directory WHERE clinic_id = ? ORDER BY updated_at DESC LIMIT 500").bind(clinicId).all(),
            env.DB.prepare("SELECT * FROM voice_alert_logs WHERE clinic_id = ? ORDER BY created_at DESC LIMIT 100").bind(clinicId).all(),
            env.DB.prepare("SELECT * FROM campaigns WHERE clinic_id = ? ORDER BY created_at DESC LIMIT 100").bind(clinicId).all(),
            env.DB.prepare("SELECT * FROM daily_register_closures WHERE clinic_id = ? ORDER BY operating_date DESC LIMIT 60").bind(clinicId).all()
          ]);
          receptionists = recRes.results || [];
          staffAppointments = staffApptRes.results || [];
          auditLogs = auditRes.results || [];
          patientDirectory = ptRes.results || [];
          voiceAlertLogs = voiceRes.results || [];
          campaigns = campRes.results || [];
          dailyClosures = closeRes.results || [];
        }

        return json(
          {
            clinic: formatClinicRecord(clinic, { includeSecrets: membership.isOwner, clinicMedia }),
            membership,
            doctors: (doctorsRes.results || []).map((d) => formatDoctorRecord(d, doctorPhotos)),
            receptionists,
            clinicAvailability: clinicAvailRes.results || [],
            doctorAvailability: docAvailRes.results || [],
            myAppointments: myApptsRes.results || [],
            staffAppointments,
            auditLogs,
            patientDirectory,
            voiceAlertLogs,
            campaigns,
            dailyClosures
          },
          200,
          cors
        );
      }

      const clinicAvailBatchMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/availability$/.exec(path);
      if (clinicAvailBatchMatch && request.method === "GET") {
        const clinicId = clinicAvailBatchMatch[1];
        const [clinicAvail, docAvail] = await Promise.all([
          env.DB.prepare("SELECT * FROM clinic_availability_plans WHERE clinic_id = ? ORDER BY date_key ASC")
            .bind(clinicId)
            .all(),
          env.DB.prepare("SELECT * FROM doctor_availability_plans WHERE clinic_id = ? ORDER BY date_key ASC")
            .bind(clinicId)
            .all()
        ]);
        return json(
          {
            clinicAvailability: clinicAvail.results || [],
            doctorAvailability: docAvail.results || []
          },
          200,
          cors
        );
      }

      if (clinicAvailBatchMatch && request.method === "PUT") {
        const clinicId = clinicAvailBatchMatch[1];
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const dates = Array.isArray(body.dates) ? body.dates.filter(validDate) : [];
        const status = String(body.status || "").trim().toUpperCase();
        if (dates.length === 0 || !status) return json({ error: "INVALID_PARAMS" }, 400, cors);

        const now = new Date().toISOString();
        const planGroupId = String(body.planGroupId || generateId("cplan"));
        for (const dateKey of dates) {
          await env.DB.prepare(
            `INSERT INTO clinic_availability_plans (
              clinic_id, date_key, status, return_date, plan_group_id, note, updated_by_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(clinic_id, date_key) DO UPDATE SET
              status = excluded.status,
              return_date = excluded.return_date,
              plan_group_id = excluded.plan_group_id,
              note = excluded.note,
              updated_by_uid = excluded.updated_by_uid,
              updated_at = excluded.updated_at`
          )
            .bind(clinicId, dateKey, status, String(body.returnDate || ""), planGroupId, String(body.note || ""), identity.uid, now, now)
            .run();
        }
        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: "OWNER",
          action: "CLINIC_AVAILABILITY_UPDATED",
          targetId: planGroupId,
          details: `Set ${dates.length} clinic date(s) to ${status}`,
          createdAt: now
        });
        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "AVAILABILITY_UPDATED", { summary: { dates, status } });
        return json({ updated: dates.length, planGroupId }, 200, cors);
      }

      if (clinicAvailBatchMatch && request.method === "DELETE") {
        const clinicId = clinicAvailBatchMatch[1];
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const dates = Array.isArray(body.dates) ? body.dates.filter(validDate) : [];
        if (dates.length === 0) return json({ error: "INVALID_PARAMS" }, 400, cors);

        for (const dateKey of dates) {
          await env.DB.prepare("DELETE FROM clinic_availability_plans WHERE clinic_id = ? AND date_key = ?")
            .bind(clinicId, dateKey)
            .run();
        }
        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "AVAILABILITY_UPDATED", { summary: { resetDates: dates } });
        return json({ deleted: dates.length }, 200, cors);
      }

      const clinicDoctorsMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors$/.exec(path);
      if (clinicDoctorsMatch && request.method === "GET") {
        const clinicId = clinicDoctorsMatch[1];
        const [{ doctorPhotos }, doctors] = await Promise.all([
          loadClinicMediaMap(env.DB, clinicId),
          env.DB.prepare(
            "SELECT * FROM doctors WHERE clinic_id = ? AND active = 1 AND is_removed = 0 ORDER BY doctor_id ASC"
          )
            .bind(clinicId)
            .all()
        ]);
        return json({ doctors: (doctors.results || []).map((d) => formatDoctorRecord(d, doctorPhotos)) }, 200, cors);
      }

      if (clinicDoctorsMatch && request.method === "POST") {
        const clinicId = clinicDoctorsMatch[1];
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const name = String(body.name || "").trim();
        const specialization = String(body.specialization || "").trim();
        if (!name || !specialization) return json({ error: "MISSING_REQUIRED_FIELDS" }, 400, cors);

        const existingRows = await env.DB.prepare("SELECT doctor_id FROM doctors WHERE clinic_id = ? AND is_removed = 0")
          .bind(clinicId)
          .all();
        const existingIds = (existingRows.results || []).map((r) => r.doctor_id);
        const doctorId = body.doctorId && validId(body.doctorId)
          ? body.doctorId.trim()
          : nextPrefixedId(existingIds, "DR");

        const existing = await env.DB.prepare("SELECT * FROM doctors WHERE clinic_id = ? AND doctor_id = ?")
          .bind(clinicId, doctorId)
          .first();
        const now = new Date().toISOString();
        const workingDays = Array.isArray(body.workingDays) && body.workingDays.length > 0 ? body.workingDays : [1, 2, 3, 4, 5, 6];
        const docUid = String(body.uid || existing?.uid || "").trim();

        await env.DB.prepare(
          `INSERT INTO doctors (
            clinic_id, id, doctor_id, uid, email, name, designation, specialization, qualification,
            contact_number, description, active, working_days_json, start_time, end_time,
            current_location_status, consultation_status, active_operating_date, current_queue_number,
            current_appointment_id, extended_hours_note, is_removed, removed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, '', '', 0, '', ?, ?)
          ON CONFLICT(clinic_id, doctor_id) DO UPDATE SET
            uid = excluded.uid,
            email = excluded.email,
            name = excluded.name,
            designation = excluded.designation,
            specialization = excluded.specialization,
            qualification = excluded.qualification,
            contact_number = excluded.contact_number,
            description = excluded.description,
            active = excluded.active,
            working_days_json = excluded.working_days_json,
            start_time = excluded.start_time,
            end_time = excluded.end_time,
            is_removed = 0,
            removed_at = '',
            updated_at = excluded.updated_at`
        )
          .bind(
            clinicId,
            doctorId,
            doctorId,
            docUid,
            String(body.email || existing?.email || "").trim().toLowerCase(),
            name,
            String(body.designation || "").trim(),
            specialization,
            String(body.qualification || "").trim(),
            String(body.contactNumber || "").trim(),
            String(body.description || "").trim(),
            body.active === false ? 0 : 1,
            JSON.stringify(workingDays),
            String(body.startTime || "09:00").trim(),
            String(body.endTime || "17:00").trim(),
            existing?.current_location_status || "IN_CLINIC",
            existing?.consultation_status || "NOT_STARTED",
            existing?.created_at || now,
            now
          )
          .run();

        if (docUid) {
          await env.DB.prepare(
            `INSERT INTO clinic_memberships (clinic_id, uid, is_owner, is_staff, is_doctor, is_receptionist, active, created_at, updated_at)
             VALUES (?, ?, 0, 1, 1, 0, ?, ?, ?)
             ON CONFLICT(clinic_id, uid) DO UPDATE SET
               is_staff = 1, is_doctor = 1, active = excluded.active, updated_at = excluded.updated_at`
          )
            .bind(clinicId, docUid, body.active === false ? 0 : 1, now, now)
            .run();
        }

        if (body.photoImageData !== undefined) {
          await syncClinicMedia(env.DB, clinicId, "DOCTOR_PHOTO", doctorId, body.photoImageData, now);
        }

        if (!existing) {
          await insertAuditLog(env.DB, {
            clinicId,
            actorUid: identity.uid,
            actorRole: "OWNER",
            action: "DOCTOR_CREATED",
            targetId: doctorId,
            details: `Added doctor ${name} (${doctorId})`,
            createdAt: now
          });
        }

        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "DOCTORS_UPDATED", { doctorId });
        const saved = await env.DB.prepare("SELECT * FROM doctors WHERE clinic_id = ? AND doctor_id = ?").bind(clinicId, doctorId).first();
        const { doctorPhotos } = await loadClinicMediaMap(env.DB, clinicId);
        return json({ doctor: formatDoctorRecord(saved, doctorPhotos) }, existing ? 200 : 201, cors);
      }

      const doctorActiveMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors\/([A-Za-z0-9_-]{1,128})\/active$/.exec(path);
      if (doctorActiveMatch && request.method === "PATCH") {
        const [, clinicId, doctorId] = doctorActiveMatch;
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const active = body.active ? 1 : 0;
        const now = new Date().toISOString();
        const doc = await env.DB.prepare("SELECT * FROM doctors WHERE clinic_id = ? AND doctor_id = ?").bind(clinicId, doctorId).first();
        if (!doc) return json({ error: "DOCTOR_NOT_FOUND" }, 404, cors);

        await env.DB.prepare("UPDATE doctors SET active = ?, updated_at = ? WHERE clinic_id = ? AND doctor_id = ?")
          .bind(active, now, clinicId, doctorId)
          .run();

        if (doc.uid) {
          await env.DB.prepare("UPDATE clinic_memberships SET active = ?, is_doctor = ?, updated_at = ? WHERE clinic_id = ? AND uid = ?")
            .bind(active, active, now, clinicId, doc.uid)
            .run();
        }

        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: "OWNER",
          action: active ? "DOCTOR_ACTIVATED" : "DOCTOR_DEACTIVATED",
          targetId: doctorId,
          details: `${doc.name} marked ${active ? "active" : "inactive"}`,
          createdAt: now
        });
        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "DOCTORS_UPDATED", { doctorId });
        return json({ doctorId, active: Boolean(active) }, 200, cors);
      }

      const doctorDocMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors\/([A-Za-z0-9_-]{1,128})$/.exec(path);
      if (doctorDocMatch && request.method === "DELETE") {
        const [, clinicId, doctorId] = doctorDocMatch;
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const doc = await env.DB.prepare("SELECT * FROM doctors WHERE clinic_id = ? AND doctor_id = ? AND is_removed = 0")
          .bind(clinicId, doctorId)
          .first();
        if (!doc) return json({ error: "DOCTOR_NOT_FOUND" }, 404, cors);

        const activeAppt = await env.DB.prepare(
          "SELECT id FROM appointments WHERE clinic_id = ? AND doctor_id = ? AND queue_status IN ('WAITING', 'IN_CONSULTATION') LIMIT 1"
        )
          .bind(clinicId, doctorId)
          .first();
        if (activeAppt) {
          return json({ error: "DOCTOR_HAS_ACTIVE_APPOINTMENTS" }, 409, cors);
        }

        const now = new Date().toISOString();
        await env.DB.prepare(
          "UPDATE doctors SET is_removed = 1, active = 0, removed_at = ?, updated_at = ? WHERE clinic_id = ? AND doctor_id = ?"
        )
          .bind(now, now, clinicId, doctorId)
          .run();

        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: "OWNER",
          action: "DOCTOR_REMOVED",
          targetId: doctorId,
          details: `Removed doctor ${doc.name} (${doctorId})`,
          createdAt: now
        });
        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "DOCTORS_UPDATED", { doctorId });
        return json({ removed: true, doctorId }, 200, cors);
      }

      const doctorLocationMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors\/([A-Za-z0-9_-]{1,128})\/location$/.exec(path);
      if (doctorLocationMatch && request.method === "PATCH") {
        const [, clinicId, doctorId] = doctorLocationMatch;
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const payload = { clinicId, doctorId, locationStatus: body.locationStatus || body.status };
        const res = await callDoMethod(
          env,
          clinicId,
          "updateDoctorLocation",
          [identity, payload],
          "/doctor-location",
          { identity, ...payload }
        );
        return json({ updated: res.data }, 200, cors);
      }

      const doctorAvailListMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/doctors\/([A-Za-z0-9_-]{1,128})\/availability$/.exec(path);
      if (doctorAvailListMatch && request.method === "PUT") {
        const [, clinicId, doctorId] = doctorAvailListMatch;
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        const doc = await env.DB.prepare("SELECT * FROM doctors WHERE clinic_id = ? AND doctor_id = ? AND is_removed = 0")
          .bind(clinicId, doctorId)
          .first();
        if (!doc) return json({ error: "DOCTOR_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner && !(membership.isDoctor && doc.uid === identity.uid)) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const body = await parseJsonBody(request);
        const dates = Array.isArray(body.dates) ? body.dates.filter(validDate) : [];
        const status = String(body.status || "").trim().toUpperCase();
        if (dates.length === 0 || !status) return json({ error: "INVALID_PARAMS" }, 400, cors);

        const now = new Date().toISOString();
        const planGroupId = String(body.planGroupId || generateId("dplan"));
        for (const dateKey of dates) {
          await env.DB.prepare(
            `INSERT INTO doctor_availability_plans (
              clinic_id, id, doctor_id, date_key, status, return_date, plan_group_id, note, updated_by_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(clinic_id, doctor_id, date_key) DO UPDATE SET
              status = excluded.status,
              return_date = excluded.return_date,
              plan_group_id = excluded.plan_group_id,
              note = excluded.note,
              updated_by_uid = excluded.updated_by_uid,
              updated_at = excluded.updated_at`
          )
            .bind(
              clinicId,
              `${doctorId}_${dateKey}`,
              doctorId,
              dateKey,
              status,
              String(body.returnDate || ""),
              planGroupId,
              String(body.note || ""),
              identity.uid,
              now,
              now
            )
            .run();
        }
        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: membership.clinicRole || "DOCTOR",
          action: "DOCTOR_AVAILABILITY_UPDATED",
          targetId: doctorId,
          details: `Updated ${dates.length} date(s) for ${doctorId} -> ${status}`,
          createdAt: now
        });
        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "AVAILABILITY_UPDATED", { doctorId, summary: { dates, status } });
        return json({ updated: dates.length, doctorId, planGroupId }, 200, cors);
      }

      if (doctorAvailListMatch && request.method === "DELETE") {
        const [, clinicId, doctorId] = doctorAvailListMatch;
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        const doc = await env.DB.prepare("SELECT * FROM doctors WHERE clinic_id = ? AND doctor_id = ? AND is_removed = 0")
          .bind(clinicId, doctorId)
          .first();
        if (!doc) return json({ error: "DOCTOR_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner && !(membership.isDoctor && doc.uid === identity.uid)) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const body = await parseJsonBody(request);
        const dates = Array.isArray(body.dates) ? body.dates.filter(validDate) : [];
        if (dates.length === 0) return json({ error: "INVALID_PARAMS" }, 400, cors);

        for (const dateKey of dates) {
          await env.DB.prepare("DELETE FROM doctor_availability_plans WHERE clinic_id = ? AND doctor_id = ? AND date_key = ?")
            .bind(clinicId, doctorId, dateKey)
            .run();
        }
        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "AVAILABILITY_UPDATED", { doctorId, summary: { resetDates: dates } });
        return json({ deleted: dates.length, doctorId }, 200, cors);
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

      const receptionistsMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/receptionists$/.exec(path);
      if (receptionistsMatch && request.method === "POST") {
        const clinicId = receptionistsMatch[1];
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const name = String(body.name || "").trim();
        const email = String(body.email || "").trim().toLowerCase();
        if (!name || !email) return json({ error: "MISSING_REQUIRED_FIELDS" }, 400, cors);

        const existingRows = await env.DB.prepare("SELECT receptionist_id FROM receptionists WHERE clinic_id = ?")
          .bind(clinicId)
          .all();
        const receptionistId = body.receptionistId && validId(body.receptionistId)
          ? body.receptionistId.trim()
          : nextPrefixedId((existingRows.results || []).map((r) => r.receptionist_id), "REC");

        const existing = await env.DB.prepare("SELECT * FROM receptionists WHERE clinic_id = ? AND receptionist_id = ?")
          .bind(clinicId, receptionistId)
          .first();
        const now = new Date().toISOString();
        const recUid = String(body.uid || existing?.uid || "").trim();

        await env.DB.prepare(
          `INSERT INTO receptionists (
            clinic_id, id, receptionist_id, uid, name, email, contact_number, active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(clinic_id, receptionist_id) DO UPDATE SET
            uid = excluded.uid,
            name = excluded.name,
            email = excluded.email,
            contact_number = excluded.contact_number,
            active = excluded.active,
            updated_at = excluded.updated_at`
        )
          .bind(
            clinicId,
            receptionistId,
            receptionistId,
            recUid,
            name,
            email,
            String(body.contactNumber || "").trim(),
            body.active === false ? 0 : 1,
            existing?.created_at || now,
            now
          )
          .run();

        if (recUid) {
          await env.DB.prepare(
            `INSERT INTO clinic_memberships (clinic_id, uid, is_owner, is_staff, is_doctor, is_receptionist, active, created_at, updated_at)
             VALUES (?, ?, 0, 1, 0, 1, ?, ?, ?)
             ON CONFLICT(clinic_id, uid) DO UPDATE SET
               is_staff = 1, is_receptionist = 1, active = excluded.active, updated_at = excluded.updated_at`
          )
            .bind(clinicId, recUid, body.active === false ? 0 : 1, now, now)
            .run();
        }

        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: "OWNER",
          action: existing ? "RECEPTIONIST_UPDATED" : "RECEPTIONIST_CREATED",
          targetId: receptionistId,
          details: `${existing ? "Updated" : "Added"} receptionist ${name} (${email})`,
          createdAt: now
        });

        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "RECEPTIONISTS_UPDATED", {});
        const saved = await env.DB.prepare("SELECT * FROM receptionists WHERE clinic_id = ? AND receptionist_id = ?")
          .bind(clinicId, receptionistId)
          .first();
        return json({ receptionist: saved }, existing ? 200 : 201, cors);
      }

      const receptionistActiveMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/receptionists\/([A-Za-z0-9_-]{1,128})\/active$/.exec(path);
      if (receptionistActiveMatch && request.method === "PATCH") {
        const [, clinicId, receptionistId] = receptionistActiveMatch;
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const active = body.active ? 1 : 0;
        const now = new Date().toISOString();
        const rec = await env.DB.prepare("SELECT * FROM receptionists WHERE clinic_id = ? AND receptionist_id = ?")
          .bind(clinicId, receptionistId)
          .first();
        if (!rec) return json({ error: "NOT_FOUND" }, 404, cors);

        await env.DB.prepare("UPDATE receptionists SET active = ?, updated_at = ? WHERE clinic_id = ? AND receptionist_id = ?")
          .bind(active, now, clinicId, receptionistId)
          .run();

        if (rec.uid) {
          await env.DB.prepare("UPDATE clinic_memberships SET active = ?, is_receptionist = ?, updated_at = ? WHERE clinic_id = ? AND uid = ?")
            .bind(active, active, now, clinicId, rec.uid)
            .run();
        }
        await syncDoFromD1(env, clinicId);
        await broadcastDoEvent(env, clinicId, "RECEPTIONISTS_UPDATED", {});
        return json({ receptionistId, active: Boolean(active) }, 200, cors);
      }

      const patientRestoreMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/patients\/restore$/.exec(path);
      if (patientRestoreMatch && request.method === "POST") {
        const clinicId = patientRestoreMatch[1];
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const patients = Array.isArray(body.patients) ? body.patients : [];
        const now = new Date().toISOString();
        let restored = 0;
        for (const p of patients) {
          const patientId = String(p?.patientId || p?.id || generateId("pt")).trim();
          const name = String(p?.name || "").trim();
          const mobileNumber = String(p?.mobileNumber || "").trim();
          if (!name || !mobileNumber) continue;
          await env.DB.prepare(
            `INSERT INTO patient_directory (
              clinic_id, id, patient_id, name, mobile_number, village, registration_date,
              last_visit_date, whatsapp_consent, whatsapp_consent_date, record_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(clinic_id, id) DO UPDATE SET
              name = excluded.name,
              mobile_number = excluded.mobile_number,
              village = excluded.village,
              last_visit_date = excluded.last_visit_date,
              whatsapp_consent = excluded.whatsapp_consent,
              whatsapp_consent_date = excluded.whatsapp_consent_date,
              updated_at = excluded.updated_at`
          )
            .bind(
              clinicId,
              patientId,
              patientId,
              name,
              mobileNumber,
              String(p?.village || "").trim(),
              String(p?.registrationDate || "").trim(),
              String(p?.lastVisitDate || "").trim(),
              p?.whatsappConsent ? 1 : 0,
              String(p?.whatsappConsentDate || "").trim(),
              String(p?.recordStatus || "ACTIVE").trim(),
              now,
              now
            )
            .run();
          restored += 1;
        }
        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: "OWNER",
          action: "DRIVE_BACKUP_RESTORED",
          targetId: clinicId,
          details: `Restored ${restored} patient record(s)`,
          createdAt: now
        });
        return json({ restored }, 200, cors);
      }

      const campaignsMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/campaigns$/.exec(path);
      if (campaignsMatch && request.method === "POST") {
        const clinicId = campaignsMatch[1];
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const title = String(body.title || "").trim();
        const messageText = String(body.messageText || "").trim();
        if (!title || !messageText) return json({ error: "MISSING_REQUIRED_FIELDS" }, 400, cors);

        const now = new Date().toISOString();
        const campaignId = generateId("camp");
        const recipientCount = Math.max(0, Number(body.recipientCount || 0) || 0);
        await env.DB.prepare(
          `INSERT INTO campaigns (clinic_id, id, campaign_type, title, message_text, target_village, recipient_count, sent_at, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            clinicId,
            campaignId,
            String(body.campaignType || "APPOINTMENT_REMINDER"),
            title,
            messageText,
            String(body.targetVillage || "ALL"),
            recipientCount,
            now,
            String(body.status || "SENT"),
            now
          )
          .run();

        await insertAuditLog(env.DB, {
          clinicId,
          actorUid: identity.uid,
          actorRole: "OWNER",
          action: "CAMPAIGN_SENT",
          targetId: campaignId,
          details: `${title} (${recipientCount} recipients)`,
          createdAt: now
        });
        return json({ campaignId, status: "SENT" }, 201, cors);
      }

      const voiceAlertsMatch = /^\/v1\/clinics\/([A-Za-z0-9_-]{1,128})\/voice-alerts$/.exec(path);
      if (voiceAlertsMatch && request.method === "POST") {
        const clinicId = voiceAlertsMatch[1];
        const identity = await authenticateRequest(request, env);
        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) return json({ error: "FORBIDDEN" }, 403, cors);

        const body = await parseJsonBody(request);
        const alerts = Array.isArray(body.alerts) ? body.alerts : body.appointmentId ? [body] : [];
        if (alerts.length === 0) return json({ error: "INVALID_PARAMS" }, 400, cors);

        const now = new Date().toISOString();
        const createdIds = [];
        for (const item of alerts) {
          const alertId = generateId("va");
          const apptId = String(item.appointmentId || "").trim();
          const pos = Math.max(0, Math.min(10, Number(item.queuePosition || 1) || 1));
          const text = String(item.announcementText || "").trim();
          if (!apptId || !text) continue;
          await env.DB.prepare(
            `INSERT INTO voice_alert_logs (
              clinic_id, id, appointment_id, doctor_id, patient_name, mobile_number, queue_number,
              queue_label, queue_position, announcement_text, delivery_status, audio_played_locally,
              fcm_dispatched, timestamp, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
            .bind(
              clinicId,
              alertId,
              apptId,
              String(item.doctorId || ""),
              String(item.patientName || "Patient"),
              String(item.mobileNumber || ""),
              Number(item.queueNumber || 0) || 0,
              String(item.queueLabel || ""),
              pos,
              text,
              String(item.deliveryStatus || "DISPATCHED"),
              item.audioPlayedLocally ? 1 : 0,
              0,
              now,
              now
            )
            .run();
          await env.DB.prepare(
            "UPDATE appointments SET last_voice_alert_at = ?, voice_alert_position = ?, voice_alert_event_id = ?, updated_at = ? WHERE clinic_id = ? AND id = ?"
          )
            .bind(now, pos, alertId, now, clinicId, apptId)
            .run();
          createdIds.push(alertId);
        }

        await broadcastDoEvent(env, clinicId, "VOICE_ALERT", {
          doctorId: String(alerts[0]?.doctorId || ""),
          operatingDate: String(alerts[0]?.operatingDate || ""),
          summary: { alertIds: createdIds }
        });
        return json({ dispatched: createdIds.length, alertIds: createdIds }, 201, cors);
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
          if (typeof room.ensureHydrated === "function") await room.ensureHydrated(clinicId);
          const snapshot = await room.getDoctorQueueSnapshot(operatingDate, doctorId);
          return json({ snapshot }, 200, cors);
        }
        return room.fetch(
          new Request(
            `https://internal/snapshot?clinicId=${encodeURIComponent(clinicId)}&operatingDate=${encodeURIComponent(operatingDate)}&doctorId=${encodeURIComponent(doctorId)}`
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
          if (!result?.bookingConfirmed) {
            throw new Error(result?.error || "ONLINE_BOOKING_FAILED");
          }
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
          if (!result?.bookingConfirmed) {
            throw new Error(result?.error || "WALK_IN_BOOKING_FAILED");
          }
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

        const res = await callDoMethod(
          env,
          clinicId,
          "reassignAppointment",
          [identity, clinicId, body],
          "/reassign",
          { identity, clinicId, input: body }
        );
        return json({ reassignment: res.data }, 200, cors);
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

        const res = await callDoMethod(
          env,
          clinicId,
          "callNextPatient",
          [identity, body],
          "/call-next",
          { identity, ...body }
        );
        return json({ called: res.data }, 200, cors);
      }

      // Start Consultation: POST /v1/queue/start-consultation
      if (path === "/v1/queue/start-consultation" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) return json({ error: "FORBIDDEN" }, 403, cors);

        const res = await callDoMethod(
          env,
          clinicId,
          "startConsultation",
          [identity, body],
          "/start-consultation",
          { identity, ...body }
        );
        return json({ consultation: res.data }, 200, cors);
      }

      // Complete Consultation: POST /v1/queue/complete-consultation
      if (path === "/v1/queue/complete-consultation" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) return json({ error: "FORBIDDEN" }, 403, cors);

        const res = await callDoMethod(
          env,
          clinicId,
          "completeConsultation",
          [identity, body],
          "/complete-consultation",
          { identity, ...body }
        );
        return json({ consultation: res.data }, 200, cors);
      }

      // Update Consultation Session State: POST /v1/queue/session-state
      if (path === "/v1/queue/session-state" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) return json({ error: "FORBIDDEN" }, 403, cors);

        const res = await callDoMethod(
          env,
          clinicId,
          "updateSessionState",
          [identity, body],
          "/session-state",
          { identity, ...body }
        );
        return json({ session: res.data }, 200, cors);
      }

      // Mark Patient Absent: POST /v1/queue/mark-absent
      if (path === "/v1/queue/mark-absent" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) return json({ error: "FORBIDDEN" }, 403, cors);

        const res = await callDoMethod(
          env,
          clinicId,
          "markAbsent",
          [identity, body],
          "/mark-absent",
          { identity, ...body }
        );
        return json({ appointment: res.data }, 200, cors);
      }

      // Mark Absent Returned: POST /v1/queue/mark-absent-returned
      if (path === "/v1/queue/mark-absent-returned" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) return json({ error: "FORBIDDEN" }, 403, cors);

        const res = await callDoMethod(
          env,
          clinicId,
          "markAbsentReturned",
          [identity, body],
          "/mark-absent-returned",
          { identity, ...body }
        );
        return json({ appointment: res.data }, 200, cors);
      }

      // Toggle Emergency Priority: POST /v1/queue/toggle-emergency
      if (path === "/v1/queue/toggle-emergency" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isStaff) return json({ error: "FORBIDDEN" }, 403, cors);

        const res = await callDoMethod(
          env,
          clinicId,
          "toggleEmergencyPriority",
          [identity, body],
          "/toggle-emergency",
          { identity, ...body }
        );
        return json({ appointment: res.data }, 200, cors);
      }

      // Verify Arrival & Payment: POST /v1/appointments/verify-payment
      if (path === "/v1/appointments/verify-payment" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);
        if (!membership.isOwner && !membership.isReceptionist) {
          return json({ error: "FORBIDDEN" }, 403, cors);
        }

        const res = await callDoMethod(
          env,
          clinicId,
          "verifyArrivalAndPayment",
          [identity, body],
          "/verify-payment",
          { identity, ...body }
        );
        return json({ appointment: res.data }, 200, cors);
      }

      // Mark UPI Payment Initiated: POST /v1/appointments/mark-upi-initiated
      if (path === "/v1/appointments/mark-upi-initiated" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);

        const res = await callDoMethod(
          env,
          clinicId,
          "markUpiPaymentInitiated",
          [identity, body],
          "/mark-upi-initiated",
          { identity, ...body }
        );
        return json({ appointment: res.data }, 200, cors);
      }

      // Cancel Appointment: POST /v1/appointments/cancel
      if (path === "/v1/appointments/cancel" && request.method === "POST") {
        const identity = await authenticateRequest(request, env);
        const body = await parseJsonBody(request);
        const clinicId = body.clinicId;
        if (!validId(clinicId)) return json({ error: "INVALID_CLINIC" }, 400, cors);

        const membership = await getClinicMembership(env.DB, clinicId, identity.uid);
        if (!membership.clinicExists) return json({ error: "CLINIC_NOT_FOUND" }, 404, cors);

        const res = await callDoMethod(
          env,
          clinicId,
          "cancelAppointment",
          [identity, body],
          "/cancel-appointment",
          { identity, ...body }
        );
        return json({ appointment: res.data }, 200, cors);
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
          "REFRESH_TOKEN_EXPIRED",
          "INVALID_REFRESH_TOKEN",
          "INVALID_REFRESH_TOKEN_FORMAT",
          "USER_UNAVAILABLE"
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
          "LICENSE_NOT_ACTIVE",
          "WRONG_PROJECT",
          "INVALID_PROJECT_ID",
          "CLINIC_PROJECT_ID_MISSING",
          "IDENTITY_PROOF_VERIFICATION_FAILED",
          "MANDATORY_ACCOUNT_IDENTITY_MISMATCH"
        ].includes(code) ? 403 :
        ["CLINIC_NOT_FOUND", "APPOINTMENT_NOT_FOUND", "DOCTOR_NOT_FOUND", "NOT_FOUND", "INVITATION_NOT_FOUND", "USER_NOT_FOUND"].includes(code) ? 404 :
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
          "INVALID_INVITATION_REQUEST",
          "INVALID_INVITATION_ROLE",
          "INVALID_INVITATION_TOKEN",
          "INVALID_RESET_REQUEST",
          "INVALID_RESET_TOKEN",
          "INVALID_CLAIM_REQUEST",
          "INVALID_CLAIM_TOKEN",
          "MISSING_REQUIRED_FIELDS",
          "INVALID_OR_EXPIRED_RESET_TOKEN",
          "INVALID_OR_EXPIRED_CLAIM_TOKEN",
          "INVALID_OR_EXPIRED_INVITATION",
          "NO_WAITING_PATIENTS",
          "APPOINTMENT_NOT_ACTIVE"
        ].includes(code) ? 400 :
        [
          "EMAIL_ALREADY_REGISTERED",
          "REGISTRATION_FAILED",
          "DUPLICATE_ACCOUNT_CONFLICT",
          "CLINIC_ALREADY_EXISTS",
          "DOCTOR_HAS_ACTIVE_APPOINTMENTS",
          "DAILY_CAPACITY_FULL",
          "OUTBOX_PENDING_FOR_DAILY_CLOSE",
          "DOCTOR_ALREADY_IN_CONSULTATION",
          "APPOINTMENT_ALREADY_COMPLETED"
        ].includes(code) ? 409 :
        code === "TOO_MANY_REQUESTS" ? 429 :
        code === "LICENSE_SERVICE_UNAVAILABLE" ? 503 :
        code === "SECURE_JWT_SECRET_REQUIRED" ? 500 :
        500;

      return json({ error: code }, status, cors);
    }
  }
};
