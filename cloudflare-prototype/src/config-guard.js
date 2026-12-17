/**
 * Strict Cloudflare configuration validator for ClinicQueue.
 * Fails closed whenever required Cloudflare bindings, secrets, origin rules,
 * or Master Licence configuration are missing or contain placeholders,
 * or whenever forbidden local/demo fallback flags are enabled.
 */
import { assertSecureJwtSecret } from "./auth/token-manager.js";

export class ConfigError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "ConfigError";
    this.code = details.code || "CONFIG_INVALID";
    this.missingKeys = details.missingKeys || [];
    this.forbiddenKeys = details.forbiddenKeys || [];
    this.invalidKeys = details.invalidKeys || [];
  }
}

const PLACEHOLDER_PATTERNS = [
  /^$/,
  /^replace[-_ ]?with/i,
  /^changeme$/i,
  /^placeholder$/i,
  /^todo/i,
  /^<[^>]+>$/,
  /^your[-_ ]/i,
  /^demo$/i,
  /^example/i,
  /^test[-_ ]?secret$/i
];

const FORBIDDEN_FALLBACK_FLAGS = [
  "ALLOW_LOCAL_FALLBACK",
  "ENABLE_LOCAL_FALLBACK",
  "ENABLE_DEMO_DATA",
  "USE_SEEDED_DB",
  "SEEDED_FALLBACK",
  "MOCK_BACKEND",
  "VITE_ENABLE_LOCAL_FALLBACK",
  "VITE_USE_DEMO_MODE"
];

function isPlaceholder(value) {
  if (typeof value !== "string") return true;
  const trimmed = value.trim();
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function isTruthyFlag(value) {
  if (value === true || value === 1) return true;
  if (typeof value !== "string") return false;
  return ["true", "1", "yes", "on", "enabled"].includes(value.trim().toLowerCase());
}

function isValidHttpsUrl(value, { allowLocalhost = false } = {}) {
  try {
    const parsed = new URL(String(value || "").trim());
    if (parsed.protocol === "https:") return true;
    if (allowLocalhost && parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function parseAllowedOrigins(allowedOriginsRaw, { allowLocalhost = false } = {}) {
  if (isPlaceholder(allowedOriginsRaw)) {
    throw new ConfigError("ALLOWED_ORIGINS is missing or placeholder.", {
      code: "CONFIG_MISSING_REQUIRED",
      missingKeys: ["ALLOWED_ORIGINS"]
    });
  }
  const origins = String(allowedOriginsRaw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    origins.length === 0 ||
    origins.includes("*") ||
    origins.some((origin) => !isValidHttpsUrl(origin, { allowLocalhost }))
  ) {
    throw new ConfigError("ALLOWED_ORIGINS must be a comma-separated list of explicit HTTPS origins (no *).", {
      code: "CONFIG_INVALID_VALUE",
      invalidKeys: ["ALLOWED_ORIGINS"]
    });
  }
  return origins;
}

/**
 * Validates runtime environment bindings and secrets.
 * Never returns a default/demo fallback. Throws ConfigError on any violation.
 *
 * @param {Record<string, any>} env
 * @param {{ mode?: "full" | "prototype-worker", allowLocalhostOrigin?: boolean }} [options]
 */
export function validateCloudflareConfig(env, options = {}) {
  const mode = options.mode || "full";
  const allowLocalhostOrigin = options.allowLocalhostOrigin === true || isTruthyFlag(env?.ALLOW_DEV_LOCALHOST_ORIGINS);

  if (!env || typeof env !== "object") {
    throw new ConfigError("Cloudflare env object is missing.", {
      code: "CONFIG_ENV_MISSING",
      missingKeys: ["env"]
    });
  }

  const missingKeys = [];
  const forbiddenKeys = [];
  const invalidKeys = [];

  for (const flag of FORBIDDEN_FALLBACK_FLAGS) {
    if (flag in env && isTruthyFlag(env[flag])) {
      forbiddenKeys.push(flag);
    }
  }

  if (forbiddenKeys.length > 0) {
    throw new ConfigError(
      `Forbidden local/demo fallback flag(s) enabled: ${forbiddenKeys.join(", ")}. Silent sample data fallback is prohibited.`,
      { code: "CONFIG_FORBIDDEN_FALLBACK", forbiddenKeys }
    );
  }

  // Required bindings
  if (!env.DB || typeof env.DB.prepare !== "function") {
    missingKeys.push("DB");
  }
  if (
    !env.CLINIC_QUEUE_ROOM ||
    typeof env.CLINIC_QUEUE_ROOM.idFromName !== "function" ||
    typeof env.CLINIC_QUEUE_ROOM.get !== "function"
  ) {
    missingKeys.push("CLINIC_QUEUE_ROOM");
  }

  // Required Master Licence config (matches clinic-api projectId contract)
  if (isPlaceholder(env.MASTER_LICENSE_API_URL)) {
    missingKeys.push("MASTER_LICENSE_API_URL");
  } else if (!isValidHttpsUrl(env.MASTER_LICENSE_API_URL)) {
    invalidKeys.push("MASTER_LICENSE_API_URL");
  }

  if (isPlaceholder(env.CLINIC_PROJECT_ID)) {
    missingKeys.push("CLINIC_PROJECT_ID");
  }

  // Origin allowlist check
  if (isPlaceholder(env.ALLOWED_ORIGINS)) {
    missingKeys.push("ALLOWED_ORIGINS");
  } else {
    const origins = String(env.ALLOWED_ORIGINS)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (
      origins.length === 0 ||
      origins.includes("*") ||
      origins.some((origin) => !isValidHttpsUrl(origin, { allowLocalhost: allowLocalhostOrigin }))
    ) {
      invalidKeys.push("ALLOWED_ORIGINS");
    }
  }

  // Full runtime secrets check
  if (mode === "full") {
    if (isPlaceholder(env.SESSION_JWT_SECRET)) {
      missingKeys.push("SESSION_JWT_SECRET");
    } else {
      try {
        assertSecureJwtSecret(env.SESSION_JWT_SECRET);
      } catch {
        invalidKeys.push("SESSION_JWT_SECRET");
      }
    }
    if (isPlaceholder(env.TOKEN_PEPPER) || String(env.TOKEN_PEPPER).trim().length < 16) {
      if (isPlaceholder(env.TOKEN_PEPPER)) missingKeys.push("TOKEN_PEPPER");
      else invalidKeys.push("TOKEN_PEPPER");
    }
    if (isPlaceholder(env.GOOGLE_CLIENT_ID)) {
      missingKeys.push("GOOGLE_CLIENT_ID");
    }
  }

  if (missingKeys.length > 0 || invalidKeys.length > 0) {
    const parts = [];
    if (missingKeys.length > 0) parts.push(`missing [${missingKeys.join(", ")}]`);
    if (invalidKeys.length > 0) parts.push(`invalid [${invalidKeys.join(", ")}]`);
    throw new ConfigError(`Cloudflare runtime configuration failed validation: ${parts.join("; ")}.`, {
      code: missingKeys.length > 0 ? "CONFIG_MISSING_REQUIRED" : "CONFIG_INVALID_VALUE",
      missingKeys,
      invalidKeys
    });
  }

  return Object.freeze({
    validated: true,
    mode,
    allowLocalFallback: false,
    clinicProjectId: String(env.CLINIC_PROJECT_ID).trim(),
    masterLicenseApiUrl: String(env.MASTER_LICENSE_API_URL).trim(),
    allowedOrigins: String(env.ALLOWED_ORIGINS)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  });
}
