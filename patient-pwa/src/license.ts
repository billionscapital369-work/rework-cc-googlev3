export type PwaSessionOutcome =
  | { kind: "refresh"; customToken: string }
  | { kind: "active"; licenseType: string | null; expiresAt: string | number | null }
  | { kind: "blocked"; status: string; title: string; message: string; temporary: boolean };

function parseExpiryMillis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 10_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function buildBlockedOutcome(
  status: string,
  expiresAt: string | number | null,
  temporary = false
): PwaSessionOutcome {
  switch (status) {
    case "PAUSED":
      return {
        kind: "blocked",
        status,
        title: "Clinic licence paused",
        message: "This clinic's licence is currently paused. Online bookings are temporarily unavailable.",
        temporary: false
      };
    case "EXPIRED": {
      const expiryMs = parseExpiryMillis(expiresAt);
      const formatted = expiryMs
        ? ` (expired on ${new Date(expiryMs).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })})`
        : "";
      return {
        kind: "blocked",
        status,
        title: "Clinic licence expired",
        message: `This clinic's licence has expired${formatted}. Please contact the clinic directly.`,
        temporary: false
      };
    }
    case "NOT_FOUND":
      return {
        kind: "blocked",
        status,
        title: "Clinic licence not registered",
        message: "No active licence registration was found for this clinic.",
        temporary: false
      };
    case "WRONG_PROJECT":
      return {
        kind: "blocked",
        status,
        title: "Clinic configuration mismatch",
        message: "This patient portal does not match the licensed clinic Firebase project.",
        temporary: false
      };
    default:
      return {
        kind: "blocked",
        status,
        title: temporary ? "Clinic connection unavailable" : "Licence verification required",
        message: temporary
          ? "Unable to reach the ClinicQueue licence service. Check your internet connection and retry."
          : `Clinic licence is not active (${status}). Online booking is disabled until verified.`,
        temporary
      };
  }
}

export function evaluatePwaSessionResponse(
  httpStatus: number,
  rawPayload: unknown,
  nowMillis: number = Date.now()
): PwaSessionOutcome {
  const payload =
    rawPayload && typeof rawPayload === "object" ? (rawPayload as Record<string, unknown>) : {};

  if (httpStatus >= 200 && httpStatus < 300) {
    const customToken =
      typeof payload.customToken === "string" && payload.customToken.trim().length > 0
        ? payload.customToken.trim()
        : null;
    if (customToken) {
      const parts = customToken.split(".");
      if (parts.length !== 3 || parts.some(part => part.length === 0)) {
        return buildBlockedOutcome("UNAVAILABLE", null, true);
      }
      return { kind: "refresh", customToken };
    }

    const licensed = payload.licensed === true;
    const rawStatus =
      typeof payload.status === "string" && payload.status.trim()
        ? payload.status.trim().toUpperCase()
        : licensed
          ? "ACTIVE"
          : "INVALID";
    const licenseType =
      typeof payload.licenseType === "string" && payload.licenseType.trim()
        ? payload.licenseType.trim().toUpperCase()
        : null;
    const expiresAt =
      licenseType === "LIFETIME"
        ? null
        : typeof payload.expiresAt === "string" || typeof payload.expiresAt === "number"
          ? payload.expiresAt
          : null;

    if (!licensed || rawStatus !== "ACTIVE") {
      return buildBlockedOutcome(rawStatus, expiresAt, false);
    }

    if (licenseType === "TRIAL") {
      const expiryMs = parseExpiryMillis(expiresAt);
      if (expiryMs === null || expiryMs <= nowMillis) {
        return buildBlockedOutcome("EXPIRED", expiresAt, false);
      }
    }

    return { kind: "active", licenseType, expiresAt };
  }

  if (httpStatus === 401 || httpStatus === 403) {
    const rawError =
      typeof payload.error === "string" ? payload.error.trim().toUpperCase() : "";
    const rawStatus =
      typeof payload.status === "string" ? payload.status.trim().toUpperCase() : "";
    const status =
      rawStatus && rawStatus !== "NULL"
        ? rawStatus
        : rawError === "LICENSE_PAUSED"
          ? "PAUSED"
          : rawError === "LICENSE_EXPIRED"
            ? "EXPIRED"
            : rawError === "LICENSE_NOT_FOUND"
              ? "NOT_FOUND"
              : rawError || "LICENSE_NOT_ACTIVE";
    const expiresAt =
      typeof payload.expiresAt === "string" || typeof payload.expiresAt === "number"
        ? payload.expiresAt
        : null;
    return buildBlockedOutcome(status, expiresAt, false);
  }

  return buildBlockedOutcome(`HTTP_${httpStatus}`, null, true);
}

export async function verifyPwaSessionWithApi(params: {
  clinicApiUrl: string;
  idToken: string;
  projectId: string;
  fetchImpl?: typeof fetch;
}): Promise<PwaSessionOutcome> {
  const doFetch = params.fetchImpl ?? fetch;
  try {
    const response = await doFetch(params.clinicApiUrl + "/v1/session", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + params.idToken,
        "Content-Type": "application/json"
      },
      signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(12000)
        : undefined,
      body: JSON.stringify({ projectId: params.projectId })
    });
    const rawText = await response.text();
    let parsed: unknown = {};
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = {};
      }
    }
    return evaluatePwaSessionResponse(response.status, parsed);
  } catch {
    return buildBlockedOutcome("NETWORK_ERROR", null, true);
  }
}
