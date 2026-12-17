# Cloudflare Backend API Reference

Base URL: `https://<your-worker-subdomain>.workers.dev`  
WebSocket URL: `wss://<your-worker-subdomain>.workers.dev`

All JSON endpoints use `application/json; charset=utf-8` and enforce strict allowlisted `Origin` CORS validation (`403 CORS_DENIED` on missing/unlisted/`*` origins). Authenticated routes require `Authorization: Bearer <accessToken>`.

---

## 1. System & Health

### `GET /health`
Returns service readiness and active security posture metadata.
- **Auth**: None
- **Response `200`**:
  ```json
  {
    "service": "clinicqueue-cloudflare-backend",
    "status": "healthy",
    "freePlanReady": true,
    "timestamp": "2026-12-17T08:00:00.000Z"
  }
  ```

---

## 2. Authentication & Staff Invitations (`/v1/auth/*`)

### `POST /v1/auth/register`
Creates a public `PATIENT` account. Privileged roles (`DOCTOR`, `RECEPTIONIST`, `ADMIN`) are strictly rejected with HTTP `403` (`FORBIDDEN_ROLE_ASSIGNMENT`).
- **Auth**: None
- **Body**:
  ```json
  {
    "email": "patient@example.com",
    "password": "StrongPassword123!",
    "role": "PATIENT"
  }
  ```
- **Response `201`**:
  ```json
  {
    "uid": "u_a8b9c0d1e2f3",
    "email": "patient@example.com",
    "role": "PATIENT",
    "user": {
      "uid": "u_a8b9c0d1e2f3",
      "email": "patient@example.com",
      "role": "PATIENT"
    }
  }
  ```

### `POST /v1/auth/invitations`
Creates a single-use, expiring, clinic-scoped invitation for a `DOCTOR` or `RECEPTIONIST`. Only the authenticated clinic owner or a clinic `ADMIN` of the target `clinicId` may create an invitation.
- **Auth**: Bearer token (Clinic owner or `ADMIN` of `:clinicId`)
- **Body**:
  ```json
  {
    "clinicId": "clinic-01",
    "targetEmail": "dr.asha@clinic.com",
    "role": "DOCTOR",
    "doctorId": "dr-asha",
    "targetUid": "optional_expected_uid",
    "ttlMs": 604800000
  }
  ```
- **Response `201`**: `{ "invitationId": "...", "clinicId": "clinic-01", "role": "DOCTOR", "targetEmail": "dr.asha@clinic.com", "expiresAt": "...", "invitationToken": "..." }`

### `POST /v1/auth/invitations/accept`
Verifies and atomically consumes a single-use staff invitation, enforcing email/UID identity binding and expiration.
- **Auth**: Bearer token (for signed-in user claiming invitation)
- **Body**: `{ "invitationToken": "..." }`
- **Response `200`**: `{ "accepted": true, "clinicId": "clinic-01", "role": "DOCTOR", "user": { "uid": "...", "email": "...", "role": "DOCTOR", "clinicId": "clinic-01" } }`

### `POST /v1/auth/login`
Authenticates email/password with `CF-Connecting-IP` + email brute-force throttling (ignores caller headers like `X-Forwarded-For` or body `clientIp`).
- **Auth**: None
- **Body**: `{ "email": "doctor@clinic.com", "password": "StrongPassword123!" }`
- **Response `200`**:
  ```json
  {
    "accessToken": "eyJhbGciOiJIUzI1NiIs...",
    "refreshToken": "64_char_crypto_hex...",
    "expiresIn": 900,
    "user": {
      "uid": "u_a8b9c0d1e2f3",
      "email": "doctor@clinic.com",
      "role": "DOCTOR",
      "clinicId": "clinic-01"
    }
  }
  ```

### `POST /v1/auth/refresh`
Rotates refresh token family (`REFRESH_TOKEN_REUSE_DETECTED` revokes the family on replay).
- **Body**: `{ "refreshToken": "..." }`
- **Response `200`**: `{ "accessToken": "...", "refreshToken": "...", "expiresIn": 900, "user": { "uid": "...", "email": "...", "role": "...", "clinicId": "..." } }`

### `POST /v1/auth/logout`
Revokes refresh token family.
- **Body**: `{ "refreshToken": "..." }`
- **Response `200`**: `{ "loggedOut": true }`

### `POST /v1/auth/request-password-reset`
Creates a single-use hashed password reset token (15-minute TTL) without disclosing account existence.
- **Body**: `{ "email": "doctor@clinic.com" }`
- **Response `200`**: `{ "message": "If an account exists for that email, reset instructions have been issued." }`

### `POST /v1/auth/reset-password`
Validates single-use reset token (`resetToken`) and rotates password hash.
- **Body**: `{ "resetToken": "...", "newPassword": "NewStrongPassword456!" }`
- **Response `200`**: `{ "reset": true }`

### `POST /v1/auth/claim-account`
Migrates an eligible imported user to first-party credentials after verifying an RS256 Google OIDC `idToken` against official Google JWKS and server `GOOGLE_CLIENT_ID`. Any HTTP body containing `testJwks`, `expectedGoogleClientId`, `jwksUrl`, or `issuer` is rejected (`403 FORBIDDEN_CALLER_IDP_OVERRIDE`).
- **Body**: `{ "claimToken": "...", "idToken": "google_oidc_id_token", "newPassword": "InitialPassword123!" }`
- **Response `200`**: `{ "claimed": true, "uid": "..." }`

### `GET /v1/auth/me`
- **Auth**: Bearer token
- **Response `200`**:
  ```json
  {
    "user": {
      "uid": "u_123456",
      "email": "doctor@clinic.com",
      "role": "DOCTOR",
      "clinicId": "clinic-01",
      "status": "ACTIVE"
    }
  }
  ```

---

## 3. Clinics & Directory (`/v1/clinics/*`)

- `GET /v1/clinics`: Lists active public clinics.
- `GET /v1/clinics/:clinicId`: Retrieves public clinic profile.
- `GET /v1/clinics/:clinicId/doctors`: Lists active doctors in `:clinicId`.
- `GET /v1/clinics/:clinicId/doctors/:doctorId/availability/:dateKey`: Returns resolved doctor availability.
- `GET /v1/clinics/:clinicId/appointments/:appointmentId`: **Auth required**. Enforces D1 clinic membership (for clinic staff) or `booked_by_uid === claims.uid` (for patients).

---

## 4. Live Queue & Booking (Durable Object)

All mutating and queue-management routes verify Master Licence (`POST { projectId }`) and enforce clinic-scoped role checks against D1 `clinic_memberships` / `clinics.owner_uid`:

- `POST /v1/bookings/online`: **Auth required**. Allocates sequential doctor queue ticket idempotently by `requestId`.
- `POST /v1/bookings/walk-in`: **Auth required (`RECEPTIONIST`, clinic `OWNER`, or clinic `ADMIN`)**.
- `POST /v1/appointments/reassign`: **Auth required (Clinic staff/owner)**.
- `POST /v1/queue/call-next`: **Auth required (`DOCTOR`, `RECEPTIONIST`, clinic `OWNER`, or clinic `ADMIN`)**.
- `GET /v1/queue/live?clinicId=...&doctorId=...&operatingDate=...`: Returns PII-free queue snapshot.
- `GET /v1/queue/ws?clinicId=...&doctorId=...&operatingDate=...`:
  - **Auth Required**: Signed HS256 access token via `Authorization: Bearer <token>` OR WebSocket subprotocol `Sec-WebSocket-Protocol: bearer.<jwt>`. Unauthenticated upgrades fail closed (`401`/`403`).
  - **Server Role Derivation**: Role is derived strictly from verified JWT claims + D1 clinic membership (never from `X-Role` headers).
  - **Token Expiry & Rotation**: Enforces `tokenExp` inside the Durable Object (`4001 TOKEN_EXPIRED` close) and supports in-band `{ "type": "REAUTHENTICATE", "accessToken": "..." }`.

---

## 5. Daily Close & Reports

- `POST /v1/daily-close`: **Auth required (Clinic owner or `ADMIN` or `RECEPTIONIST`)**. Verifies outbox is drained before locking daily totals.
- `GET /v1/reports/daily?clinicId=...&operatingDate=...`: **Auth required (Clinic staff/owner)**.
