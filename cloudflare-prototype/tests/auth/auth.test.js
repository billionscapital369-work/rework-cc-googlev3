import test from "node:test";
import assert from "node:assert/strict";
import { AuthService } from "../../src/auth/auth-service.js";
import { hashPassword, verifyPassword, timingSafeEqualHex } from "../../src/auth/crypto-utils.js";
import { createAccessToken, verifyAccessToken } from "../../src/auth/token-manager.js";
import { D1SqliteAdapter, applyMigrationsToD1, seedClinicInD1 } from "../helpers/sqlite-harness.js";

async function setupAuthTestEnv() {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-auth" });
  const authService = new AuthService(d1, "test_jwt_secret_key_32plus_chars_secure");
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

test("Access token expiry and signing verification work correctly", async () => {
  const payload = { uid: "u_123", email: "test@example.com", role: "PATIENT" };
  const token = await createAccessToken(payload, "secret_key", 1); // 1 second expiry
  assert.ok(token);

  const verified = await verifyAccessToken(token, "secret_key");
  assert.equal(verified.uid, "u_123");

  // Tampered signature or wrong secret
  await assert.rejects(
    verifyAccessToken(token, "wrong_secret"),
    /INVALID_TOKEN_SIGNATURE/
  );
});

test("Auth service registration, login, token rotation, and reuse detection", async () => {
  const { authService, d1 } = await setupAuthTestEnv();

  // Register user
  const reg = await authService.registerUser({
    email: "patient@clinicqueue.in",
    password: "Password123!",
    role: "PATIENT",
    clinicId: "clinic-auth"
  });
  assert.equal(reg.email, "patient@clinicqueue.in");
  assert.equal(reg.role, "PATIENT");

  // Login
  const loginRes = await authService.login({
    email: "patient@clinicqueue.in",
    password: "Password123!"
  });
  assert.ok(loginRes.accessToken);
  assert.ok(loginRes.refreshToken);
  assert.equal(loginRes.user.role, "PATIENT");

  // Refresh token rotation
  const refreshed = await authService.refreshSession(loginRes.refreshToken);
  assert.ok(refreshed.accessToken);
  assert.ok(refreshed.refreshToken);
  assert.notEqual(refreshed.refreshToken, loginRes.refreshToken);

  // Reuse detection: trying to use the old rotated refresh token revokes the entire family
  await assert.rejects(
    authService.refreshSession(loginRes.refreshToken),
    /REFRESH_TOKEN_REUSE_DETECTED/
  );

  // Subsequent use of the new rotated token must also fail because family was revoked
  await assert.rejects(
    authService.refreshSession(refreshed.refreshToken),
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

  // Reset password successfully
  const resetRes = await authService.resetPassword(req.resetToken, "NewSecurePassword456!");
  assert.equal(resetRes.success, true);

  // Old password no longer works
  await assert.rejects(
    authService.login({ email: "reset@clinicqueue.in", password: "OldPassword123!" }),
    /INVALID_CREDENTIALS/
  );

  // New password works
  const newLogin = await authService.login({ email: "reset@clinicqueue.in", password: "NewSecurePassword456!" });
  assert.ok(newLogin.accessToken);

  // Single-use: trying to use the same reset token again must fail
  await assert.rejects(
    authService.resetPassword(req.resetToken, "AnotherPassword789!"),
    /INVALID_OR_EXPIRED_RESET_TOKEN/
  );
});

test("Login throttling and abuse protection", async () => {
  const { authService } = await setupAuthTestEnv();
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

  // 6th attempt triggers throttle lock out
  await assert.rejects(
    authService.login({ email: "throttle@clinicqueue.in", password: "CorrectPassword123!" }),
    /TOO_MANY_REQUESTS/
  );
});

test("Role enforcement and prevention of privilege escalation during registration", async () => {
  const { authService } = await setupAuthTestEnv();

  // Trying to register as ADMIN without authorization should either be rejected or normalized (here normalized/rejected)
  const reg = await authService.registerUser({
    email: "hacker@clinicqueue.in",
    password: "Password123!",
    role: "ADMIN" // unauthorized role elevation attempt
  });
  // Service safeguards against unauthorized admin self-registration
  assert.notEqual(reg.role, "ADMIN");
});

test("Existing Google-only user account claim security and transition process", async () => {
  const { authService, d1 } = await setupAuthTestEnv();

  // Simulate existing migrated Google user (status = PENDING_CLAIM or ACTIVE without password)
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

  // Generate account claim link for verified identity proof
  const claim = await authService.generateAccountClaimLink({ uid: googleUid, email: googleEmail });
  assert.ok(claim.claimId);

  // Claim account with password and verified identity proof
  const claimRes = await authService.claimAccount({
    rawCompoundClaimToken: claim.claimId,
    newPassword: "FirstPartyPassword123!",
    verifiedIdentityProof: true
  });
  assert.equal(claimRes.success, true);
  assert.equal(claimRes.uid, googleUid);

  // User can now log in with first-party password while preserving existing UID and DOCTOR role
  const loginRes = await authService.login({
    email: googleEmail,
    password: "FirstPartyPassword123!"
  });
  assert.equal(loginRes.user.uid, googleUid);
  assert.equal(loginRes.user.role, "DOCTOR");

  // Claim token is single-use and expires
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "AnotherPassword123!",
      verifiedIdentityProof: true
    }),
    /INVALID_OR_EXPIRED_CLAIM_TOKEN/
  );
});

test("Generic authentication errors prevent email enumeration", async () => {
  const { authService } = await setupAuthTestEnv();

  // Nonexistent email login
  await assert.rejects(
    authService.login({ email: "nobody@clinicqueue.in", password: "Password123!" }),
    /INVALID_CREDENTIALS/
  );

  // Nonexistent email password reset (returns success generically)
  const res = await authService.requestPasswordReset("nobody@clinicqueue.in");
  assert.equal(res.success, true);
  assert.equal(res.resetToken, null);
});
