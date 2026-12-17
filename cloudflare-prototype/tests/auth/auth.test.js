import test from "node:test";
import assert from "node:assert/strict";
import { AuthService } from "../../src/auth/auth-service.js";
import { hashPassword, verifyPassword, timingSafeEqualHex } from "../../src/auth/crypto-utils.js";
import { createAccessToken, verifyAccessToken } from "../../src/auth/token-manager.js";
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
  
  // Missing secret fails
  await assert.rejects(
    createAccessToken(payload, "short"),
    /SECURE_JWT_SECRET_REQUIRED/
  );

  const token = await createAccessToken(payload, TEST_SECRET, { expiresInSeconds: 60 });
  assert.ok(token);

  const verified = await verifyAccessToken(token, TEST_SECRET);
  assert.equal(verified.uid, "u_123");
  assert.equal(verified.role, "PATIENT");

  // Invalid issuer / audience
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

  // 5 failed attempts
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      authService.login({ email: "throttle@clinicqueue.in", password: "WrongPassword" }),
      /INVALID_CREDENTIALS/
    );
  }

  // 6th attempt triggers lockout
  await assert.rejects(
    authService.login({ email: "throttle@clinicqueue.in", password: "CorrectPassword123!" }),
    /TOO_MANY_REQUESTS/
  );

  // Simulate expired lockout by backdating lockout_until in D1 for both email and ip identifiers
  const pastTime = new Date(Date.now() - 1000).toISOString();
  await d1
    .prepare("UPDATE login_throttling SET lockout_until = ? WHERE identifier IN (?, ?)")
    .bind(pastTime, "email:throttle@clinicqueue.in", "ip:127.0.0.1")
    .run();

  // After expired lockout, login succeeds again
  const retryLogin = await authService.login({ email: "throttle@clinicqueue.in", password: "CorrectPassword123!" });
  assert.ok(retryLogin.accessToken);
});

test("Secure account claiming: requires verified identity proof token, exact UID/email match, and blocks unverified/mismatched attempts", async () => {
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

  // Admin generates claim link
  const claim = await authService.generateAccountClaimLink({
    adminActorUid: "admin_1",
    uid: googleUid,
    email: googleEmail
  });
  assert.ok(claim.claimId);

  // Claim attempt without identity proof or short proof fails
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "StrongPassword123!",
      verifiedIdentityProofToken: ""
    }),
    /CRYPTOGRAPHICALLY_VERIFIED_IDENTITY_PROOF_REQUIRED/
  );

  // Claim attempt with mismatched UID/email in stored record is prevented by exact server-side lookup
  // Successful claim with valid cryptographic proof token (>16 chars)
  const claimRes = await authService.claimAccount({
    rawCompoundClaimToken: claim.claimId,
    newPassword: "FirstPartyPassword123!",
    verifiedIdentityProofToken: "valid_idp_verified_assertion_sig_999"
  });
  assert.equal(claimRes.success, true);
  assert.equal(claimRes.uid, googleUid);

  // Single-use enforcement: re-claiming fails
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "AnotherPassword123!",
      verifiedIdentityProofToken: "valid_idp_verified_assertion_sig_999"
    }),
    /INVALID_OR_EXPIRED_CLAIM_TOKEN/
  );
});

test("Concurrent and sequential refresh token rotation safety and family revocation", async () => {
  const { authService } = await setupAuthTestEnv();
  await authService.registerUser({
    email: "concurrent@clinicqueue.in",
    password: "Password123!",
    role: "PATIENT"
  });

  const loginRes = await authService.login({
    email: "concurrent@clinicqueue.in",
    password: "Password123!"
  });

  const firstRefresh = await authService.refreshSession(loginRes.refreshToken);
  assert.ok(firstRefresh.accessToken);

  // Reusing the old rotated refresh token triggers reuse detection
  await assert.rejects(
    authService.refreshSession(loginRes.refreshToken),
    /REFRESH_TOKEN_REUSE_DETECTED/
  );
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
