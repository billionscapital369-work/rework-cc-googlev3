# ClinicQueue — Phase 3: Isolated First-Party Authentication Architecture & Implementation Report

**Status:** Phase 3 Isolated Authentication Prototype Complete — **STOPPED awaiting explicit Phase 4 approval**  
**Repository:** `https://github.com/billionscapital369-work/rework-cc-googlev3` (`main` @ `5b8b9aa`)  
**Production Impact:** **Zero** (`app/`, `src/`, `patient-pwa/`, `clinic-api/`, `functions/`, `master-dashboard/`, `firestore.rules`, and `.github/` are completely unmodified; Google Auth and Firebase remain fully active; zero Cloudflare resources provisioned or deployed).

---

## 1. Authentication Architecture

Phase 3 implements an isolated, secure, first-party authentication service designed to run on Cloudflare Workers and D1 without relying on Firebase Authentication or Google Sign-In.

### Core Architectural Principles
1. **Zero Plaintext Storage:** Passwords are hashed using **PBKDF2-SHA256** with 100,000 iterations and unique 16-byte cryptographically random salts generated via Web Crypto API (`crypto.getRandomValues`). Refresh tokens and password reset tokens are stored exclusively as SHA-256 hashes (`token_hash`).
2. **Short-Lived Access Tokens & Rotation:** Access tokens are HS256-signed JWTs with a 15-minute expiration (`exp`). Refresh tokens are 7-day cryptographically random tokens bound to token families with automatic rotation on every refresh.
3. **Reuse Detection & Token-Family Revocation:** If an already-rotated or revoked refresh token is presented, the system detects a potential replay/theft attack and immediately revokes the entire token family.
4. **Login Throttling & Abuse Protection:** Tracks failed login attempts per identifier (`email` or IP) in D1 (`login_throttling`). Enforces a 15-minute lockout after 5 consecutive failures.
5. **Generic Error Responses:** All authentication failures (invalid email, wrong password, disabled account) return generic errors (`INVALID_CREDENTIALS`) to prevent email enumeration.

---

## 2. Database Schema Additions (Migration 0003)

Added in `cloudflare-prototype/migrations/0003_auth_schema.sql` (applied alongside migrations 0001 & 0002):
- `auth_users`: Primary table storing `uid`, `email` (UNIQUE), `password_hash`, `salt`, `iterations`, `role` (`PATIENT`, `DOCTOR`, `RECEPTIONIST`, `ADMIN`), and `status` (`PENDING_CLAIM`, `ACTIVE`, `DISABLED`).
- `refresh_tokens`: Stores `token_id` (PK), `uid` (FK), `token_hash` (UNIQUE), `family_id`, `revoked` (0/1), `expires_at`, and `created_at`.
- `password_reset_tokens`: Stores `token_id` (PK), `uid` (FK), `token_hash` (UNIQUE), `expires_at`, `used` (0/1), and `created_at`.
- `account_claim_tokens`: Stores `claim_id` (PK), `uid` (FK), `email`, `token_hash` (UNIQUE), `expires_at`, `claimed` (0/1), and `created_at` for existing Google-only users setting up a password.
- `login_throttling`: Stores `identifier` (PK), `failed_attempts`, `lockout_until`, and `last_failed_at`.

---

## 3. Token Lifecycle Documentation

1. **Access Token:**
   - **Issuance:** Granted upon successful `/login` or `/refresh`.
   - **Format:** HS256 JWT containing `{ uid, email, role, iat, exp }`.
   - **TTL:** 15 minutes (`900` seconds).
   - **Validation:** Cryptographically verified server-side using Web Crypto HMAC-SHA256 and expiration check.
2. **Refresh Token:**
   - **Issuance:** Granted upon successful `/login`. Compound format: `token_id.secret_token`.
   - **TTL:** 7 days.
   - **Storage:** Only SHA-256 hash stored in D1 (`refresh_tokens.token_hash`).
   - **Rotation:** Presenting a valid refresh token revokes it and issues a new refresh token within the same `family_id`.
   - **Reuse Detection:** Re-presenting a revoked refresh token revokes the entire `family_id` immediately.

---

## 4. Account-Claim Workflow for Existing Google-Only Users

To transition users currently authenticating via Google / Firebase Auth without losing their UID, email, role, or active appointments:
1. **Migration State:** Existing users exist in `auth_users` with `status = 'PENDING_CLAIM'` and an empty `password_hash`.
2. **Claim Request:** An administrator or the account-claim flow generates a secure, expiring (24-hour), single-use account claim token (`account_claim_tokens`) linked to their `uid` and verified email.
3. **Verification & Password Setup:** The user presents the claim token along with verified identity proof (e.g., verified OIDC token or magic link verification).
4. **Activation:** The service hashes the new password with PBKDF2-SHA256, updates `auth_users`, sets `status = 'ACTIVE'`, and marks the claim token as `claimed = 1`.
5. **Zero Duplicate Records:** The user retains their exact original `uid`, preserving all existing `clinic_memberships`, doctor bindings, and appointment history.

---

## 5. Role and Tenant-Isolation Matrix

| Role | Permissions & Access Scope | Tenant Isolation Enforcement |
|---|---|---|
| **PATIENT** | Book online appointments, view own active queue tickets and appointment history. | Scoped strictly to `booked_by_uid == identity.uid`. |
| **DOCTOR** | View assigned doctor queue, call next patient (`IN_CONSULTATION`), update consultation status. | Scoped strictly to `doctor_id` / `clinic_id` membership. |
| **RECEPTIONIST** | Register walk-in bookings, verify payments, mark absent/returned, view daily register. | Scoped strictly to `clinicId` membership where `is_receptionist == 1` or owner. |
| **ADMIN / OWNER** | Manage clinic profile, doctors, receptionists, view audit logs, close daily registers. | Scoped strictly to `clinic_id` where `owner_uid == identity.uid` or `is_owner == 1`. |

*Role Escalation Prevention:* Registration API enforces that unprivileged callers cannot self-register with the `ADMIN` role.

---

## 6. Master Licence Integration (Authoritative External API)

- **Authoritative Source:** Untouched Master Licence Control (`svanam-clinicqueue-control`, `https://clinicqueue-license-api.billionscapital369.workers.dev`).
- **Validation:** Server-side verification via `fetchAndVerifyMasterLicense(env)` checking `valid: true`, `status === 'ACTIVE'`, and matching project identity.
- **Fail-Closed Guarantee:** If the Master Licence API is unavailable, times out, or returns `PAUSED`, `EXPIRED`, or `NOT_FOUND`, the system fails closed immediately (`HTTP 503 LICENSE_SERVICE_UNAVAILABLE` or `HTTP 403 LICENSE_NOT_ACTIVE`), never granting access during an outage.

---

## 7. Test Results (`node --test cloudflare-prototype/tests/**/*.test.js`)

All **21** unit & integration tests passed successfully (`12` Phase 2 tests + `9` Phase 3 auth tests):
1. **Password hashing & constant-time verification:** PASS (`PBKDF2-SHA256` salt + iterations).
2. **Access token expiry & signing:** PASS (JWT HMAC-SHA256 signature and expiration check).
3. **Registration, login, token rotation & reuse detection:** PASS (Rotation issues fresh token; reuse of rotated token revokes family).
4. **Logout & session revocation:** PASS (Token marked revoked immediately).
5. **Password reset expiry & single-use:** PASS (Expired/reused reset tokens rejected).
6. **Login throttling & abuse protection:** PASS (Locked out after 5 failed attempts).
7. **Role enforcement & privilege escalation prevention:** PASS (Unauthorized admin creation blocked).
8. **Existing Google-only user account claim security:** PASS (Migrated user claims account preserving UID and role).
9. **Generic authentication errors:** PASS (Prevents email enumeration).
10. **Phase 2 D1 schema, concurrency, outbox, and WebSocket tests:** All 12 tests PASS.

---

## 8. Changed-File List

### Modified Existing Files (`1` file updated for test harness integration):
- `cloudflare-prototype/tests/helpers/sqlite-harness.js` (Included migration `0003_auth_schema.sql` in D1 test setup).

### Newly Created Files (Isolated under `cloudflare-prototype/` and `docs/`)
1. `cloudflare-prototype/migrations/0003_auth_schema.sql`
2. `cloudflare-prototype/src/auth/crypto-utils.js`
3. `cloudflare-prototype/src/auth/token-manager.js`
4. `cloudflare-prototype/src/auth/auth-service.js`
5. `cloudflare-prototype/tests/auth/auth.test.js`
6. `docs/cloudflare-phase-3/PHASE_3_AUTH_ARCHITECTURE.md`

---

## 9. Security Risks & Unresolved Issues

1. **Client Secure Storage:** When integrated with mobile/PWA clients in Phase 7–8, access tokens and refresh tokens must be stored securely (encrypted SharedPreferences on Android, HttpOnly cookies or secure localStorage for PWA).
2. **Rate Limiting Edge Distribution:** D1 login throttling protects against single-worker abuse, but distributed IP botnets require Cloudflare WAF Rate Limiting rules at the edge in production.
3. **Account Claim Identity Proof:** The prototype validates claim tokens cryptographically; production integration must require a valid Firebase ID token or cryptographic email verification link before issuing an account claim token.
