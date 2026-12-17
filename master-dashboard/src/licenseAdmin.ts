export type LicenseType = "TRIAL" | "LIFETIME";
export type LicenseStatus = "ACTIVE" | "PAUSED" | "EXPIRED";

export type LicenseHistoryAction =
  | "CREATED"
  | "PAUSED"
  | "RESUMED"
  | "EXTENDED"
  | "REACTIVATED"
  | "UPGRADED_TO_LIFETIME"
  | "EXPIRED";

export interface LicenseHistoryEntry {
  action: LicenseHistoryAction;
  atIso: string;
  actorUid: string;
  actorEmail: string;
  summary: string;
  previousStatus?: LicenseStatus;
  newStatus: LicenseStatus;
  previousType?: LicenseType;
  newType: LicenseType;
  newExpiresAtIso: string | null;
}

export interface CreateLicenseDraft {
  clinicName: string;
  clinicEmail: string;
  clinicProjectId: string;
  licenseType: LicenseType;
  durationDays: string;
  startDate: string;
  expiryDate: string;
}

const PROJECT_ID_REGEX = /^[a-z][a-z0-9-]{4,29}$/;
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function normalizeProjectId(value: string): string {
  return value.trim();
}

export function hasDuplicateProjectId(
  existing: ReadonlyArray<{ clinicProjectId?: string }>,
  candidateProjectId: string
): boolean {
  const target = normalizeProjectId(candidateProjectId).toLowerCase();
  if (!target) return false;
  return existing.some(
    row => (row.clinicProjectId || "").trim().toLowerCase() === target
  );
}

export function parseDateInput(dateStr: string, boundary: "start" | "end"): Date | null {
  const trimmed = dateStr.trim();
  if (!trimmed) return null;
  const match = ISO_DATE_REGEX.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt =
    boundary === "start"
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day, 23, 59, 59, 999);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt;
}

export function computeNewLicenseDates(
  draft: CreateLicenseDraft,
  now: Date = new Date()
): { startsAt: Date; expiresAt: Date | null } | { error: string } {
  const clinicName = draft.clinicName.trim();
  const clinicEmail = draft.clinicEmail.trim().toLowerCase();
  const projectId = normalizeProjectId(draft.clinicProjectId);

  if (!clinicName || !clinicEmail || !projectId) {
    return { error: "Enter clinic name, clinic email, and Firebase Project ID." };
  }
  if (!PROJECT_ID_REGEX.test(projectId)) {
    return {
      error: "Firebase Project ID must be 5–30 lowercase letters, digits, or hyphens starting with a letter."
    };
  }

  let startsAt = now;
  if (draft.startDate.trim()) {
    const parsedStart = parseDateInput(draft.startDate, "start");
    if (!parsedStart) {
      return { error: "Enter a valid start date (YYYY-MM-DD)." };
    }
    startsAt = parsedStart;
  }

  if (draft.licenseType === "LIFETIME") {
    return { startsAt, expiresAt: null };
  }

  if (draft.expiryDate.trim()) {
    const parsedExpiry = parseDateInput(draft.expiryDate, "end");
    if (!parsedExpiry) {
      return { error: "Enter a valid trial expiry date (YYYY-MM-DD)." };
    }
    if (parsedExpiry.getTime() <= startsAt.getTime() || parsedExpiry.getTime() <= now.getTime()) {
      return { error: "Trial expiry date must be after both the start date and the current date." };
    }
    return { startsAt, expiresAt: parsedExpiry };
  }

  const numericDays = Number(draft.durationDays);
  if (!Number.isInteger(numericDays) || numericDays < 1 || numericDays > 3650) {
    return { error: "Trial duration must be 1–3650 whole days (or select an explicit expiry date)." };
  }
  const expiresAt = new Date(startsAt.getTime() + numericDays * 86_400_000);
  if (expiresAt.getTime() <= now.getTime()) {
    return { error: "Calculated trial expiry is in the past; increase duration or choose an explicit future expiry date." };
  }
  return { startsAt, expiresAt };
}

export function computeTrialExtensionExpiry(params: {
  currentExpiryMs: number | null;
  extraDays?: number;
  explicitDateStr?: string;
  now?: Date;
}): { expiresAt: Date } | { error: string } {
  const now = params.now ?? new Date();
  if (params.explicitDateStr && params.explicitDateStr.trim()) {
    const parsed = parseDateInput(params.explicitDateStr, "end");
    if (!parsed) {
      return { error: "Enter a valid extension expiry date (YYYY-MM-DD)." };
    }
    if (parsed.getTime() <= now.getTime()) {
      return { error: "Extension expiry date must be in the future." };
    }
    return { expiresAt: parsed };
  }

  const days = params.extraDays ?? 30;
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    return { error: "Extension days must be a whole number between 1 and 3650." };
  }
  const baseMs = Math.max(params.currentExpiryMs ?? 0, now.getTime());
  return { expiresAt: new Date(baseMs + days * 86_400_000) };
}

export function computeDaysRemaining(expiresAt: Date | null, nowMs: number = Date.now()): number | null {
  if (!expiresAt) return null;
  return Math.ceil(Math.max(0, expiresAt.getTime() - nowMs) / 86_400_000);
}

export function buildHistoryEntry(params: {
  action: LicenseHistoryAction;
  actorUid: string;
  actorEmail: string;
  summary: string;
  previousStatus?: LicenseStatus;
  newStatus: LicenseStatus;
  previousType?: LicenseType;
  newType: LicenseType;
  newExpiresAt: Date | null;
  at?: Date;
}): LicenseHistoryEntry {
  return {
    action: params.action,
    atIso: (params.at ?? new Date()).toISOString(),
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    summary: params.summary,
    previousStatus: params.previousStatus,
    newStatus: params.newStatus,
    previousType: params.previousType,
    newType: params.newType,
    newExpiresAtIso: params.newExpiresAt ? params.newExpiresAt.toISOString() : null
  };
}
