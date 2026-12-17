# ClinicQueue Consolidated Security, Integration & CI Correction Audit

## 1. Executive Summary
This pass audited and corrected all security, authentication, API contract, Web/PWA/Android client, documentation, and GitHub CI issues introduced in the Cloudflare migration prototype while preserving Firebase (`CLINIC_API_URL`, Firestore, Firebase Auth) as the active production backend.

---

## 2. Backend Security & Contract Fixes (`cloudflare-prototype/`)

1. **JWT Secret Fail-Closed Enforcement (`src/auth/token-manager.js`, `src/config-guard.js`, `src/index.js`, `wrangler.toml`)**:
   - Removed all hardcoded default JWT secrets (including `default_super_secure_prototype_jwt_secret_32_bytes_min`).
   - Added `assertSecureJwtSecret()` requiring explicit secret material (`>= 32` UTF-8 bytes, `>= 8` distinct characters) and rejecting placeholders/known defaults on all auth and edge verification paths.
2. **Production Google OIDC Isolation (`src/auth/idp-verifier.js`, `src/auth/auth-service.js`, `src/index.js`, `tests/helpers/test-oidc.js`)**:
   - Locked Google JWKS fetching to `https://www.googleapis.com/oauth2/v3/certs` with `verifyProductionGoogleOidcToken(idToken, expectedClientId)` and strict `email_verified === true` validation.
   - HTTP `POST /v1/auth/claim-account` rejects any request payload containing `testJwks`, `expectedGoogleClientId`, `jwksUrl`, or `issuer` (`403 FORBIDDEN_CALLER_IDP_OVERRIDE`).
   - Moved RS256 test key generation helpers out of `src/` into `tests/helpers/test-oidc.js`.
3. **Public Registration & Clinic-Scoped Staff Invitations (`migrations/0004_security_hardening.sql`, `src/auth/auth-service.js`, `src/index.js`)**:
   - Public `POST /v1/auth/register` strictly restricts self-registration to `PATIENT` (`403 FORBIDDEN_ROLE_ASSIGNMENT` otherwise).
   - Added `staff_invitations` schema and endpoints (`POST /v1/auth/invitations`, `POST /v1/auth/invitations/accept`) enforcing clinic owner/admin authorization for `clinicId`, identity binding, expiration, and atomic single-use consumption.
4. **Edge Rate Limiting, CORS, & Clinic Authorization (`src/index.js`)**:
   - Login throttling extracts client IPs exclusively from `CF-Connecting-IP` (ignoring `X-Forwarded-For` and caller body `clientIp`).
   - Strict CORS allowlist denies missing, wildcard (`*`), or unlisted `Origin` headers (`403 CORS_DENIED`), sets `Vary: Origin`, and removes `X-Role`.
   - Enforced `clinic_memberships` / `clinics.owner_uid` checks across appointments, walk-ins, reassignments, queue advancement, daily close, daily reports, and WebSocket upgrades.
5. **Master Licence Contract Alignment (`src/license-client.js`, `src/index.js`, `wrangler.toml`)**:
   - Replaced `CLINIC_LICENCE_KEY` / `/v1/license/validate` with `POST https://clinicqueue-license-api.billionscapital369.workers.dev` `{ projectId: env.CLINIC_PROJECT_ID }`, keyed 5-second cache (cleared on error), `WRONG_PROJECT` checks on both request and response payloads, `TRIAL` expiry check, and fail-closed `503`/`403` handling.
6. **Durable Object WebSocket Authentication (`src/clinic-queue-room.js`, `src/index.js`)**:
   - Browser upgrades authenticate via `Sec-WebSocket-Protocol: bearer.<jwt>` and native clients via `Authorization: Bearer <jwt>`.
   - Unauthenticated DO upgrades fail closed (`401`/`403`). Enforces `tokenExp` on `PING`, `SUBSCRIBE`, and `broadcastQueueUpdate` (`4001 TOKEN_EXPIRED`), supports `REAUTHENTICATE`, validates `SUBSCRIBE` schema and payload size (`4096` bytes), and restricts `callNextPatient` to authorized clinic staff.

---

## 3. Client Adapter & Idempotency Fixes (Default: Firebase)

1. **Web Portal (`src/services/backendConfig.ts`, `src/services/cloudflareClinicApi.ts`, `.env.example`)**:
   - Defaults to Firebase (`getWebBackendMode()`); requires both `VITE_BACKEND_MODE=cloudflare` and `https://` `VITE_CLOUDFLARE_API_URL`.
   - Added single-flight `refreshInFlight` deduplication, nested `user` contract + `expiresIn`, `PATIENT`-only `register`, invitation methods, and `Sec-WebSocket-Protocol: ['bearer.' + accessToken]` + `REAUTHENTICATE`.
2. **Patient PWA (`patient-pwa/src/services/backendConfig.ts`, `patient-pwa/src/services/cloudflareApi.ts`, `patient-pwa/src/App.tsx`)**:
   - Defaults to Firebase (`getPwaBackendMode()`), gates Firebase initialization cleanly, enforces 15s fetch timeouts (`AbortSignal.timeout`), stabilizes per-draft `requestId` across retries (`bookingRequestIdRef`), and adds Bearer auth + `Sec-WebSocket-Protocol` WS + polling fallback.
3. **Android App (`BackendModeConfig.kt`, `CloudflareRepository.kt`, `CloudflareRepositoryTest.kt`)**:
   - Defaults to `BackendMode.FIREBASE`.
   - Uses hardware-backed `AndroidKeyStore` AES-256-GCM encryption (`KeystoreEncryptedTokenStore`) with fail-closed `clear()` on keystore errors (zero plaintext fallback).
   - Serializes concurrent token refreshes via `kotlinx.coroutines.sync.Mutex` (`refreshMutex`), parses nested `user` auth contracts, enforces `PATIENT`-only registration, and requires `https://` / `wss://`.

---

## 4. CI & Firestore Rules Tests (`/.github/workflows/*`, `/firestore.test.js`, `/licensing-poc/firestore-claims.test.js`)

- Converted `firestore.test.js` and `licensing-poc/firestore-claims.test.js` to ESM `import` syntax matching root `"type": "module"`.
- Upgraded Android CI workflows (`clinicqueue-ci.yml`, `clinicqueue-debug-apk.yml`, `clinicqueue-licensed-release.yml`) to JDK 21 and fail-closed `GOOGLE_SERVICES_JSON_BASE64` restoration (preserving `MissingGoogleServicesStrategy.ERROR` in `app/build.gradle.kts`).
- Added JDK 21 to `firestore-rules` job and added `cloudflare-prototype-unit` and `web-portal-build` jobs to `clinicqueue-ci.yml`.
