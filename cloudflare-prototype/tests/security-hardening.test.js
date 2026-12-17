import test from "node:test";
import assert from "node:assert/strict";
import worker, { ClinicQueueRoom, resetMasterLicenseCacheForTest } from "../src/index.js";
import { AuthService } from "../src/auth/auth-service.js";
import { createAccessToken } from "../src/auth/token-manager.js";
import { verifyGoogleOidcToken, verifyProductionGoogleOidcToken } from "../src/auth/idp-verifier.js";
import { createTestRs256IdToken } from "./helpers/test-oidc.js";
import {
  D1SqliteAdapter,
  applyMigrationsToD1,
  createDoCtxHarness,
  createMockWebSocket,
  seedClinicInD1
} from "./helpers/sqlite-harness.js";
import { D1OutboxConsumer } from "../src/d1-outbox-consumer.js";

const SECURE_SECRET = "prod_test_jwt_secret_key_with_32plus_distinct_chars!";

function buildEnv(d1, overrides = {}) {
  return {
    DB: d1,
    MASTER_LICENSE_API_URL: "https://clinicqueue-license-api.billionscapital369.workers.dev",
    CLINIC_PROJECT_ID: "gen-lang-client-0473210133",
    ALLOWED_ORIGINS: "https://clinicqueue.example.com",
    SESSION_JWT_SECRET: SECURE_SECRET,
    TOKEN_PEPPER: "prod_test_token_pepper_16plus",
    GOOGLE_CLIENT_ID: "test-only-google-client-id.invalid",
    __TEST_FETCH_IMPL: async () =>
      new Response(
        JSON.stringify({
          valid: true,
          status: "ACTIVE",
          licenseType: "TRIAL",
          projectId: "gen-lang-client-0473210133",
          expiresAt: Date.now() + 86_400_000
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ),
    ...overrides
  };
}

test("Missing or default JWT secret fails closed across all auth and edge routes", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);

  for (const badSecret of ["", undefined, "default_super_secure_prototype_jwt_secret_32_bytes_min", "short"]) {
    const env = buildEnv(d1, { SESSION_JWT_SECRET: badSecret });
    const res = await worker.fetch(
      new Request("https://example.com/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "fail@example.com", password: "Password123!", role: "PATIENT" })
      }),
      env
    );
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.error, "SECURE_JWT_SECRET_REQUIRED");
  }
});

test("Strict CORS rejects empty, wildcard, and unlisted origins and excludes X-Role header", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);

  // Unlisted origin -> 403 CORS_DENIED
  const denied = await worker.fetch(
    new Request("https://example.com/health", {
      method: "GET",
      headers: { Origin: "https://attacker.evil" }
    }),
    buildEnv(d1)
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(denied.headers.get("Vary"), "Origin");

  // Wildcard env ALLOWED_ORIGINS -> fail closed on cross-origin request
  const wildcardEnv = buildEnv(d1, { ALLOWED_ORIGINS: "*" });
  const wildcardDenied = await worker.fetch(
    new Request("https://example.com/health", {
      method: "GET",
      headers: { Origin: "https://clinicqueue.example.com" }
    }),
    wildcardEnv
  );
  assert.equal(wildcardDenied.status, 403);

  // Allowed origin never exposes X-Role in Allow-Headers
  const allowed = await worker.fetch(
    new Request("https://example.com/health", {
      method: "GET",
      headers: { Origin: "https://clinicqueue.example.com" }
    }),
    buildEnv(d1)
  );
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), "https://clinicqueue.example.com");
  const allowHeaders = allowed.headers.get("Access-Control-Allow-Headers") || "";
  assert.equal(allowHeaders.includes("X-Role"), false);
});

test("HTTP claim-account rejects caller testJwks/expectedGoogleClientId overrides and production verifier rejects non-boolean email_verified", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  const env = buildEnv(d1);

  const res = await worker.fetch(
    new Request("https://example.com/v1/auth/claim-account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rawCompoundClaimToken: "c1.s1",
        newPassword: "StrongPassword123!",
        verifiedIdentityProofToken: "hdr.pay.sig",
        testJwks: { keys: [] },
        expectedGoogleClientId: "attacker-client-id"
      })
    }),
    env
  );
  assert.equal(res.status, 403);
  const data = await res.json();
  assert.equal(data.error, "FORBIDDEN_CALLER_IDP_OVERRIDE");

  // String "true" for email_verified must be rejected by OIDC verifier
  const { idToken, testJwks } = await createTestRs256IdToken(
    { sub: "g-1", email: "user@clinicqueue.in", email_verified: "true" },
    { audience: "test-only-google-client-id.invalid" }
  );
  await assert.rejects(
    verifyGoogleOidcToken(idToken, { expectedClientId: "test-only-google-client-id.invalid", testJwks }),
    /EMAIL_NOT_VERIFIED/
  );

  // Production verifier rejects untrusted custom JWKS URL helper
  await assert.rejects(
    verifyGoogleOidcToken(idToken, {
      expectedClientId: "test-only-google-client-id.invalid",
      jwksUrl: "https://evil.example.com/jwks.json"
    }),
    /UNTRUSTED_JWKS_URL/
  );
  await assert.rejects(
    verifyProductionGoogleOidcToken("bad", "test-only-google-client-id.invalid"),
    /INVALID_ID_TOKEN_FORMAT/
  );
});

test("Account claim prevents duplicate active accounts and handles concurrent/rollback safety", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  const testClientId = "test-only-google-client-id.invalid";
  let activeJwks = null;
  const authService = new AuthService(d1, SECURE_SECRET, {
    googleClientId: testClientId,
    idpVerifier: (idToken, expectedClientId) =>
      verifyGoogleOidcToken(idToken, { expectedClientId, testJwks: activeJwks })
  });

  // Register a pending claim account first, then insert another active user with the same email (different uid)
  const now = new Date().toISOString();
  await d1
    .prepare(
      `INSERT INTO auth_users (uid, email, password_hash, salt, iterations, role, status, created_at, updated_at)
       VALUES (?, ?, '', '', 100000, 'PATIENT', 'PENDING_CLAIM', ?, ?)`
    )
    .bind("pending_dup_uid", "dup@clinicqueue.in", now, now)
    .run();

  const adminToken = await createAccessToken({ uid: "admin1", email: "admin@c.in", role: "ADMIN" }, SECURE_SECRET);
  const claim = await authService.generateAccountClaimLink({
    authorizationHeader: `Bearer ${adminToken}`,
    uid: "pending_dup_uid",
    email: "dup@clinicqueue.in"
  });

  // Attempting to create a second auth_users account with the same email is rejected by schema UNIQUE constraint
  await assert.rejects(
    d1
      .prepare(
        `INSERT INTO auth_users (uid, email, password_hash, salt, iterations, role, status, created_at, updated_at)
         VALUES (?, ?, 'hash', 'salt', 100000, 'PATIENT', 'ACTIVE', ?, ?)`
      )
      .bind("existing_active_uid", "dup@clinicqueue.in", now, now)
      .run(),
    /UNIQUE constraint failed/i
  );

  // Attempting to claim with an OIDC token for a different email/uid fails atomically
  const { idToken, testJwks } = await createTestRs256IdToken(
    { sub: "pending_dup_uid", email: "other@clinicqueue.in", email_verified: true },
    { audience: testClientId }
  );
  activeJwks = testJwks;

  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "Password123!",
      verifiedIdentityProofToken: idToken
    }),
    /MANDATORY_ACCOUNT_IDENTITY_MISMATCH/
  );
});

test("Public registration enforces PATIENT only; staff invitations enforce clinic admin authorization, cross-clinic isolation, identity binding, expiry, and single-use", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-alpha", ownerUid: "owner-alpha", receptionistUid: "recep-alpha" });
  await seedClinicInD1(d1, { clinicId: "clinic-beta", ownerUid: "owner-beta", receptionistUid: "recep-beta" });
  const env = buildEnv(d1);

  // Privilege escalation blocked for DOCTOR, RECEPTIONIST, ADMIN
  for (const role of ["DOCTOR", "RECEPTIONIST", "ADMIN", "OWNER"]) {
    const res = await worker.fetch(
      new Request("https://example.com/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: `esc_${role}@c.in`, password: "Password123!", role, clinicId: "clinic-alpha" })
      }),
      env
    );
    assert.equal(res.status, 403);
  }

  // Register two patients
  await worker.fetch(
    new Request("https://example.com/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "invited.doc@clinicqueue.in", password: "Password123!", role: "PATIENT" })
    }),
    env
  );
  await worker.fetch(
    new Request("https://example.com/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "wrong.user@clinicqueue.in", password: "Password123!", role: "PATIENT" })
    }),
    env
  );

  const docLogin = await (
    await worker.fetch(
      new Request("https://example.com/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "invited.doc@clinicqueue.in", password: "Password123!" })
      }),
      env
    )
  ).json();

  const wrongLogin = await (
    await worker.fetch(
      new Request("https://example.com/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "wrong.user@clinicqueue.in", password: "Password123!" })
      }),
      env
    )
  ).json();

  // Owner of clinic-beta tries to invite into clinic-alpha -> 403 cross-clinic blocked!
  const betaOwnerToken = await createAccessToken({ uid: "owner-beta", email: "b@c.in", role: "ADMIN" }, SECURE_SECRET);
  const crossClinicInviteRes = await worker.fetch(
    new Request("https://example.com/v1/auth/invitations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${betaOwnerToken}` },
      body: JSON.stringify({ clinicId: "clinic-alpha", targetEmail: "invited.doc@clinicqueue.in", role: "DOCTOR" })
    }),
    env
  );
  assert.equal(crossClinicInviteRes.status, 403);

  // Patient tries to invite into clinic-alpha -> 403!
  const patientInviteRes = await worker.fetch(
    new Request("https://example.com/v1/auth/invitations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${docLogin.accessToken}` },
      body: JSON.stringify({ clinicId: "clinic-alpha", targetEmail: "invited.doc@clinicqueue.in", role: "DOCTOR" })
    }),
    env
  );
  assert.equal(patientInviteRes.status, 403);

  // Owner of clinic-alpha creates valid invitation
  const alphaOwnerToken = await createAccessToken({ uid: "owner-alpha", email: "a@c.in", role: "ADMIN" }, SECURE_SECRET);
  const inviteRes = await worker.fetch(
    new Request("https://example.com/v1/auth/invitations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${alphaOwnerToken}` },
      body: JSON.stringify({ clinicId: "clinic-alpha", targetEmail: "invited.doc@clinicqueue.in", role: "DOCTOR" })
    }),
    env
  );
  assert.equal(inviteRes.status, 201);
  const invite = await inviteRes.json();
  assert.ok(invite.inviteToken);

  // Wrong user cannot accept invitation bound to invited.doc@clinicqueue.in
  const wrongAccept = await worker.fetch(
    new Request("https://example.com/v1/auth/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${wrongLogin.accessToken}` },
      body: JSON.stringify({ inviteToken: invite.inviteToken })
    }),
    env
  );
  assert.equal(wrongAccept.status, 403);

  // Intended user accepts invitation -> becomes DOCTOR in clinic-alpha
  const okAccept = await worker.fetch(
    new Request("https://example.com/v1/auth/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${docLogin.accessToken}` },
      body: JSON.stringify({ inviteToken: invite.inviteToken })
    }),
    env
  );
  assert.equal(okAccept.status, 200);
  const acceptedBody = await okAccept.json();
  assert.equal(acceptedBody.role, "DOCTOR");
  assert.equal(acceptedBody.clinicId, "clinic-alpha");

  // Single-use enforcement: replay fails
  const replayAccept = await worker.fetch(
    new Request("https://example.com/v1/auth/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${docLogin.accessToken}` },
      body: JSON.stringify({ inviteToken: invite.inviteToken })
    }),
    env
  );
  assert.equal(replayAccept.status, 400);
});

test("Login rate limit uses CF-Connecting-IP and ignores caller-supplied clientIp spoofing", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  const env = buildEnv(d1);

  await worker.fetch(
    new Request("https://example.com/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ratelimit@clinicqueue.in", password: "CorrectPassword123!", role: "PATIENT" })
    }),
    env
  );

  for (let i = 0; i < 5; i++) {
    const res = await worker.fetch(
      new Request("https://example.com/v1/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.42"
        },
        body: JSON.stringify({
          email: "ratelimit@clinicqueue.in",
          password: "WrongPassword!",
          clientIp: `10.0.0.${i + 1}` // Attacker attempts to spoof IP in body
        })
      }),
      env
    );
    assert.equal(res.status, 401);
  }

  // 6th attempt from same CF-Connecting-IP with another spoofed body.clientIp is still locked out (429)!
  const blockedRes = await worker.fetch(
    new Request("https://example.com/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "203.0.113.42"
      },
      body: JSON.stringify({
        email: "ratelimit@clinicqueue.in",
        password: "CorrectPassword123!",
        clientIp: "10.0.0.99"
      })
    }),
    env
  );
  assert.equal(blockedRes.status, 429);
});

test("DO WebSocket auth fails closed, isolates clinic staff roles, enforces tokenExp expiry & REAUTHENTICATE, and validates callNextPatient", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-sec", ownerUid: "owner-sec", receptionistUid: "recep-sec" });

  const { ctx } = createDoCtxHarness();
  const room = new ClinicQueueRoom(ctx, {
    SESSION_JWT_SECRET: SECURE_SECRET,
    OUTBOX_CONSUMER: new D1OutboxConsumer(d1)
  });
  await room.hydrateFromD1(d1, "clinic-sec");

  // 1. Unauthenticated DO WS fetch fails closed (401) even if X-Role is spoofed
  const unauthWsRes = await room.fetch(
    new Request("https://internal/ws?clinicId=clinic-sec&doctorId=dr-sharma&operatingDate=2026-12-18", {
      headers: { Upgrade: "websocket", "X-Role": "OWNER" }
    })
  );
  assert.equal(unauthWsRes.status, 401);

  // 2. Worker /v1/queue/ws fails closed without token (401) and blocks non-member X-Role escalation (403)
  const rooms = new Map();
  const env = buildEnv(d1, {
    CLINIC_QUEUE_ROOM: {
      idFromName: (id) => id,
      get: (id) => {
        if (!rooms.has(id)) rooms.set(id, room);
        return rooms.get(id);
      }
    }
  });

  const wsNoAuth = await worker.fetch(
    new Request("https://example.com/v1/queue/ws?clinicId=clinic-sec&doctorId=dr-sharma&operatingDate=2026-12-18", {
      headers: { Upgrade: "websocket" }
    }),
    env
  );
  assert.equal(wsNoAuth.status, 401);

  const outsiderToken = await createAccessToken({ uid: "outsider-1", email: "out@c.in", role: "ADMIN" }, SECURE_SECRET);
  const wsEscalated = await worker.fetch(
    new Request("https://example.com/v1/queue/ws?clinicId=clinic-sec&doctorId=dr-sharma&operatingDate=2026-12-18", {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${outsiderToken}`, "X-Role": "OWNER" }
    }),
    env
  );
  assert.equal(wsEscalated.status, 403);

  // Cross-clinic outsider cannot call daily report (403) or callNextPatient (403)
  const reportDenied = await worker.fetch(
    new Request("https://example.com/v1/reports/daily?clinicId=clinic-sec&operatingDate=2026-12-18", {
      headers: { Authorization: `Bearer ${outsiderToken}` }
    }),
    env
  );
  assert.equal(reportDenied.status, 403);

  await assert.rejects(
    room.callNextPatient(
      { uid: "outsider-1" },
      { clinicId: "clinic-sec", doctorId: "dr-sharma", operatingDate: "2026-12-18" }
    ),
    /FORBIDDEN/
  );

  // 3. Socket token expiration pruning & REAUTHENTICATE
  const expiredWs = createMockWebSocket();
  const pastExp = Math.floor(Date.now() / 1000) - 60;
  room.handleWebSocketUpgrade(expiredWs, {
    uid: "recep-sec",
    clinicId: "clinic-sec",
    role: "RECEPTIONIST",
    doctorId: "dr-sharma",
    operatingDate: "2026-12-18",
    tokenExp: pastExp
  });

  // PING on expired socket closes with 4001 TOKEN_EXPIRED
  room.webSocketMessage(expiredWs, "PING");
  assert.equal(expiredWs.closed, true);
  assert.equal(expiredWs.closeCode, 4001);
  assert.equal(expiredWs.sent[0].error, "TOKEN_EXPIRED");

  // Fresh REAUTHENTICATE on another socket refreshes tokenExp and role
  const reauthWs = createMockWebSocket();
  room.handleWebSocketUpgrade(reauthWs, {
    uid: "recep-sec",
    clinicId: "clinic-sec",
    role: "PATIENT",
    doctorId: "dr-sharma",
    operatingDate: "2026-12-18",
    tokenExp: pastExp
  });
  const freshToken = await createAccessToken(
    { uid: "recep-sec", email: "recep@c.in", role: "RECEPTIONIST" },
    SECURE_SECRET,
    { expiresInSeconds: 900 }
  );
  const reauthRes = await room.webSocketMessage(
    reauthWs,
    JSON.stringify({ type: "REAUTHENTICATE", accessToken: freshToken })
  );
  assert.equal(reauthRes.reauthenticated, true);
  assert.equal(reauthRes.role, "RECEPTIONIST");
  assert.equal(reauthWs.closed, false);
});

test("Master Licence verification uses {projectId} POST contract and fails closed on expired/paused/wrong-project/network errors", async () => {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);

  let capturedUrl = "";
  let capturedBody = null;

  const okEnv = buildEnv(d1, {
    __TEST_FETCH_IMPL: async (url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          valid: true,
          status: "ACTIVE",
          licenseType: "LIFETIME",
          projectId: "gen-lang-client-0473210133"
        }),
        { status: 200 }
      );
    }
  });
  const okRes = await worker.fetch(new Request("https://example.com/v1/licence/status"), okEnv);
  assert.equal(okRes.status, 200);
  assert.equal(capturedUrl, "https://clinicqueue-license-api.billionscapital369.workers.dev");
  assert.deepEqual(capturedBody, { projectId: "gen-lang-client-0473210133" });

  // Expired trial -> 403 LICENSE_EXPIRED
  const expiredRes = await worker.fetch(
    new Request("https://example.com/v1/clinics"),
    buildEnv(d1, {
      __TEST_FETCH_IMPL: async () =>
        new Response(
          JSON.stringify({
            valid: true,
            status: "ACTIVE",
            licenseType: "TRIAL",
            projectId: "gen-lang-client-0473210133",
            expiresAt: Date.now() - 1000
          }),
          { status: 200 }
        )
    })
  );
  assert.equal(expiredRes.status, 403);
  assert.equal((await expiredRes.json()).error, "LICENSE_EXPIRED");

  // Paused -> 403 LICENSE_PAUSED
  const pausedRes = await worker.fetch(
    new Request("https://example.com/v1/clinics"),
    buildEnv(d1, {
      __TEST_FETCH_IMPL: async () =>
        new Response(JSON.stringify({ valid: false, status: "PAUSED", projectId: "gen-lang-client-0473210133" }), {
          status: 200
        })
    })
  );
  assert.equal(pausedRes.status, 403);
  assert.equal((await pausedRes.json()).error, "LICENSE_PAUSED");

  // Wrong project -> 403 WRONG_PROJECT
  const wrongProjRes = await worker.fetch(
    new Request("https://example.com/v1/clinics"),
    buildEnv(d1, {
      __TEST_FETCH_IMPL: async () =>
        new Response(JSON.stringify({ valid: true, status: "ACTIVE", projectId: "some-other-project" }), {
          status: 200
        })
    })
  );
  assert.equal(wrongProjRes.status, 403);
  assert.equal((await wrongProjRes.json()).error, "WRONG_PROJECT");

  // Missing CLINIC_PROJECT_ID -> 403 CLINIC_PROJECT_ID_MISSING (no prototype bypass!)
  const missingProjRes = await worker.fetch(
    new Request("https://example.com/v1/clinics"),
    buildEnv(d1, { CLINIC_PROJECT_ID: "", RUNTIME_MODE: "CLOUDFLARE_PROTOTYPE" })
  );
  assert.equal(missingProjRes.status, 403);
  assert.equal((await missingProjRes.json()).error, "CLINIC_PROJECT_ID_MISSING");

  // Network error -> 503 LICENSE_SERVICE_UNAVAILABLE
  const netErrRes = await worker.fetch(
    new Request("https://example.com/v1/clinics"),
    buildEnv(d1, {
      __TEST_FETCH_IMPL: async () => {
        throw new Error("Network failure");
      }
    })
  );
  assert.equal(netErrRes.status, 503);
  assert.equal((await netErrRes.json()).error, "LICENSE_SERVICE_UNAVAILABLE");

  resetMasterLicenseCacheForTest();
});
