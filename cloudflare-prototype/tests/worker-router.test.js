import test from "node:test";
import assert from "node:assert/strict";
import worker, { resetMasterLicenseCacheForTest } from "../src/index.js";
import { D1SqliteAdapter, applyMigrationsToD1 } from "./helpers/sqlite-harness.js";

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

test("Cloudflare Worker API router: health, CORS, Master Licence {projectId}, and PATIENT-only auth dispatch", async () => {
  resetMasterLicenseCacheForTest();
  const d1 = new D1SqliteAdapter(":memory:");
  applyMigrationsToD1(d1);

  const env = {
    DB: d1,
    MASTER_LICENSE_API_URL: "https://clinicqueue-license-api.billionscapital369.workers.dev",
    CLINIC_PROJECT_ID: "gen-lang-client-0473210133",
    ALLOWED_ORIGINS: "https://clinicqueue.example.com",
    SESSION_JWT_SECRET: "mock_super_secure_jwt_secret_32_bytes_long_here",
    TOKEN_PEPPER: "mock_token_pepper_16b",
    GOOGLE_CLIENT_ID: "mock-google-client-id.apps.googleusercontent.com",
    __TEST_FETCH_IMPL: createMasterLicenseFetch()
  };

  // 1. Health check
  const healthReq = new Request("https://example.com/health", { method: "GET" });
  const healthRes = await worker.fetch(healthReq, env);
  assert.equal(healthRes.status, 200);
  const healthData = await healthRes.json();
  assert.equal(healthData.service, "clinicqueue-cloudflare-backend");
  assert.equal(healthData.freePlanReady, true);

  // 2. CORS preflight (allowed vs denied origin)
  const corsReq = new Request("https://example.com/v1/clinics", {
    method: "OPTIONS",
    headers: { Origin: "https://clinicqueue.example.com" }
  });
  const corsRes = await worker.fetch(corsReq, env);
  assert.equal(corsRes.status, 204);
  assert.equal(corsRes.headers.get("Access-Control-Allow-Origin"), "https://clinicqueue.example.com");
  assert.equal(corsRes.headers.get("Vary"), "Origin");

  const deniedCorsRes = await worker.fetch(
    new Request("https://example.com/v1/clinics", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.attacker.example" }
    }),
    env
  );
  assert.equal(deniedCorsRes.status, 403);
  assert.equal(deniedCorsRes.headers.get("Access-Control-Allow-Origin"), null);

  // 3. Public registration rejects privileged roles
  const privRegRes = await worker.fetch(
    new Request("https://example.com/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "escalate@example.com",
        password: "SuperSecurePassword123!",
        role: "RECEPTIONIST"
      })
    }),
    env
  );
  assert.equal(privRegRes.status, 403);

  // 4. Valid PATIENT registration
  const regRes = await worker.fetch(
    new Request("https://example.com/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "worker_test@example.com",
        password: "SuperSecurePassword123!",
        role: "PATIENT"
      })
    }),
    env
  );
  assert.equal(regRes.status, 201);
  const regData = await regRes.json();
  assert.equal(regData.email, "worker_test@example.com");
  assert.equal(regData.role, "PATIENT");
  assert.ok(regData.uid);

  // 5. Auth login returns standardized { accessToken, refreshToken, expiresIn, user }
  const loginRes = await worker.fetch(
    new Request("https://example.com/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
      body: JSON.stringify({
        email: "worker_test@example.com",
        password: "SuperSecurePassword123!"
      })
    }),
    env
  );
  assert.equal(loginRes.status, 200);
  const loginData = await loginRes.json();
  assert.ok(loginData.accessToken);
  assert.ok(loginData.refreshToken);
  assert.equal(loginData.expiresIn, 900);
  assert.equal(loginData.user.email, "worker_test@example.com");
  assert.equal(loginData.user.role, "PATIENT");

  // 6. Protected /v1/auth/me
  const meRes = await worker.fetch(
    new Request("https://example.com/v1/auth/me", {
      method: "GET",
      headers: { Authorization: `Bearer ${loginData.accessToken}` }
    }),
    env
  );
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.user.email, "worker_test@example.com");
  assert.equal(meData.user.role, "PATIENT");

  // 7. Token refresh & logout dispatch match AuthService signatures
  const refreshRes = await worker.fetch(
    new Request("https://example.com/v1/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: loginData.refreshToken })
    }),
    env
  );
  assert.equal(refreshRes.status, 200);
  const refreshData = await refreshRes.json();
  assert.ok(refreshData.accessToken);
  assert.equal(refreshData.expiresIn, 900);

  const logoutRes = await worker.fetch(
    new Request("https://example.com/v1/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: refreshData.refreshToken })
    }),
    env
  );
  assert.equal(logoutRes.status, 200);

  // 8. Master Licence status route
  const licRes = await worker.fetch(new Request("https://example.com/v1/licence/status", { method: "GET" }), env);
  assert.equal(licRes.status, 200);
  const licData = await licRes.json();
  assert.equal(licData.status, "ACTIVE");
  assert.equal(licData.projectId, "gen-lang-client-0473210133");
});
