export interface LicensedSession {
  active: boolean;
  status: string;
  licenseType: string | null;
  expiresAtMillis: number | null;
  expiresAtHasTime: boolean;
}

export type LicenceVerificationOutcome =
  | { kind: 'ACTIVE'; session: LicensedSession }
  | { kind: 'REFRESH_TOKEN_REQUIRED'; customToken: string }
  | {
      kind: 'REJECTED';
      status: string;
      licenseType: string | null;
      expiresAtMillis: number | null;
      expiresAtHasTime: boolean;
      message: string;
    }
  | { kind: 'TEMPORARY_FAILURE'; message: string };

export interface LicenceDisplayState {
  badgeTitle: string;
  typeLabel: string;
  expiryDisplay: string | null;
  daysRemaining: number | null;
  showExpiryReminder: boolean;
  isLifetime: boolean;
}

export function parseLicenceExpiry(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value >= 1 && value <= 9_999_999_999 ? value * 1000 : value;
    return ms > 0 ? ms : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isNaN(ms) ? null : ms;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sec =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : -1;
    if (sec > 0) return sec * 1000;
  }
  return null;
}

export function formatLicenceDateTime(epochMillis: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(epochMillis));
}

export function formatLicenceDate(epochMillis: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(epochMillis));
}

export function daysRemaining(epochMillis: number, nowMillis: number = Date.now()): number {
  return Math.ceil(Math.max(0, epochMillis - nowMillis) / 86_400_000);
}

export function buildLicenceDisplayState(
  session: LicensedSession | null,
  nowMillis: number = Date.now(),
): LicenceDisplayState {
  if (!session || !session.active) {
    const statusText = session?.status?.trim() && session.status !== 'UNKNOWN' ? session.status : 'UNVERIFIED';
    return {
      badgeTitle: statusText,
      typeLabel: session?.licenseType?.trim() || 'Not verified',
      expiryDisplay:
        session?.expiresAtMillis != null
          ? session.expiresAtHasTime
            ? formatLicenceDateTime(session.expiresAtMillis)
            : formatLicenceDate(session.expiresAtMillis)
          : null,
      daysRemaining: null,
      showExpiryReminder: false,
      isLifetime: false,
    };
  }

  const normalizedType = (session.licenseType ?? '').trim().toUpperCase();
  if (normalizedType === 'LIFETIME') {
    return {
      badgeTitle: 'LIFETIME LICENCE',
      typeLabel: 'Lifetime',
      expiryDisplay: null,
      daysRemaining: null,
      showExpiryReminder: false,
      isLifetime: true,
    };
  }

  const expiryMs = session.expiresAtMillis;
  const expiryText =
    expiryMs != null
      ? session.expiresAtHasTime
        ? formatLicenceDateTime(expiryMs)
        : formatLicenceDate(expiryMs)
      : null;
  const remaining = expiryMs != null ? daysRemaining(expiryMs, nowMillis) : null;

  return {
    badgeTitle: !normalizedType || normalizedType === 'TRIAL' ? 'TRIAL ACTIVE' : `${normalizedType} ACTIVE`,
    typeLabel: !normalizedType || normalizedType === 'TRIAL' ? 'Trial' : normalizedType,
    expiryDisplay: expiryText,
    daysRemaining: remaining,
    showExpiryReminder: remaining !== null && remaining >= 0 && remaining <= 15,
    isLifetime: false,
  };
}

function buildRejection(
  status: string,
  licenseType: string | null,
  expiresAtMillis: number | null,
  hasTime: boolean,
): LicenceVerificationOutcome {
  const expiryText =
    expiresAtMillis != null
      ? hasTime
        ? formatLicenceDateTime(expiresAtMillis)
        : formatLicenceDate(expiresAtMillis)
      : null;

  let message: string;
  switch (status) {
    case 'PAUSED':
      message = 'Your ClinicQueue licence is currently PAUSED. Contact your administrator to reactivate this clinic.';
      break;
    case 'EXPIRED':
      message = `Your ClinicQueue trial licence has EXPIRED${expiryText ? ` (expired on ${expiryText})` : ''}. Please renew or upgrade to a Lifetime licence.`;
      break;
    case 'NOT_FOUND':
      message =
        'No ClinicQueue licence registration was found for this clinic Firebase project. Register the clinic in Master Licence Control.';
      break;
    case 'WRONG_PROJECT':
      message = 'This application is not authorised for the configured clinic Firebase Project ID.';
      break;
    case 'UNAUTHENTICATED':
    case 'TOKEN_EXPIRED':
      message = 'Your sign-in session expired. Please retry or sign in again.';
      break;
    default:
      message = `ClinicQueue licence is not active (${status}). Contact the licence administrator.`;
  }

  return {
    kind: 'REJECTED',
    status,
    licenseType,
    expiresAtMillis,
    expiresAtHasTime: hasTime,
    message,
  };
}

export function evaluateSessionHttpResponse(
  httpStatus: number,
  rawBody: string,
  nowMillis: number = Date.now(),
): LicenceVerificationOutcome {
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    json = null;
  }

  if (httpStatus >= 200 && httpStatus <= 299) {
    if (!json) {
      return {
        kind: 'TEMPORARY_FAILURE',
        message: 'Invalid response received from ClinicQueue licence service.',
      };
    }

    const customToken =
      typeof json.customToken === 'string' && json.customToken.trim() && json.customToken !== 'null'
        ? json.customToken.trim()
        : null;
    if (customToken) {
      const segments = customToken.split('.');
      if (segments.length !== 3 || segments.some((s) => !s.trim())) {
        return {
          kind: 'TEMPORARY_FAILURE',
          message: 'Clinic API returned an invalid Firebase session token.',
        };
      }
      return { kind: 'REFRESH_TOKEN_REQUIRED', customToken };
    }

    const licensed = Boolean(json.licensed);
    const rawStatus = typeof json.status === 'string' ? json.status.trim().toUpperCase() : '';
    const status = rawStatus || (licensed ? 'ACTIVE' : 'INVALID');
    const licenseType =
      typeof json.licenseType === 'string' &&
      json.licenseType.trim() &&
      json.licenseType.trim().toUpperCase() !== 'NULL'
        ? json.licenseType.trim().toUpperCase()
        : null;
    const expiryValue = json.expiresAt ?? null;
    const hasTime = typeof expiryValue !== 'string' || expiryValue.includes('T');
    const expiresAtMillis = licenseType === 'LIFETIME' ? null : parseLicenceExpiry(expiryValue);

    if (!licensed || status !== 'ACTIVE') {
      return buildRejection(status, licenseType, expiresAtMillis, hasTime);
    }
    if (licenseType === 'TRIAL' && (expiresAtMillis === null || expiresAtMillis <= nowMillis)) {
      return buildRejection('EXPIRED', 'TRIAL', expiresAtMillis, hasTime);
    }

    return {
      kind: 'ACTIVE',
      session: {
        active: true,
        status: 'ACTIVE',
        licenseType,
        expiresAtMillis,
        expiresAtHasTime: hasTime,
      },
    };
  }

  if (httpStatus === 401 || httpStatus === 403) {
    const errorCode = typeof json?.error === 'string' ? json.error.trim().toUpperCase() : '';
    const rawStatus = typeof json?.status === 'string' ? json.status.trim().toUpperCase() : '';
    let status = 'LICENSE_NOT_ACTIVE';
    if (rawStatus && rawStatus !== 'NULL') status = rawStatus;
    else if (errorCode === 'LICENSE_PAUSED') status = 'PAUSED';
    else if (errorCode === 'LICENSE_EXPIRED') status = 'EXPIRED';
    else if (errorCode === 'LICENSE_NOT_FOUND') status = 'NOT_FOUND';
    else if (errorCode === 'WRONG_PROJECT') status = 'WRONG_PROJECT';
    else if (errorCode) status = errorCode;

    const licenseType =
      typeof json?.licenseType === 'string' &&
      json.licenseType.trim() &&
      json.licenseType.trim().toUpperCase() !== 'NULL'
        ? json.licenseType.trim().toUpperCase()
        : null;
    const expiryValue = json?.expiresAt ?? null;
    const hasTime = typeof expiryValue !== 'string' || expiryValue.includes('T');
    const expiresAtMillis = licenseType === 'LIFETIME' ? null : parseLicenceExpiry(expiryValue);
    return buildRejection(status, licenseType, expiresAtMillis, hasTime);
  }

  return {
    kind: 'TEMPORARY_FAILURE',
    message: `Unable to verify ClinicQueue licence right now (HTTP ${httpStatus}). Check your internet connection and retry.`,
  };
}
