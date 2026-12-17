import { hashPassword, verifyPassword, generateCryptoToken, sha256Hex } from "./crypto-utils.js";
import { assertSecureJwtSecret, createAccessToken } from "./token-manager.js";
import { verifyProductionGoogleOidcToken, verifyAdminAuthorization } from "./idp-verifier.js";

const INVITABLE_STAFF_ROLES = new Set(["DOCTOR", "RECEPTIONIST"]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ACCESS_TOKEN_TTL_SECONDS = 900;

export class AuthService {
  /**
   * @param {import('../../tests/helpers/sqlite-harness.js').D1SqliteAdapter | any} d1
   * @param {string} jwtSecret
   * @param {{ googleClientId?: string, idpVerifier?: (idToken: string, expectedClientId: string) => Promise<{ verified: boolean, uid: string, email: string }> }} [options]
   */
  constructor(d1, jwtSecret, options = {}) {
    this.jwtSecret = assertSecureJwtSecret(jwtSecret);
    this.d1 = d1;
    this.googleClientId = typeof options.googleClientId === "string" ? options.googleClientId.trim() : "";
    // Internal test-only injection point. Production HTTP paths never configure or override this.
    this.idpVerifier = typeof options.idpVerifier === "function" ? options.idpVerifier : null;
    this.maxFailedAttempts = 5;
    this.lockoutDurationMs = 15 * 60 * 1000; // 15 minutes
  }

  async resolvePrimaryClinicId(uid) {
    if (!uid) return "";
    const membership = await this.d1
      .prepare(
        `SELECT clinic_id FROM clinic_memberships
         WHERE uid = ? AND active = 1
         ORDER BY is_owner DESC, is_staff DESC, updated_at DESC
         LIMIT 1`
      )
      .bind(uid)
      .first();
    if (membership?.clinic_id) return membership.clinic_id;

    const owned = await this.d1
      .prepare("SELECT id FROM clinics WHERE owner_uid = ? AND active = 1 LIMIT 1")
      .bind(uid)
      .first();
    return owned?.id || "";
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

  /**
   * Public self-registration is strictly restricted to PATIENT accounts.
   * Never accepts privileged roles (DOCTOR, RECEPTIONIST, ADMIN) or auto-joins staff memberships.
   */
  async registerUser({ email, password, role }) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !EMAIL_REGEX.test(cleanEmail) || typeof password !== "string" || password.length < 8) {
      throw new Error("INVALID_CREDENTIALS");
    }

    if (role !== undefined && role !== null && String(role).trim() !== "") {
      const requestedRole = String(role).trim().toUpperCase();
      if (requestedRole !== "PATIENT") {
        throw new Error("FORBIDDEN_ROLE_ASSIGNMENT");
      }
    }

    const existing = await this.d1.prepare("SELECT uid FROM auth_users WHERE email = ?").bind(cleanEmail).first();
    if (existing) {
      throw new Error("REGISTRATION_FAILED");
    }

    const userId = `u_${generateCryptoToken(12)}`;
    const { passwordHash, salt, iterations } = await hashPassword(password);
    const now = new Date().toISOString();

    await this.d1
      .prepare(
        `INSERT INTO auth_users (uid, email, password_hash, salt, iterations, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'PATIENT', 'ACTIVE', ?, ?)`
      )
      .bind(userId, cleanEmail, passwordHash, salt, iterations, now, now)
      .run();

    const user = { uid: userId, email: cleanEmail, role: "PATIENT" };
    return {
      uid: userId,
      email: cleanEmail,
      role: "PATIENT",
      user
    };
  }

  /**
   * Creates a clinic-bound, single-use, expiring staff invitation.
   * Caller must be an authenticated owner/admin of THAT specific clinic.
   */
  async createStaffInvitation({ actorIdentity, clinicId, targetEmail, role, targetUid = "", expiresInHours = 24 }) {
    if (!actorIdentity?.uid) {
      throw new Error("UNAUTHENTICATED");
    }
    const cleanClinicId = String(clinicId || "").trim();
    const cleanEmail = String(targetEmail || "").trim().toLowerCase();
    const cleanRole = String(role || "").trim().toUpperCase();
    const cleanTargetUid = String(targetUid || "").trim();

    if (!cleanClinicId || !EMAIL_REGEX.test(cleanEmail)) {
      throw new Error("INVALID_INVITATION_REQUEST");
    }
    if (!INVITABLE_STAFF_ROLES.has(cleanRole)) {
      throw new Error("INVALID_INVITATION_ROLE");
    }

    const clinic = await this.d1
      .prepare("SELECT id, owner_uid, active FROM clinics WHERE id = ?")
      .bind(cleanClinicId)
      .first();
    if (!clinic || clinic.active !== 1) {
      throw new Error("CLINIC_NOT_FOUND");
    }

    const membership = await this.d1
      .prepare("SELECT is_owner, active FROM clinic_memberships WHERE clinic_id = ? AND uid = ? AND active = 1")
      .bind(cleanClinicId, actorIdentity.uid)
      .first();

    const isClinicOwnerOrAdmin = clinic.owner_uid === actorIdentity.uid || membership?.is_owner === 1;
    if (!isClinicOwnerOrAdmin) {
      throw new Error("FORBIDDEN_NOT_CLINIC_ADMIN");
    }

    const ttlHours = Math.max(1, Math.min(168, Number(expiresInHours) || 24));
    const rawSecret = generateCryptoToken(32);
    const tokenHash = await sha256Hex(rawSecret);
    const inviteId = `inv_${generateCryptoToken(12)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000).toISOString();

    await this.d1
      .prepare(
        `INSERT INTO staff_invitations (
          invite_id, clinic_id, target_email, target_uid, intended_role,
          token_hash, invited_by_uid, expires_at, accepted, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .bind(
        inviteId,
        cleanClinicId,
        cleanEmail,
        cleanTargetUid,
        cleanRole,
        tokenHash,
        actorIdentity.uid,
        expiresAt,
        now.toISOString()
      )
      .run();

    return {
      inviteToken: `${inviteId}.${rawSecret}`,
      clinicId: cleanClinicId,
      targetEmail: cleanEmail,
      role: cleanRole,
      expiresAt
    };
  }

  /**
   * Verifies and consumes a single-use clinic staff invitation for the authenticated user.
   */
  async acceptStaffInvitation({ actorIdentity, inviteToken }) {
    if (!actorIdentity?.uid) {
      throw new Error("UNAUTHENTICATED");
    }
    if (!inviteToken || typeof inviteToken !== "string") {
      throw new Error("INVALID_INVITATION_TOKEN");
    }
    const parts = inviteToken.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error("INVALID_INVITATION_TOKEN");
    }
    const [inviteId, secretToken] = parts;

    const invite = await this.d1
      .prepare("SELECT * FROM staff_invitations WHERE invite_id = ?")
      .bind(inviteId)
      .first();

    if (!invite || invite.accepted === 1 || new Date(invite.expires_at).getTime() <= Date.now()) {
      throw new Error("INVALID_OR_EXPIRED_INVITATION");
    }

    const incomingHash = await sha256Hex(secretToken);
    if (incomingHash !== invite.token_hash) {
      throw new Error("INVALID_INVITATION_TOKEN");
    }

    const user = await this.d1
      .prepare("SELECT uid, email, role, status FROM auth_users WHERE uid = ?")
      .bind(actorIdentity.uid)
      .first();
    if (!user || user.status !== "ACTIVE") {
      throw new Error("USER_UNAVAILABLE");
    }

    if (user.email.trim().toLowerCase() !== invite.target_email.trim().toLowerCase()) {
      throw new Error("INVITATION_IDENTITY_MISMATCH");
    }
    if (invite.target_uid && invite.target_uid !== user.uid) {
      throw new Error("INVITATION_IDENTITY_MISMATCH");
    }

    const consumeRes = await this.d1
      .prepare(
        "UPDATE staff_invitations SET accepted = 1, accepted_by_uid = ?, accepted_at = ? WHERE invite_id = ? AND accepted = 0"
      )
      .bind(user.uid, new Date().toISOString(), inviteId)
      .run();

    if (!consumeRes.meta || consumeRes.meta.changes === 0) {
      throw new Error("INVALID_OR_EXPIRED_INVITATION");
    }

    const now = new Date().toISOString();
    const isDoctor = invite.intended_role === "DOCTOR" ? 1 : 0;
    const isReceptionist = invite.intended_role === "RECEPTIONIST" ? 1 : 0;

    const stmts = [
      this.d1
        .prepare("UPDATE auth_users SET role = ?, updated_at = ? WHERE uid = ?")
        .bind(invite.intended_role, now, user.uid),
      this.d1
        .prepare(
          `INSERT INTO clinic_memberships (clinic_id, uid, is_owner, is_staff, is_doctor, is_receptionist, active, created_at, updated_at)
           VALUES (?, ?, 0, 1, ?, ?, 1, ?, ?)
           ON CONFLICT(clinic_id, uid) DO UPDATE SET
             is_staff = 1,
             is_doctor = MAX(clinic_memberships.is_doctor, excluded.is_doctor),
             is_receptionist = MAX(clinic_memberships.is_receptionist, excluded.is_receptionist),
             active = 1,
             updated_at = excluded.updated_at`
        )
        .bind(invite.clinic_id, user.uid, isDoctor, isReceptionist, now, now)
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
        .prepare("UPDATE staff_invitations SET accepted = 0, accepted_by_uid = '', accepted_at = '' WHERE invite_id = ?")
        .bind(inviteId)
        .run()
        .catch(() => {});
      throw err;
    }

    return {
      success: true,
      clinicId: invite.clinic_id,
      uid: user.uid,
      email: user.email,
      role: invite.intended_role
    };
  }

  async login({ email, password, clientIp = "127.0.0.1" }) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const safeIp = String(clientIp || "").trim() || "127.0.0.1";
    const throttleKeyEmail = `email:${cleanEmail}`;
    const throttleKeyIp = `ip:${safeIp}`;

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

    const clinicId = await this.resolvePrimaryClinicId(user.uid);
    const accessToken = await createAccessToken(
      { uid: user.uid, email: user.email, role: user.role },
      this.jwtSecret,
      { expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS }
    );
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
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: {
        uid: user.uid,
        email: user.email,
        role: user.role,
        ...(clinicId ? { clinicId } : {})
      }
    };
  }

  /**
   * D1-Atomically safe refresh session with conditional updates and batching.
   * Triggers family-wide revocation (`REFRESH_TOKEN_REUSE_DETECTED`) on reuse.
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
      await this.d1
        .prepare("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?")
        .bind(stored.family_id)
        .run();
      throw new Error("REFRESH_TOKEN_REUSE_DETECTED");
    }

    if (new Date(stored.expires_at).getTime() <= Date.now()) {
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

    const revokeResult = await this.d1
      .prepare("UPDATE refresh_tokens SET revoked = 1 WHERE token_id = ? AND revoked = 0")
      .bind(tokenId)
      .run();

    if (!revokeResult.meta || revokeResult.meta.changes === 0) {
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

    const clinicId = await this.resolvePrimaryClinicId(user.uid);
    const accessToken = await createAccessToken(
      { uid: user.uid, email: user.email, role: user.role },
      this.jwtSecret,
      { expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS }
    );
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
      refreshToken: `${newTokenId}.${newRawRefresh}`,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: {
        uid: user.uid,
        email: user.email,
        role: user.role,
        ...(clinicId ? { clinicId } : {})
      }
    };
  }

  async logout(rawCompoundRefreshToken) {
    if (!rawCompoundRefreshToken || typeof rawCompoundRefreshToken !== "string") {
      return { success: true };
    }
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
    const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString();

    await this.d1
      .prepare(
        `INSERT INTO password_reset_tokens (token_id, uid, token_hash, expires_at, used, created_at)
         VALUES (?, ?, ?, ?, 0, ?)`
      )
      .bind(tokenId, user.uid, tokenHash, expiresAt, now.toISOString())
      .run();

    return { success: true, resetToken: `${tokenId}.${rawToken}` };
  }

  async resetPassword(rawCompoundResetToken, newPassword) {
    if (!rawCompoundResetToken || typeof rawCompoundResetToken !== "string" || !newPassword || newPassword.length < 8) {
      throw new Error("INVALID_RESET_REQUEST");
    }
    const parts = rawCompoundResetToken.split(".");
    if (parts.length !== 2) throw new Error("INVALID_RESET_TOKEN");
    const [tokenId, secretToken] = parts;

    const stored = await this.d1.prepare("SELECT * FROM password_reset_tokens WHERE token_id = ?").bind(tokenId).first();
    if (!stored || stored.used === 1 || new Date(stored.expires_at).getTime() <= Date.now()) {
      throw new Error("INVALID_OR_EXPIRED_RESET_TOKEN");
    }

    const incomingHash = await sha256Hex(secretToken);
    if (incomingHash !== stored.token_hash) {
      throw new Error("INVALID_RESET_TOKEN");
    }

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
      this.d1
        .prepare("UPDATE auth_users SET password_hash = ?, salt = ?, iterations = ?, updated_at = ? WHERE uid = ?")
        .bind(passwordHash, salt, iterations, now, stored.uid),
      this.d1
        .prepare("UPDATE refresh_tokens SET revoked = 1 WHERE uid = ?")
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

  async generateAccountClaimLink({ authorizationHeader, uid, email }) {
    await verifyAdminAuthorization(authorizationHeader, this.jwtSecret);

    const cleanEmail = String(email || "").trim().toLowerCase();
    const user = await this.d1
      .prepare("SELECT uid, email, status FROM auth_users WHERE uid = ? AND email = ?")
      .bind(uid, cleanEmail)
      .first();
    if (!user) throw new Error("USER_NOT_FOUND");
    if (user.status !== "PENDING_CLAIM") {
      throw new Error("ACCOUNT_ALREADY_CLAIMED_OR_DISABLED");
    }

    const rawToken = generateCryptoToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const claimId = `ac_${generateCryptoToken(12)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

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
   * Securely claims an existing Google-only account (`PENDING_CLAIM`).
   * Strictly uses server-configured `this.googleClientId` and server-controlled verifier.
   * Never accepts `testJwks`, `expectedGoogleClientId`, `issuer`, or verification options from callers.
   */
  async claimAccount({ rawCompoundClaimToken, newPassword, verifiedIdentityProofToken }) {
    if (
      !rawCompoundClaimToken ||
      typeof rawCompoundClaimToken !== "string" ||
      !newPassword ||
      typeof newPassword !== "string" ||
      newPassword.length < 8
    ) {
      throw new Error("INVALID_CLAIM_REQUEST");
    }
    if (!this.googleClientId) {
      throw new Error("SECURE_GOOGLE_CLIENT_ID_REQUIRED");
    }

    const verifiedIdp = this.idpVerifier
      ? await this.idpVerifier(verifiedIdentityProofToken, this.googleClientId)
      : await verifyProductionGoogleOidcToken(verifiedIdentityProofToken, this.googleClientId);

    const parts = rawCompoundClaimToken.split(".");
    if (parts.length !== 2) throw new Error("INVALID_CLAIM_TOKEN");
    const [claimId, secretToken] = parts;

    const stored = await this.d1.prepare("SELECT * FROM account_claim_tokens WHERE claim_id = ?").bind(claimId).first();
    if (!stored || stored.claimed === 1 || new Date(stored.expires_at).getTime() <= Date.now()) {
      throw new Error("INVALID_OR_EXPIRED_CLAIM_TOKEN");
    }

    const incomingHash = await sha256Hex(secretToken);
    if (incomingHash !== stored.token_hash) {
      throw new Error("INVALID_CLAIM_TOKEN");
    }

    const user = await this.d1
      .prepare("SELECT uid, email, role, status FROM auth_users WHERE uid = ? AND email = ?")
      .bind(stored.uid, stored.email)
      .first();

    if (!user || user.uid !== verifiedIdp.uid || user.email.trim().toLowerCase() !== verifiedIdp.email.trim().toLowerCase()) {
      throw new Error("MANDATORY_ACCOUNT_IDENTITY_MISMATCH");
    }
    if (user.status !== "PENDING_CLAIM") {
      throw new Error("INVALID_OR_EXPIRED_CLAIM_TOKEN");
    }

    // Prevent duplicate active accounts with the same email
    const duplicate = await this.d1
      .prepare("SELECT uid FROM auth_users WHERE email = ? AND uid != ?")
      .bind(verifiedIdp.email, user.uid)
      .first();
    if (duplicate) {
      throw new Error("DUPLICATE_ACCOUNT_CONFLICT");
    }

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
      this.d1
        .prepare(
          "UPDATE auth_users SET password_hash = ?, salt = ?, iterations = ?, status = 'ACTIVE', updated_at = ? WHERE uid = ? AND status = 'PENDING_CLAIM'"
        )
        .bind(passwordHash, salt, iterations, now, user.uid)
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

    return {
      success: true,
      claimed: true,
      uid: user.uid,
      email: user.email,
      role: user.role
    };
  }
}
