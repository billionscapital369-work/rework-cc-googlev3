import test from "node:test";
import assert from "node:assert/strict";
import { AuthService } from "../../src/auth/auth-service.js";
import { hashPassword, verifyPassword, timingSafeEqualHex } from "../../src/auth/crypto-utils.js";
import { createAccessToken, verifyAccessToken } from "../../src/auth/token-manager.js";
import {
  verifyExternalIdentityProof,
  verifyAdminAuthorization,
  verifyGoogleOidcToken,
  resetJwksCacheForTest
} from "../../src/auth/idp-verifier.js";
import { createTestRs256IdToken } from "../helpers/test-oidc.js";
import { D1SqliteAdapter, applyMigrationsToD1, seedClinicInD1 } from "../helpers/sqlite-harness.js";

const TEST_SECRET = "production_secure_jwt_secret_key_32plus_bytes_long";

async function setupAuthTestEnv(options = {}) {
  const d1 = new D1SqliteAdapter();
  applyMigrationsToD1(d1);
  await seedClinicInD1(d1, { clinicId: "clinic-auth" });
  const authService = new AuthService(d1, TEST_SECRET, options);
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
  assert.equal(loginRes.expiresIn, 900);
  assert.equal(loginRes.user.role, "PATIENT");

  const refreshed = await authService.refreshSession(loginRes.refreshToken);
  assert.ok(refreshed.accessToken);
  assert.equal(refreshed.expiresIn, 900);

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
    role: "PATIENT"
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
  const testClientId = "test-only-google-client-id.invalid";
  let activeTestJwks = null;
  const { authService, d1 } = await setupAuthTestEnv({
    googleClientId: testClientId,
    idpVerifier: (idToken, expectedClientId) =>
      verifyExternalIdentityProof(idToken, expectedClientId, { testJwks: activeTestJwks })
  });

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

  // Mint a genuine RS256 Google OIDC ID token using test JWKS utility
  const { idToken: validRs256IdToken, testJwks } = await createTestRs256IdToken(
    { sub: googleUid, email: googleEmail, email_verified: true },
    { audience: testClientId }
  );
  activeTestJwks = testJwks;

  // Claim attempt with invalid IdP proof fails
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "StrongPassword123!",
      verifiedIdentityProofToken: "invalid_untrusted_string"
    }),
    /IDENTITY_PROOF_VERIFICATION_FAILED/
  );

  // Claim attempt with wrong audience fails
  const { idToken: wrongAudToken, testJwks: wrongAudJwks } = await createTestRs256IdToken(
    { sub: googleUid, email: googleEmail, email_verified: true },
    { audience: "wrong-client-id" }
  );
  activeTestJwks = wrongAudJwks;
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "StrongPassword123!",
      verifiedIdentityProofToken: wrongAudToken
    }),
    /IDENTITY_PROOF_VERIFICATION_FAILED/
  );

  // Successful claim with genuine RS256 cryptographically verified Google OIDC token
  activeTestJwks = testJwks;
  const claimRes = await authService.claimAccount({
    rawCompoundClaimToken: claim.claimId,
    newPassword: "FirstPartyPassword123!",
    verifiedIdentityProofToken: validRs256IdToken
  });
  assert.equal(claimRes.success, true);
  assert.equal(claimRes.uid, googleUid);

  // Single-use enforcement: re-claiming fails atomically
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "AnotherPassword123!",
      verifiedIdentityProofToken: validRs256IdToken
    }),
    /INVALID_OR_EXPIRED_CLAIM_TOKEN/
  );
});

test("Real concurrency tests: simultaneous account claim, refresh rotation, and password reset operations", async () => {
  const testClientId = "test-only-google-client-id.invalid";
  let activeTestJwks = null;
  const { authService, d1 } = await setupAuthTestEnv({
    googleClientId: testClientId,
    idpVerifier: (idToken, expectedClientId) =>
      verifyExternalIdentityProof(idToken, expectedClientId, { testJwks: activeTestJwks })
  });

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
    role: "PATIENT"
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

  const { idToken: validRs256ClaimAssertion, testJwks: claimTestJwks } = await createTestRs256IdToken(
    { sub: claimUid, email: claimEmail, email_verified: true },
    { audience: testClientId }
  );
  activeTestJwks = claimTestJwks;

  const claimResults = await Promise.allSettled([
    authService.claimAccount({
      rawCompoundClaimToken: claimLink.claimId,
      newPassword: "Password123!",
      verifiedIdentityProofToken: validRs256ClaimAssertion
    }),
    authService.claimAccount({
      rawCompoundClaimToken: claimLink.claimId,
      newPassword: "Password456!",
      verifiedIdentityProofToken: validRs256ClaimAssertion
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

test("Google OIDC RS256 token verification: signature tampering, expiration, issuer, audience, and unverified email", async () => {
  const clientId = "clinicqueue-test-client-id";
  const { idToken, testJwks } = await createTestRs256IdToken(
    { sub: "google-uid-123", email: "user@example.com", email_verified: true },
    { audience: clientId, issuer: "https://accounts.google.com" }
  );

  // 1. Valid token passes
  const verified = await verifyGoogleOidcToken(idToken, { expectedClientId: clientId, testJwks });
  assert.equal(verified.verified, true);
  assert.equal(verified.uid, "google-uid-123");
  assert.equal(verified.email, "user@example.com");

  // 2. Tampered signature fails
  const parts = idToken.split(".");
  const tamperedSig = parts[2].slice(0, -4) + "AAAA";
  const tamperedToken = `${parts[0]}.${parts[1]}.${tamperedSig}`;
  await assert.rejects(
    verifyGoogleOidcToken(tamperedToken, { expectedClientId: clientId, testJwks }),
    /INVALID_TOKEN_SIGNATURE/
  );

  // 3. Expired token fails
  const { idToken: expiredToken, testJwks: expJwks } = await createTestRs256IdToken(
    { sub: "google-uid-123", email: "user@example.com", exp: Math.floor(Date.now() / 1000) - 30 },
    { audience: clientId }
  );
  await assert.rejects(
    verifyGoogleOidcToken(expiredToken, { expectedClientId: clientId, testJwks: expJwks }),
    /TOKEN_EXPIRED/
  );

  // 4. Invalid issuer fails
  const { idToken: badIssuerToken, testJwks: badIssJwks } = await createTestRs256IdToken(
    { sub: "google-uid-123", email: "user@example.com" },
    { audience: clientId, issuer: "https://evil.attacker.com" }
  );
  await assert.rejects(
    verifyGoogleOidcToken(badIssuerToken, { expectedClientId: clientId, testJwks: badIssJwks }),
    /INVALID_TOKEN_ISSUER/
  );

  // 5. Wrong audience fails
  await assert.rejects(
    verifyGoogleOidcToken(idToken, { expectedClientId: "mismatched-client-id", testJwks }),
    /INVALID_TOKEN_AUDIENCE/
  );

  // 6. Unverified email fails
  const { idToken: unverifiedEmailToken, testJwks: unvJwks } = await createTestRs256IdToken(
    { sub: "google-uid-123", email: "user@example.com", email_verified: false },
    { audience: clientId }
  );
  await assert.rejects(
    verifyGoogleOidcToken(unverifiedEmailToken, { expectedClientId: clientId, testJwks: unvJwks }),
    /EMAIL_NOT_VERIFIED/
  );

  // 7. Malformed structure fails
  await assert.rejects(
    verifyGoogleOidcToken("not.a.valid.jwt.structure", { expectedClientId: clientId }),
    /INVALID_ID_TOKEN_FORMAT/
  );
});

test("JWKS rotation and unknown kid handling", async () => {
  resetJwksCacheForTest();

  // Create Key A and Token A
  const keyAId = "key-a";
  const { idToken: tokenA, testJwks: jwksA } = await createTestRs256IdToken(
    { sub: "user-a", email: "a@example.com", email_verified: true },
    { kid: keyAId, audience: "test-client" }
  );

  // Create Key B and Token B
  const keyBId = "key-b";
  const { idToken: tokenB, testJwks: jwksB } = await createTestRs256IdToken(
    { sub: "user-b", email: "b@example.com", email_verified: true },
    { kid: keyBId, audience: "test-client" }
  );

  let fetchCallCount = 0;
  let currentKeysOnServer = [...jwksA.keys];

  const mockFetch = async () => {
    fetchCallCount++;
    return {
      ok: true,
      status: 200,
      json: async () => ({ keys: currentKeysOnServer })
    };
  };

  // First verification fetches JWKS (fetchCallCount = 1)
  const resA = await verifyGoogleOidcToken(tokenA, {
    expectedClientId: "test-client",
    fetchImpl: mockFetch
  });
  assert.equal(resA.verified, true);
  assert.equal(fetchCallCount, 1);

  // Second verification with same key uses cache (fetchCallCount still 1)
  const resA2 = await verifyGoogleOidcToken(tokenA, {
    expectedClientId: "test-client",
    fetchImpl: mockFetch
  });
  assert.equal(resA2.verified, true);
  assert.equal(fetchCallCount, 1);

  // Now simulate Google key rotation: add key B to server JWKS
  currentKeysOnServer = [...jwksA.keys, ...jwksB.keys];

  // Token B arrives with unknown kid -> triggers refetch of JWKS and succeeds (fetchCallCount = 2)
  const resB = await verifyGoogleOidcToken(tokenB, {
    expectedClientId: "test-client",
    fetchImpl: mockFetch
  });
  assert.equal(resB.verified, true);
  assert.equal(fetchCallCount, 2);

  // Token signed with unknown key C is refetched and still fails with UNKNOWN_TOKEN_KID
  const { idToken: tokenC } = await createTestRs256IdToken(
    { sub: "user-c", email: "c@example.com" },
    { kid: "key-c-unknown", audience: "test-client" }
  );
  await assert.rejects(
    verifyGoogleOidcToken(tokenC, {
      expectedClientId: "test-client",
      fetchImpl: mockFetch
    }),
    /UNKNOWN_TOKEN_KID/
  );
});

test("Account claim identity mismatch defense: sub or email divergence rejected", async () => {
  const testClientId = "test-only-google-client-id.invalid";
  let activeTestJwks = null;
  const { authService, d1 } = await setupAuthTestEnv({
    googleClientId: testClientId,
    idpVerifier: (idToken, expectedClientId) =>
      verifyExternalIdentityProof(idToken, expectedClientId, { testJwks: activeTestJwks })
  });

  const targetUid = "google_user_target_uid";
  const targetEmail = "target.doctor@clinicqueue.in";
  const now = new Date().toISOString();

  await d1
    .prepare(
      `INSERT INTO auth_users (uid, email, password_hash, salt, iterations, role, status, created_at, updated_at)
       VALUES (?, ?, '', '', 100000, 'DOCTOR', 'PENDING_CLAIM', ?, ?)`
    )
    .bind(targetUid, targetEmail, now, now)
    .run();

  const adminToken = await createAccessToken({ uid: "admin_m", email: "admin@c.in", role: "ADMIN" }, TEST_SECRET);
  const claim = await authService.generateAccountClaimLink({
    authorizationHeader: `Bearer ${adminToken}`,
    uid: targetUid,
    email: targetEmail
  });

  // Divergent sub (attacker presents their own Google account UID)
  const { idToken: wrongSubToken, testJwks: wrongSubJwks } = await createTestRs256IdToken(
    { sub: "attacker_google_uid", email: targetEmail, email_verified: true },
    { audience: testClientId }
  );
  activeTestJwks = wrongSubJwks;
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "NewPassword123!",
      verifiedIdentityProofToken: wrongSubToken
    }),
    /MANDATORY_ACCOUNT_IDENTITY_MISMATCH/
  );

  // Divergent email (attacker presents their own Google account email)
  const { idToken: wrongEmailToken, testJwks: wrongEmailJwks } = await createTestRs256IdToken(
    { sub: targetUid, email: "attacker.doctor@evil.in", email_verified: true },
    { audience: testClientId }
  );
  activeTestJwks = wrongEmailJwks;
  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "NewPassword123!",
      verifiedIdentityProofToken: wrongEmailToken
    }),
    /MANDATORY_ACCOUNT_IDENTITY_MISMATCH/
  );

  // Confirm user account is STILL PENDING_CLAIM and claim token is unconsumed
  const user = await d1.prepare("SELECT status FROM auth_users WHERE uid = ?").bind(targetUid).first();
  assert.equal(user.status, "PENDING_CLAIM");

  const [claimId] = claim.claimId.split(".");
  const claimRecord = await d1.prepare("SELECT claimed FROM account_claim_tokens WHERE claim_id = ?").bind(claimId).first();
  assert.equal(claimRecord.claimed, 0);
});

test("Database failure injection: zero partial state on sensitive transitions", async () => {
  const testClientId = "test-only-google-client-id.invalid";
  let activeTestJwks = null;
  const { authService, d1 } = await setupAuthTestEnv({
    googleClientId: testClientId,
    idpVerifier: (idToken, expectedClientId) =>
      verifyExternalIdentityProof(idToken, expectedClientId, { testJwks: activeTestJwks })
  });

  // Test 1: Injected DB failure during account claim activation
  const claimUid = "fail_test_uid";
  const claimEmail = "fail_test@clinicqueue.in";
  const now = new Date().toISOString();

  await d1
    .prepare(
      `INSERT INTO auth_users (uid, email, password_hash, salt, iterations, role, status, created_at, updated_at)
       VALUES (?, ?, '', '', 100000, 'PATIENT', 'PENDING_CLAIM', ?, ?)`
    )
    .bind(claimUid, claimEmail, now, now)
    .run();

  const adminToken = await createAccessToken({ uid: "admin_f", email: "admin@c.in", role: "ADMIN" }, TEST_SECRET);
  const claim = await authService.generateAccountClaimLink({
    authorizationHeader: `Bearer ${adminToken}`,
    uid: claimUid,
    email: claimEmail
  });

  const { idToken, testJwks } = await createTestRs256IdToken(
    { sub: claimUid, email: claimEmail, email_verified: true },
    { audience: testClientId }
  );
  activeTestJwks = testJwks;

  // Inject failure for downstream D1 batch
  d1.injectNextFailure("SIMULATED_D1_DOWNSTREAM_CRASH");

  await assert.rejects(
    authService.claimAccount({
      rawCompoundClaimToken: claim.claimId,
      newPassword: "Password123!",
      verifiedIdentityProofToken: idToken
    }),
    /SIMULATED_D1_DOWNSTREAM_CRASH/
  );

  // Verify rollback: claim token is NOT consumed (claimed is 0) and user is still PENDING_CLAIM
  const [claimId] = claim.claimId.split(".");
  const claimRec = await d1.prepare("SELECT claimed FROM account_claim_tokens WHERE claim_id = ?").bind(claimId).first();
  assert.equal(claimRec.claimed, 0, "Claim token must be reverted to 0 if downstream batch fails");

  const userRec = await d1.prepare("SELECT status, password_hash FROM auth_users WHERE uid = ?").bind(claimUid).first();
  assert.equal(userRec.status, "PENDING_CLAIM");
  assert.equal(userRec.password_hash, "");

  // Subsequent retry succeeds without error
  const retryClaim = await authService.claimAccount({
    rawCompoundClaimToken: claim.claimId,
    newPassword: "Password123!",
    verifiedIdentityProofToken: idToken
  });
  assert.equal(retryClaim.success, true);

  const finalUser = await d1.prepare("SELECT status FROM auth_users WHERE uid = ?").bind(claimUid).first();
  assert.equal(finalUser.status, "ACTIVE");

  // Test 2: Injected DB failure during password reset
  const resetReq = await authService.requestPasswordReset(claimEmail);
  assert.ok(resetReq.resetToken);

  d1.injectNextFailure("SIMULATED_D1_RESET_CRASH");

  await assert.rejects(
    authService.resetPassword(resetReq.resetToken, "NewSecurePassword123!"),
    /SIMULATED_D1_RESET_CRASH/
  );

  const [resetTokenId] = resetReq.resetToken.split(".");
  const resetRec = await d1.prepare("SELECT used FROM password_reset_tokens WHERE token_id = ?").bind(resetTokenId).first();
  assert.equal(resetRec.used, 0, "Reset token must be reverted to used=0 if password update fails");

  // Subsequent retry succeeds
  const retryReset = await authService.resetPassword(resetReq.resetToken, "NewSecurePassword123!");
  assert.equal(retryReset.success, true);
});
