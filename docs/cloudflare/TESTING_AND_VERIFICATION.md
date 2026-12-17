# Testing & Verification Report

## 1. Executed & Verified Suites (Node.js Container)

1. **`cloudflare-prototype` Security & Prototype Suite** (`npm --prefix cloudflare-prototype test`):
   - **35/35 tests passed** (`node:sqlite` real SQLite harness, 0 skipped, 0 failed):
     - `tests/auth/auth.test.js` (13 tests): PBKDF2-SHA256 hashing, HS256 JWT validation, refresh rotation + family reuse revocation, logout, password reset single-use/expiry, rate-limit lockout recovery, RS256 Google OIDC verification, JWKS key rotation, identity mismatch defense, atomic DB rollback.
     - `tests/clinic-queue-room.test.js` (4 tests): Multi-doctor independent monotonic queues, capacity & Sunday holiday overrides, reassignment history, pre-commit rollback.
     - `tests/config-guard.test.js` (3 tests): Missing binding fail-closed, placeholder/default JWT secret & wildcard origin rejection, valid config acceptance.
     - `tests/d1-schema.test.js` (2 tests): Idempotent migrations (`0001`–`0004`) and foreign key/CHECK constraints across D1 tables including `staff_invitations`.
     - `tests/migrator.test.js` (1 test): Firestore-to-D1 dry-run validation & checksum reconciliation.
     - `tests/outbox-and-ws.test.js` (3 tests): Outbox transient failure/daily-close guard, DO cold hydration from D1, hibernated WebSocket PII scrubbing.
     - `tests/security-hardening.test.js` (8 tests):
       - Missing/default `SESSION_JWT_SECRET` fail-closed across auth/edge routes.
       - Strict CORS origin checks (`403 CORS_DENIED`) and `X-Role` header exclusion.
       - HTTP `claim-account` `403 FORBIDDEN_CALLER_IDP_OVERRIDE` on caller `testJwks`/`expectedGoogleClientId`/`jwksUrl`/`issuer` + strict boolean `email_verified === true`.
       - Account claim duplicate-account prevention & rollback safety.
       - `PATIENT`-only self-registration + clinic-admin `staff_invitations` (clinic isolation, identity binding, expiry, single-use).
       - `CF-Connecting-IP` rate throttling (ignores `X-Forwarded-For` / body `clientIp`).
       - DO WebSocket auth fail-closed, clinic staff role isolation, `tokenExp` expiry (`4001 TOKEN_EXPIRED`), `REAUTHENTICATE`, and `callNextPatient` role checks.
       - Master Licence `{ projectId }` POST verification (`TRIAL`, `LIFETIME`, `PAUSED`, `EXPIRED`, `NOT_FOUND`, `WRONG_PROJECT`, `503`).
     - `tests/worker-router.test.js` (1 test): End-to-end router dispatch with Master Licence & `PATIENT`-only registration.

2. **`clinic-api` Production Worker Tests** (`npm --prefix clinic-api test`):
   - **39/39 tests passed** (`auth-core`, `booking-core`, `booking-consistency-design`, `firestore-rest`, `license-session`).

3. **Firebase Cloud Functions Core Tests** (`npm --prefix functions test`):
   - **14/14 tests passed** (`booking-core`).

4. **Web Portal & Patient PWA Builds**:
   - Root Web Portal (`npm run lint && npm run build`): TypeScript typecheck & Vite production bundle succeeded.
   - Patient PWA (`npm --prefix patient-pwa run build`): TypeScript project build & Vite production bundle succeeded.

5. **Firestore Rules ESM Syntax Checks**:
   - `node --check firestore.test.js` and `node --check licensing-poc/firestore-claims.test.js` succeeded cleanly.

---

## 2. CI-Verified Only (Not Executed in Container)

Because Java / Android SDK and the Firebase Emulator Suite are not installed inside the container sandbox:
- **Android Debug APK & Robolectric Unit Tests** (`./gradlew --no-daemon :app:assembleDebug :app:testDebugUnitTest`, including `CloudflareRepositoryTest.kt`): Configured under JDK 21 + fail-closed `GOOGLE_SERVICES_JSON_BASE64` restoration in `.github/workflows/clinicqueue-ci.yml`; runs in GitHub Actions CI.
- **Firestore Security Rules Emulator Suite** (`npx firebase emulators:exec ... "node --test firestore.test.js licensing-poc/firestore-claims.test.js"`): Configured under JDK 21 + Node 22 in `.github/workflows/clinicqueue-ci.yml`; runs in GitHub Actions CI.
- **Live Cloudflare Workers / D1 / DO Deployment**: Intentionally not executed; D1/DO behavior is verified against local Node 22 `node:sqlite` harnesses.
