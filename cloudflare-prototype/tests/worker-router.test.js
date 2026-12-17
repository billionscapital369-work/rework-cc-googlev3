import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { D1SqliteAdapter, MIGRATIONS_DIR } from "./helpers/sqlite-harness.js";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

function setupTestDb() {
  const d1 = new D1SqliteAdapter(":memory:");
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
    d1.exec(sql);
  }
  return d1;
}

test("Cloudflare Worker API router: health, CORS, and auth dispatch", async () => {
  const d1 = setupTestDb();

  const env = {
    DB: d1,
    RUNTIME_MODE: "CLOUDFLARE_PROTOTYPE",
    ALLOWED_ORIGINS: "https://clinicqueue.example.com",
    SESSION_JWT_SECRET: "mock_super_secure_jwt_secret_32_bytes_long_here",
    TOKEN_PEPPER: "mock_token_pepper_16b",
    GOOGLE_CLIENT_ID: "mock-google-client-id"
  };

  // 1. Health check
  const healthReq = new Request("https://example.com/health", { method: "GET" });
  const healthRes = await worker.fetch(healthReq, env);
  assert.equal(healthRes.status, 200);
  const healthData = await healthRes.json();
  assert.equal(healthData.service, "clinicqueue-cloudflare-backend");
  assert.equal(healthData.freePlanReady, true);

  // 2. CORS preflight
  const corsReq = new Request("https://example.com/v1/clinics", {
    method: "OPTIONS",
    headers: {
      Origin: "https://clinicqueue.example.com"
    }
  });
  const corsRes = await worker.fetch(corsReq, env);
  assert.equal(corsRes.status, 204);
  assert.equal(corsRes.headers.get("Access-Control-Allow-Origin"), "https://clinicqueue.example.com");

  // 3. Auth registration
  const regReq = new Request("https://example.com/v1/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "worker_test@example.com",
      password: "SuperSecurePassword123!",
      role: "RECEPTIONIST"
    })
  });
  const regRes = await worker.fetch(regReq, env);
  assert.equal(regRes.status, 201);
  const regData = await regRes.json();
  assert.equal(regData.email, "worker_test@example.com");
  assert.ok(regData.uid);

  // 4. Auth login
  const loginReq = new Request("https://example.com/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "worker_test@example.com",
      password: "SuperSecurePassword123!"
    })
  });
  const loginRes = await worker.fetch(loginReq, env);
  assert.equal(loginRes.status, 200);
  const loginData = await loginRes.json();
  assert.ok(loginData.accessToken);
  assert.ok(loginData.refreshToken);

  // 5. Protected /v1/auth/me
  const meReq = new Request("https://example.com/v1/auth/me", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${loginData.accessToken}`
    }
  });
  const meRes = await worker.fetch(meReq, env);
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.user.email, "worker_test@example.com");
  assert.equal(meData.user.role, "RECEPTIONIST");
});
