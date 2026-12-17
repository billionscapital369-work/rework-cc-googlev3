import { hashPassword, verifyPassword, generateCryptoToken, sha256Hex } from "./crypto-utils.js";
import { createAccessToken, verifyAccessToken } from "./token-manager.js";
import { verifyExternalIdentityProof, verifyAdminAuthorization } from "./idp-verifier.js";

const VALID_ROLES = new Set(["PATIENT", "DOCTOR", "RECEPTIONIST", "ADMIN"]);

export class AuthService {
  /**
   * @param {import('../../tests/helpers/sqlite-harness.js').D1SqliteAdapter | any} d1
   * @param {string} jwtSecret
   */
  constructor(d1, jwtSecret) {
    if (!jwtSecret || typeof jwtSecret !== "string" || jwtSecret.length < 32) {
      throw new Error("SECURE_JWT_SECRET_REQUIRED");
    }
    this.d1 = d1;
    this.jwtSecret = jwtSecret;
    this.maxFailedAttempts = 5;
    this.lockoutDurationMs = 15 * 60 * 1000; // 15 minutes
  }

  async checkLoginThrottle(identifier) {
    const row = await this.d1
      .prepare("SELECT failed_attempts, lockout_until FROM login_throttling WHERE identifier = ?")
      .bind(identifier)
      .first();

    if (!row) return { throttled: false };
    const now = Date.now();
    if (row.lockout_until && new Date(row.lockout_until).getTime() > now) {
      return { throttled: true, lockoutUntil: row.lockout_until };
    }
    if (row.lockout_until && new Date(row.lockout_until).getTime() <= now) {
      await this.clearLoginThrottle(identifier);
    }
    return { throttled: false };
  }

  async recordFailedLogin(identifier) {
    const now = new Date();
    const row = await this.d1
      .prepare("SELECT failed_attempts FROM login_throttling WHERE identifier = ?")
      .bind(identifier)
      .first();

    const attempts = row ? Number(row.failed_attempts || 0) + 1 : 1;
    let lockoutUntil = "";
    if (attempts >= this.maxFailedAttempts) {
      lockoutUntil = new Date(now.getTime() + this.lockoutDurationMs).toISOString();
    }

    await this.d1
      .prepare(
        `INSERT INTO login_throttling (identifier, failed_attempts, lockout_until, last_failed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(identifier) DO UPDATE SET
           failed_attempts = excluded.failed_attempts,
           lockout_until = excluded.lockout_until,
           last_failed_at = excluded.last_failed_at`
      )
      .bind(identifier, attempts, lockoutUntil, now.toISOString())
      .run();
  }

  async clearLoginThrottle(identifier) {
    await this.d1.prepare("DELETE FROM login_throttling WHERE identifier = ?").bind(identifier).run();
  }

  async registerUser({ uid, email, password, role = "PATIENT", clinicId = "" }) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !password || password.length < 8) {
      throw new Error("INVALID_CREDENTIALS");
    }
    const assignedRole = VALID_ROLES.has(role) && role !== "ADMIN" ? role : "PATIENT";

    const existing = await this.d1.prepare("SELECT uid FROM auth_users WHERE email = ?").bind(cleanEmail).first();
    if (existing) {
      throw new Error("REGISTRATION_FAILED");
    }

    const userId = uid || `u_${generateCryptoToken(12)}`;
    const { passwordHash, salt, iterations } = await hashPassword(password);
    const now = new Date().toISOString();

    const stmts = [
      this.d1.prepare(
        `INSERT INTO auth_users (uid, email, password_hash, salt, iterations, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
      ).bind(userId, cleanEmail, passwordHash, salt, iterations, assignedRole, now, now)
    ];

    if (clinicId) {
      stmts.push(
        this.d1.prepare(
          `INSERT OR IGNORE INTO clinic_memberships (clinic_id, uid, is_owner, is_staff, is_doctor, is_receptionist, active, created_at, updated_at)
           VALUES (?, ?, 0, ?, ?, ?, 1, ?, ?)`
        ).bind(
          clinicId,
          userId,
          ["DOCTOR", "RECEPTIONIST"].includes(assignedRole) ? 1 : 0,
          assignedRole === "DOCTOR" ? 1 : 0,
          assignedRole === "RECEPTIONIST" ? 1 : 0,
          now,
          now
        )
      );
    }

    if (typeof this.d1.batch === "function") {
      await this.d1.batch(stmts);
    } else {
      for (const s of stmts) {
        await s.run();
      }
    }

    return { uid: userId, email: cleanEmail, role: assignedRole };
  }

  async login({ email, password, clientIp = "127.0.0.1" }) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const throttleKeyEmail = `email:${cleanEmail}`;
    const throttleKeyIp = `ip:${clientIp}`;

    const [emailThrottle, ipThrottle] = await Promise.all([
      this.checkLoginThrottle(throttleKeyEmail),
      this.checkLoginThrottle(throttleKeyIp)
    ]);

    if (emailThrottle.throttled || ipThrottle.throttled) {
      throw new Error("TOO_MANY_REQUESTS");
    }

    const user = await this.d1.prepare("SELECT * FROM auth_users WHERE email = ?").bind(cleanEmail).first();
    if (!user || user.status !== "ACTIVE") {
      await Promise.all([
        this.recordFailedLogin(throttleKeyEmail),
        this.recordFailedLogin(throttleKeyIp)
      ]);
      throw new Error("INVALID_CREDENTIALS");
    }

    const valid = await verifyPassword(password, user.password_hash, user.salt, user.iterations);
    if (!valid) {
      await Promise.all([
        this.recordFailedLogin(throttleKeyEmail),
        this.recordFailedLogin(throttleKeyIp)
      ]);
      throw new Error("INVALID_CREDENTIALS");
    }

    await Promise.all([
      this.clearLoginThrottle(throttleKeyEmail),
      this.clearLoginThrottle(throttleKeyIp)
    ]);

    const accessToken = await createAccessToken({ uid: user.uid, email: user.email, role: user.role }, this.jwtSecret, { expiresInSeconds: 900 });
    const rawRefreshToken = generateCryptoToken(32);
    const refreshHash = await sha256Hex(rawRefreshToken);
    const familyId = generateCryptoToken(16);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const tokenId = `rt_${generateCryptoToken(12)}`;

    await this.d1
      .prepare(
        `INSERT INTO refresh_tokens (token_id, uid, token_hash, family_id, revoked, expires_at, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(tokenId, user.uid, refreshHash, familyId, expiresAt, now.toISOString())
      .run();

    return {
      accessToken,
      refreshToken: `${tokenId}.${rawRefreshToken}`,
      user: { uid: user.uid, email: user.email, role: user.role }
    };
  }

  /**
   * D1-Atomically safe refresh session with conditional updates and batching.
   * Prevents simultaneous race conditions: if two requests present the same refresh token,
   * only the first succeeds while the second hits `revoked = 1` or conditional update failure,
   * triggering atomic family-wide revocation (`REFRESH_TOKEN_REUSE_DETECTED`).
   */
  async refreshSession(rawCompoundRefreshToken) {
    if (!rawCompoundRefreshToken || typeof rawCompoundRefreshToken !== "string") {
      throw new Error("INVALID_REFRESH_TOKEN");
    }
    const parts = rawCompoundRefreshToken.split(".");
    if (parts.length !== 2) throw new Error("INVALID_REFRESH_TOKEN_FORMAT");
    const [tokenId, secretToken] = parts;

    const stored = await this.d1.prepare("SELECT * FROM refresh_tokens WHERE token_id = ?").bind(tokenId).first();
    if (!stored) {
      throw new Error("INVALID_REFRESH_TOKEN");
    }

    if (stored.revoked === 1) {
      // ATOMIC REUSE DETECTION: Revoke entire token family in batch
      await this.d1
        .prepare("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?")
        .bind(stored.family_id)
        .run();
      throw new Error("REFRESH_TOKEN_REUSE_DETECTED");
    }

    if (new Date(stored.expires_at).getTime() < Date.now()) {
      throw new Error("REFRESH_TOKEN_EXPIRED");
    }

    const incomingHash = await sha256Hex(secretToken);
    if (incomingHash !== stored.token_hash) {
      await this.d1
        .prepare("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?")
        .bind(stored.family_id)
        .run();
      throw new Error("REFRESH_TOKEN_REUSE_DETECTED");
    }

    // CONDITIONAL ATOMIC ROTATION: ensure row is still unrevoked at execution moment
    const revokeResult = await this.d1
      .prepare("UPDATE refresh_tokens SET revoked = 1 WHERE token_id = ? AND revoked = 0")
      .bind(tokenId)
      .run();

    if (!revokeResult.meta || revokeResult.meta.changes === 0) {
      // Concurrent rotation detected
      await this.d1
        .prepare("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?")
        .bind(stored.family_id)
        .run();
      throw new Error("REFRESH_TOKEN_REUSE_DETECTED");
    }

    const user = await this.d1.prepare("SELECT * FROM auth_users WHERE uid = ?").bind(stored.uid).first();
    if (!user || user.status !== "ACTIVE") {
      throw new Error("USER_UNAVAILABLE");
    }

    const accessToken = await createAccessToken({ uid: user.uid, email: user.email, role: user.role }, this.jwtSecret, { expiresInSeconds: 900 });
    const newRawRefresh = generateCryptoToken(32);
    const newRefreshHash = await sha256Hex(newRawRefresh);
    const newTokenId = `rt_${generateCryptoToken(12)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await this.d1
      .prepare(
        `INSERT INTO refresh_tokens (token_id, uid, token_hash, family_id, revoked, expires_at, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(newTokenId, user.uid, newRefreshHash, stored.family_id, expiresAt, now.toISOString())
      .run();

    return {
      accessToken,
      refreshToken: `${newTokenId}.${newRawRefresh}`
    };
  }

  async logout(rawCompoundRefreshToken) {
    if (!rawCompoundRefreshToken) return { success: true };
    const parts = rawCompoundRefreshToken.split(".");
    if (parts.length === 2) {
      const [tokenId] = parts;
      await this.d1.prepare("UPDATE refresh_tokens SET revoked = 1 WHERE token_id = ?").bind(tokenId).run();
    }
    return { success: true };
  }

  async requestPasswordReset(email) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const user = await this.d1.prepare("SELECT uid FROM auth_users WHERE email = ?").bind(cleanEmail).first();
    if (!user) return { success: true, resetToken: null };

    const rawToken = generateCryptoToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const tokenId = `pr_${generateCryptoToken(12)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString(); // 1 hour

    await this.d1
      .prepare(
        `INSERT INTO password_reset_tokens (token_id, uid, token_hash, expires_at, used, created_at)
         VALUES (?, ?, ?, ?, 0, ?)`
      )
      .bind(tokenId, user.uid, tokenHash, expiresAt, now.toISOString())
      .run();

    return { success: true, resetToken: `${tokenId}.${rawToken}` };
  }

  /**
   * D1-Atomically safe password reset consumption with conditional updates.
   */
  async resetPassword(rawCompoundResetToken, newPassword) {
    if (!rawCompoundResetToken || !newPassword || newPassword.length < 8) {
      throw new Error("INVALID_RESET_REQUEST");
    }
    const parts = rawCompoundResetToken.split(".");
    if (parts.length !== 2) throw new Error("INVALID_RESET_TOKEN");
    const [tokenId, secretToken] = parts;

    const stored = await this.d1.prepare("SELECT * FROM password_reset_tokens WHERE token_id = ?").bind(tokenId).first();
    if (!stored || stored.used === 1 || new Date(stored.expires_at).getTime() < Date.now()) {
      throw new Error("INVALID_OR_EXPIRED_RESET_TOKEN");
    }

    const incomingHash = await sha256Hex(secretToken);
    if (incomingHash !== stored.token_hash) {
      throw new Error("INVALID_RESET_TOKEN");
    }

    // CONDITIONAL ATOMIC MARK USED
    const useResult = await this.d1
      .prepare("UPDATE password_reset_tokens SET used = 1 WHERE token_id = ? AND used = 0")
      .bind(tokenId)
      .run();

    if (!useResult.meta || useResult.meta.changes === 0) {
      throw new Error("INVALID_OR_EXPIRED_RESET_TOKEN");
    }

    const { passwordHash, salt, iterations } = await hashPassword(newPassword);
    const now = new Date().toISOString();

    const stmts = [
      this.d1.prepare("UPDATE auth_users SET password_hash = ?, salt = ?, iterations = ?, updated_at = ? WHERE uid = ?")
        .bind(passwordHash, salt, iterations, now, stored.uid),
      this.d1.prepare("UPDATE refresh_tokens SET revoked = 1 WHERE uid = ?")
        .bind(stored.uid)
    ];

    try {
      if (typeof this.d1.batch === "function") {
        await this.d1.batch(stmts);
      } else {
        for (const s of stmts) {
          await s.run();
        }
      }
    } catch (err) {
      await this.d1
        .prepare("UPDATE password_reset_tokens SET used = 0 WHERE token_id = ?")
        .bind(tokenId)
        .run()
        .catch(() => {});
      throw err;
    }

    return { success: true };
  }

  /**
   * Generates a secure account claim link.
   * Verifies server-side administrator authorization via authorizationHeader.
   */
  async generateAccountClaimLink({ authorizationHeader, uid, email }) {
    await verifyAdminAuthorization(authorizationHeader, this.jwtSecret);

    const cleanEmail = String(email || "").trim().toLowerCase();
    const user = await this.d1.prepare("SELECT uid, email FROM auth_users WHERE uid = ? AND email = ?").bind(uid, cleanEmail).first();
    if (!user) throw new Error("USER_NOT_FOUND");

    const rawToken = generateCryptoToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const claimId = `ac_${generateCryptoToken(12)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(); // 24 hours

    await this.d1
      .prepare(
        `INSERT INTO account_claim_tokens (claim_id, uid, email, token_hash, expires_at, claimed, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      )
      .bind(claimId, user.uid, user.email, tokenHash, expiresAt, now.toISOString())
      .run();

    return { claimId: `${claimId}.${rawToken}`, expiresAt };
  }

  /**
   * Securely claims an existing Google-only account.
   * Requires cryptographically verified external IdP identity proof (signature, issuer, aud, exp, sub, email).
   * Enforces server-side verification: client booleans are never accepted.
   * Validates exact UID + email match and executes atomically via D1 batch/conditional updates.
   */
  async claimAccount({ rawCompoundClaimToken, newPassword, verifiedIdentityProofToken, expectedGoogleClientId = "clinicqueue-auth-client-id.apps.googleusercontent.com", testJwks = null }) {
    if (!rawCompoundClaimToken || !newPassword || newPassword.length < 8) {
      throw new Error("INVALID_CLAIM_REQUEST");
    }

    // Cryptographically verify identity proof server-side
    const verifiedIdp = await verifyExternalIdentityProof(verifiedIdentityProofToken, expectedGoogleClientId, { testJwks });

    const parts = rawCompoundClaimToken.split(".");
    if (parts.length !== 2) throw new Error("INVALID_CLAIM_TOKEN");
    const [claimId, secretToken] = parts;

    const stored = await this.d1.prepare("SELECT * FROM account_claim_tokens WHERE claim_id = ?").bind(claimId).first();
    if (!stored || stored.claimed === 1 || new Date(stored.expires_at).getTime() < Date.now()) {
      throw new Error("INVALID_OR_EXPIRED_CLAIM_TOKEN");
    }

    const incomingHash = await sha256Hex(secretToken);
    if (incomingHash !== stored.token_hash) {
      throw new Error("INVALID_CLAIM_TOKEN");
    }

    // Verify user record exists and matches both stored claim and IdP assertion exactly
    const user = await this.d1
      .prepare("SELECT uid, email FROM auth_users WHERE uid = ? AND email = ?")
      .bind(stored.uid, stored.email)
      .first();

    if (!user || user.uid !== verifiedIdp.uid || user.email !== verifiedIdp.email) {
      throw new Error("MANDATORY_ACCOUNT_IDENTITY_MISMATCH");
    }

    // CONDITIONAL ATOMIC CLAIM CONSUMPTION
    const claimResult = await this.d1
      .prepare("UPDATE account_claim_tokens SET claimed = 1 WHERE claim_id = ? AND claimed = 0")
      .bind(claimId)
      .run();

    if (!claimResult.meta || claimResult.meta.changes === 0) {
      throw new Error("INVALID_OR_EXPIRED_CLAIM_TOKEN");
    }

    const { passwordHash, salt, iterations } = await hashPassword(newPassword);
    const now = new Date().toISOString();

    const activationStmts = [
      this.d1.prepare(
        "UPDATE auth_users SET password_hash = ?, salt = ?, iterations = ?, status = 'ACTIVE', updated_at = ? WHERE uid = ?"
      ).bind(passwordHash, salt, iterations, now, user.uid)
    ];

    try {
      if (typeof this.d1.batch === "function") {
        await this.d1.batch(activationStmts);
      } else {
        for (const s of activationStmts) {
          await s.run();
        }
      }
    } catch (err) {
      await this.d1
        .prepare("UPDATE account_claim_tokens SET claimed = 0 WHERE claim_id = ?")
        .bind(claimId)
        .run()
        .catch(() => {});
      throw err;
    }

    return { success: true, uid: user.uid, email: user.email };
  }
}
