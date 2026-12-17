import test from "node:test";
import assert from "node:assert/strict";
import { validateCloudflareConfig, ConfigError } from "../src/config-guard.js";
import { D1SqliteAdapter } from "./helpers/sqlite-harness.js";

function validEnv(overrides = {}) {
  return {
    DB: new D1SqliteAdapter(),
    CLINIC_QUEUE_ROOM: {
      idFromName: (name) => `do:${name}`,
      get: () => ({})
    },
    MASTER_LICENSE_API_URL: "https://clinicqueue-license-api.billionscapital369.workers.dev",
    CLINIC_LICENCE_KEY: "CQ-LIVE-LIC-9876543210",
    ALLOWED_ORIGINS: "https://patient.clinicqueue.in,https://admin.clinicqueue.in",
    SESSION_JWT_SECRET: "a_very_long_production_jwt_signing_secret_32plus",
    TOKEN_PEPPER: "prod_pepper_16plus_chars",
    ...overrides
  };
}

test("Config guard fails closed when required Cloudflare bindings or secrets are missing", () => {
  assert.throws(
    () => validateCloudflareConfig({}),
    (err) =>
      err instanceof ConfigError &&
      err.code === "CONFIG_MISSING_REQUIRED" &&
      err.missingKeys.includes("DB") &&
      err.missingKeys.includes("CLINIC_QUEUE_ROOM") &&
      err.missingKeys.includes("MASTER_LICENSE_API_URL")
  );
});

test("Config guard rejects placeholder secrets, wildcard origins, and forbidden local/demo fallback flags", () => {
  assert.throws(
    () => validateCloudflareConfig(validEnv({ ALLOW_LOCAL_FALLBACK: "true" })),
    (err) =>
      err instanceof ConfigError &&
      err.code === "CONFIG_FORBIDDEN_FALLBACK" &&
      err.forbiddenKeys.includes("ALLOW_LOCAL_FALLBACK")
  );

  assert.throws(
    () => validateCloudflareConfig(validEnv({ ENABLE_DEMO_DATA: "1" })),
    (err) => err instanceof ConfigError && err.code === "CONFIG_FORBIDDEN_FALLBACK"
  );

  assert.throws(
    () => validateCloudflareConfig(validEnv({ CLINIC_LICENCE_KEY: "replace-with-real-key" })),
    (err) => err instanceof ConfigError && err.missingKeys.includes("CLINIC_LICENCE_KEY")
  );

  assert.throws(
    () => validateCloudflareConfig(validEnv({ ALLOWED_ORIGINS: "*" })),
    (err) => err instanceof ConfigError && err.invalidKeys.includes("ALLOWED_ORIGINS")
  );

  assert.throws(
    () => validateCloudflareConfig(validEnv({ MASTER_LICENSE_API_URL: "http://insecure.example.com" })),
    (err) => err instanceof ConfigError && err.invalidKeys.includes("MASTER_LICENSE_API_URL")
  );
});

test("Config guard passes only when all required Cloudflare bindings, secrets, and origins are valid", () => {
  const result = validateCloudflareConfig(validEnv());
  assert.equal(result.validated, true);
  assert.equal(result.allowLocalFallback, false);
  assert.equal(result.allowedOrigins.length, 2);
});
