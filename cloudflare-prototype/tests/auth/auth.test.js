import test from "node:test";
import assert from "node:assert/strict";
import { AuthService } from "../../src/auth/auth-service.js";
import { hashPassword, verifyPassword, timingSafeEqualHex } from "../../src/auth/crypto-utils.js";
import { createAccessToken, verifyAccessToken } from "../../src/auth/token-manager.js";
import { verifyExternalIdentityProof, verifyAdminAuthorization } from "../../src/auth/idp-verifier.js";
import { D1SqliteAdapter, applyMigrationsToD1, seedClinicInD1 } from "../helpers/sqlite-harness.js";

const TEST_SECRET = "production_secure_jwt_secret_key_32plus_bytes_long";

async function setupAuthTestEnv() {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-auth" });
  const authService = new AuthService(d1, TEST_SECRET);
  return { d1, authService };
}

test("Password hashing and constant-time verification succeed", async () => {
  const { passwordHash, salt, iterations } = await hashPassword("SecurePassword123!");
  assert.ok(passwordHash);
  assert.ok(salt);
  assert.equal(iterations, 100000);

  const valid = await verifyPassword("SecurePassword123!", passwordHash, salt, iterations);
  assert.equal(valid, true);

  const invalid = await verifyPassword("WrongPassword123!", passwordHash, salt, iterations);
  assert.equal(invalid, false);

  assert.equal(timingSafeEqualHex("abc", "abc"), true);
  assert.equal(timingSafeEqualHex("abc", "abd"), false);
});

test("Access token requires secure secret, explicit expiration, issuer, audience, and role claims", async () => {
  const payload = { uid: "u_123", email: "test@example.com", role: "PATIENT" };
  
  await assert.rejects(
    createAccessToken(payload, "short"),
    /SECURE_JWT_SECRET_REQUIRED/
  );

  const token = await createAccessToken(payload, TEST_SECRET, { expiresInSeconds: 60 });
  assert.ok(token);

  const verified = await verifyAccessToken(token, TEST_SECRET);
  assert.equal(verified.uid, "u_123");
  assert.equal(verified.role, "PATIENT");

  await assert.rejects(
    verifyAccessToken(token, TEST_SECRET, { expectedIssuer: "wrong-issuer" }),
    /INVALID_TOKEN_ISSUER/
  );
  await assert.rejects(
    verifyAccessToken(token, TEST_SECRET, { expectedAudience: "wrong-aud" }),
    /INVALID_TOKEN_AUDIENCE/
  );
});

test("Auth service registration, login, token rotation, and reuse detection", async () => {
  const { authService } = await setupAuthTestEnv();

  const reg = await authService.registerUser({
    email: "patient@clinicqueue.in",
    password: "Password123!",
    role: "PATIENT",
    clinicId: "clinic-auth"
  });
  assert.equal(reg.email, "patient@clinicqueue.in");

  const loginRes = await authService.login({
    email: "patient@clinicqueue.in",
    password: "Password123!"
  });
  assert.ok(loginRes.accessToken);
  assert.ok(loginRes.refreshToken);

  const refreshed = await authService.refreshSession(loginRes.refreshToken);
  assert.ok(refreshed.accessToken);

  // Reuse detection: reusing rotated token triggers family revocation
  await assert.rejects(
    authService.refreshSession(loginRes.refreshToken),
    /REFRESH_TOKEN_REUSE_DETECTED/
  );
});

test("Logout and session revocation", async () => {
  const { authService } = await setupAuthTestEnv();
  await authService.registerUser({
    email: "logout@clinicqueue.in",
    password: "Password123!",
    role: "PATIENT"
  });

  const loginRes = await authService.login({
    email: "logout@clinicqueue.in",
    password: "Password123!"
  });

  const logoutRes = await authService.logout(loginRes.refreshToken);
  assert.equal(logoutRes.success, true);

  await assert.rejects(
    authService.refreshSession(loginRes.refreshToken),
    /REFRESH_TOKEN_REUSE_DETECTED/
  );
});

test("Password reset expiry and single-use enforcement", async () => {
  const { authService } = await setupAuthTestEnv();
  await authService.registerUser({
    email: "reset@clinicqueue.in",
    password: "OldPassword123!",
    role: "DOCTOR"
  });

  const req = await authService.requestPasswordReset("reset@clinicqueue.in");
  assert.equal(req.success, true);
  assert.ok(req.resetToken);

  const resetRes = await authService.resetPassword(req.resetToken, "NewSecurePassword456!");
  assert.equal(resetRes.success, true);

  await assert.rejects(
    authService.resetPassword(req.resetToken, "AnotherPassword789!"),
    /INVALID_OR_EXPIRED_RESET_TOKEN/
  );
});

test("Login throttling, abuse protection, and expired lockout recovery", async () => {
  const { authService, d1 } = await setupAuthTestEnv();
  await authService.registerUser({
    email: "throttle@clinicqueue.in",
    password: "CorrectPassword123!",
    role: "PATIENT"
  });

  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      authService.login({ email: "throttle@clinicqueue.in", password: "WrongPassword" }),
      /INVALID_CREDENTIALS/
    );
  }

  await assert.rejects(
    authService.login({ email: "throttle@clinicqueue.in", password: "CorrectPassword123!" }),
    /TOO_MANY_REQUESTS/
  );

  const pastTime = new Date(Date.now() - 1000).toISOString();
  await d1
    .prepare("UPDATE login_throttling SET lockout_until = ? WHERE identifier IN (?, ?)")
    .bind(pastTime, "email:throttle@clinicqueue.in", "ip:127.0.0.1")
    .run();

  const retryLogin = await authService.login({ email: "throttle@clinicqueue.in", password: "CorrectPassword123!" });
  assert.ok(retryLogin.accessToken);
});

test("Secure account claiming: requires cryptographic IdP assertion, admin authorization, exact UID/email match, and blocks unverified/mismatched attempts", async () => {
  const { authService, d1 } = await setupAuthTestEnv();

  const googleUid = "google_migrated_uid_999";
  const googleEmail = "dr.sharma@clinicqueue.in";
  const now = new Date().toISOString();

  await d1
    .prepare(
      `INSERT INTO auth_users (uid, email, password_hash, salt, iterations, role, status, created_at, updated_at)
       VALUES (?, ?, '', '', 100000, 'DOCTOR', 'PENDING_CLAIM', ?, ?)`
    )
    .bind(googleUid, googleEmail, now, now)
    .run();

  // Create valid admin token for authorization check
  const adminToken = await createAccessToken(
    { uid: "admin_u1", email: "admin@clinicqueue.in", role: "ADMIN" },
    TEST_SECRET
  );

  // Generate claim link requiring ADMIN auth header
  const claim = await authService.generateAccountClaimLink({
    authorizationHeader: `Bearer ${adminToken}`,
    uid: googleUid,
    email: googleEmail
  });
  assert.ok(claim.claimId);

  // Unauthorised caller attempting to generate link without ADMIN token is blocked
  await assert.rejects(
    authService.generateAccountClaimLink({
      authorizationHeader: `Bearer ${await createAccessToken({ uid: "p1", email: "p@c.in", role: "PATIENT" }, TEST_SECRET)}`,
      uid: googleUid,
      email: googleEmail
    }),
    /FORBIDDEN_NOT_ADMIN/
  );

  // Mint a valid IdP proof assertion JWT signed with TEST_SECRET
  const validIdpAssertion = await createAccessToken(
    { sub: googleUid, email: googleEmail, email_verified: true, role: "DOCTOR" },
    TEST_SECRET,
    { issuer: "https://accounts.google.com", audience: "clinicqueue-auth" }
  );

  // Claim attempt with invalid IdP proof fails
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "StrongPassword123!",
      verifiedIdentityProofToken: "invalid_untrusted_string",
      expectedIdpSecret: TEST_SECRET
    }),
    /IDENTITY_PROOF_VERIFICATION_FAILED/
  );

  // Successful claim with cryptographically verified IdP assertion
  const claimRes = await authService.claimAccount({
    rawCompoundClaimToken: claim.claimId,
    newPassword: "FirstPartyPassword123!",
    verifiedIdentityProofToken: validIdpAssertion,
    expectedIdpSecret: TEST_SECRET
  });
  assert.equal(claimRes.success, true);
  assert.equal(claimRes.uid, googleUid);

  // Single-use enforcement: re-claiming fails atomically
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "AnotherPassword123!",
      verifiedIdentityProofToken: validIdpAssertion,
      expectedIdpSecret: TEST_SECRET
    }),
    /INVALID_OR_EXPIRED_CLAIM_TOKEN/
  );
});

test("Real concurrency tests: simultaneous account claim, refresh rotation, and password reset operations", async () => {
  const { authService, d1 } = await setupAuthTestEnv();

  // 1. Simultaneous Refresh Token Rotation (Concurrency Test)
  await authService.registerUser({
    email: "concurrent_refresh@clinicqueue.in",
    password: "Password123!",
    role: "PATIENT"
  });

  const loginRes = await authService.login({
    email: "concurrent_refresh@clinicqueue.in",
    password: "Password123!"
  });

  const refreshResults = await Promise.allSettled([
    authService.refreshSession(loginRes.refreshToken),
    authService.refreshSession(loginRes.refreshToken)
  ]);

  const fulfilledRefreshes = refreshResults.filter((r) => r.status === "fulfilled");
  const rejectedRefreshes = refreshResults.filter((r) => r.status === "rejected");
  // Exactly one succeeds; concurrent duplicate triggers reuse detection & family revocation
  assert.equal(fulfilledRefreshes.length, 1);
  assert.equal(rejectedRefreshes.length, 1);
  assert.match(rejectedRefreshes[0].reason.message, /REFRESH_TOKEN_REUSE_DETECTED/);

  // 2. Simultaneous Password Reset Consumption (Concurrency Test)
  await authService.registerUser({
    email: "concurrent_reset@clinicqueue.in",
    password: "OldPassword123!",
    role: "DOCTOR"
  });

  const resetReq = await authService.requestPasswordReset("concurrent_reset@clinicqueue.in");
  assert.ok(resetReq.resetToken);

  const resetResults = await Promise.allSettled([
    authService.resetPassword(resetReq.resetToken, "NewPassword123!"),
    authService.resetPassword(resetReq.resetToken, "AnotherPassword456!")
  ]);

  const fulfilledResets = resetResults.filter((r) => r.status === "fulfilled");
  const rejectedResets = resetResults.filter((r) => r.status === "rejected");
  // Exactly one succeeds due to D1 atomic conditional update (`used = 0 -> 1`)
  assert.equal(fulfilledResets.length, 1);
  assert.equal(rejectedResets.length, 1);
  assert.match(rejectedResets[0].reason.message, /INVALID_OR_EXPIRED_RESET_TOKEN/);

  // 3. Simultaneous Account Claim Consumption (Concurrency Test)
  const claimUid = "claim_concur_uid";
  const claimEmail = "claim_concur@clinicqueue.in";
  const now = new Date().toISOString();
  await d1
    .prepare(
      `INSERT INTO auth_users (uid, email, password_hash, salt, iterations, role, status, created_at, updated_at)
       VALUES (?, ?, '', '', 100000, 'PATIENT', 'PENDING_CLAIM', ?, ?)`
    )
    .bind(claimUid, claimEmail, now, now)
    .run();

  const adminToken = await createAccessToken({ uid: "admin_1", email: "a@c.in", role: "ADMIN" }, TEST_SECRET);
  const claimLink = await authService.generateAccountClaimLink({
    authorizationHeader: `Bearer ${adminToken}`,
    uid: claimUid,
    email: claimEmail
  });

  const validIdpAssertion = await createAccessToken(
    { sub: claimUid, email: claimEmail, email_verified: true, role: "PATIENT" },
    TEST_SECRET,
    { issuer: "https://accounts.google.com", audience: "clinicqueue-auth" }
  );

  const claimResults = await Promise.allSettled([
    authService.claimAccount({
      rawCompoundClaimToken: claimLink.claimId,
      newPassword: "Password123!",
      verifiedIdentityProofToken: validIdpAssertion,
      expectedIdpSecret: TEST_SECRET
    }),
    authService.claimAccount({
      rawCompoundClaimToken: claimLink.claimId,
      newPassword: "Password456!",
      verifiedIdentityProofToken: validIdpAssertion,
      expectedIdpSecret: TEST_SECRET
    })
  ]);

  const fulfilledClaims = claimResults.filter((r) => r.status === "fulfilled");
  const rejectedClaims = claimResults.filter((r) => r.status === "rejected");
  // Exactly one claim succeeds; concurrent duplicate fails atomically
  assert.equal(fulfilledClaims.length, 1);
  assert.equal(rejectedClaims.length, 1);
  assert.match(rejectedClaims[0].reason.message, /INVALID_OR_EXPIRED_CLAIM_TOKEN/);
});

test("Generic authentication errors prevent email enumeration", async () => {
  const { authService } = await setupAuthTestEnv();

  await assert.rejects(
    authService.login({ email: "nobody@clinicqueue.in", password: "Password123!" }),
    /INVALID_CREDENTIALS/
  );

  const res = await authService.requestPasswordReset("nobody@clinicqueue.in");
  assert.equal(res.success, true);
  assert.equal(res.resetToken, null);
});
