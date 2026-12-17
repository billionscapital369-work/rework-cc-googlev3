/**
 * ClinicQueue — Master Licence Verification Client for Cloudflare Backend
 *
 * Strictly matches the authoritative Master Licence Worker contract used by
 * `clinic-api/src/license-core.js`:
 *   POST ${MASTER_LICENSE_API_URL}
 *   Body: { "projectId": "<CLINIC_PROJECT_ID>" }
 *
 * Fails closed on:
 *   - Missing or placeholder CLINIC_PROJECT_ID / MASTER_LICENSE_API_URL
 *   - Non-HTTPS MASTER_LICENSE_API_URL
 *   - Project ID mismatch (WRONG_PROJECT)
 *   - Network errors, timeouts, non-200 HTTP responses, malformed JSON
 *   - PAUSED / EXPIRED / NOT_FOUND / INVALID / expired TRIAL licences
 */

export function parseMasterExpiryMillis(value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 0 && value < 10_000_000_000 ? value * 1000 : value;
    return ms > 0 ? ms : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "object") {
    const seconds = Number(value.seconds ?? value._seconds);
    if (Number.isFinite(seconds) && seconds > 0) {
      const nanos = Number(value.nanoseconds ?? value._nanoseconds ?? 0);
      return seconds * 1000 + Math.floor((Number.isFinite(nanos) ? nanos : 0) / 1_000_000);
    }
  }
  return null;
}

export function resolveMasterLicenseResult(result, now = Date.now()) {
  if (!result || typeof result !== "object") {
    return {
      licensed: false,
      status: "INVALID",
      licenseType: null,
      expiresAt: null,
      code: "LICENSE_NOT_ACTIVE"
    };
  }
  const rawStatus = typeof result.status === "string" ? result.status.trim().toUpperCase() : "";
  const rawType = typeof result.licenseType === "string" ? result.licenseType.trim().toUpperCase() : "";
  const licenseType = rawType === "TRIAL" || rawType === "LIFETIME" ? rawType : (rawType || null);
  const rawExpiresAt = result.expiresAt ?? null;
  const expiresAtMillis = parseMasterExpiryMillis(rawExpiresAt);
  const expiresAt = licenseType === "LIFETIME"
    ? null
    : (typeof rawExpiresAt === "string" && rawExpiresAt.trim()
        ? rawExpiresAt.trim()
        : (expiresAtMillis ? new Date(expiresAtMillis).toISOString() : null));

  if (result.valid === true && rawStatus === "ACTIVE") {
    if (licenseType === "TRIAL") {
      if (!expiresAtMillis || expiresAtMillis <= now) {
        return {
          licensed: false,
          status: "EXPIRED",
          licenseType: "TRIAL",
          expiresAt,
          code: "LICENSE_EXPIRED"
        };
      }
      return {
        licensed: true,
        status: "ACTIVE",
        licenseType: "TRIAL",
        expiresAt,
        code: null
      };
    }
    if (licenseType === "LIFETIME") {
      return {
        licensed: true,
        status: "ACTIVE",
        licenseType: "LIFETIME",
        expiresAt: null,
        code: null
      };
    }
    if (expiresAtMillis && expiresAtMillis <= now) {
      return {
        licensed: false,
        status: "EXPIRED",
        licenseType,
        expiresAt,
        code: "LICENSE_EXPIRED"
      };
    }
    return {
      licensed: true,
      status: "ACTIVE",
      licenseType,
      expiresAt,
      code: null
    };
  }

  const status = rawStatus || (result.valid === false ? "INVALID" : "UNKNOWN");
  const code = status === "PAUSED"
    ? "LICENSE_PAUSED"
    : status === "EXPIRED"
      ? "LICENSE_EXPIRED"
      : status === "NOT_FOUND"
        ? "LICENSE_NOT_FOUND"
        : status === "INVALID_PROJECT_ID" || status === "INVALID_REQUEST"
          ? "INVALID_PROJECT_ID"
          : "LICENSE_NOT_ACTIVE";

  return {
    licensed: false,
    status,
    licenseType,
    expiresAt,
    code
  };
}

export class LicenseRejectionError extends Error {
  constructor(code, details) {
    super(code);
    this.name = "LicenseRejectionError";
    this.details = details;
  }
}

export async function fetchAndVerifyMasterLicense(env, {
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  requestedProjectId = null
} = {}) {
  const configuredProjectId = typeof env?.CLINIC_PROJECT_ID === "string" ? env.CLINIC_PROJECT_ID.trim() : "";
  const masterUrl = typeof env?.MASTER_LICENSE_API_URL === "string" ? env.MASTER_LICENSE_API_URL.trim() : "";
  if (!configuredProjectId) {
    throw new LicenseRejectionError("CLINIC_PROJECT_ID_MISSING", {
      licensed: false,
      status: "INVALID",
      licenseType: null,
      expiresAt: null
    });
  }
  if (!masterUrl) {
    throw new Error("LICENSE_SERVICE_UNAVAILABLE");
  }
  try {
    const parsedUrl = new URL(masterUrl);
    if (parsedUrl.protocol !== "https:") {
      throw new Error("LICENSE_SERVICE_UNAVAILABLE");
    }
  } catch {
    throw new Error("LICENSE_SERVICE_UNAVAILABLE");
  }

  if (
    requestedProjectId != null &&
    String(requestedProjectId).trim() !== "" &&
    String(requestedProjectId).trim() !== configuredProjectId
  ) {
    throw new LicenseRejectionError("WRONG_PROJECT", {
      licensed: false,
      status: "WRONG_PROJECT",
      licenseType: null,
      expiresAt: null
    });
  }

  let response;
  try {
    response = await fetchImpl(masterUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: configuredProjectId }),
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    throw new Error("LICENSE_SERVICE_UNAVAILABLE");
  }

  if (!response.ok) {
    throw new Error("LICENSE_SERVICE_UNAVAILABLE");
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("LICENSE_SERVICE_UNAVAILABLE");
  }

  if (payload?.projectId && String(payload.projectId).trim() !== configuredProjectId) {
    throw new LicenseRejectionError("WRONG_PROJECT", {
      licensed: false,
      status: "WRONG_PROJECT",
      licenseType: null,
      expiresAt: null,
      projectId: String(payload.projectId).trim()
    });
  }

  const resolved = resolveMasterLicenseResult(payload, now);
  if (!resolved.licensed) {
    throw new LicenseRejectionError(resolved.code || "LICENSE_NOT_ACTIVE", resolved);
  }
  return {
    ...resolved,
    projectId: configuredProjectId
  };
}
