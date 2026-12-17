# Cloudflare Backend API Reference

Base URL: `https://<your-worker-subdomain>.workers.dev`  
WebSocket URL: `wss://<your-worker-subdomain>.workers.dev`

All requests and responses use `application/json; charset=utf-8`. Authenticated endpoints require a Bearer token in the `Authorization` header (`Bearer <accessToken>`).

---

## 1. System & Health

### `GET /health`
Returns system status and readiness.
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

## 2. Authentication (`/v1/auth/*`)

### `POST /v1/auth/register`
Creates a new first-party user account.
- **Auth**: None
- **Body**:
  ```json
  {
    "email": "doctor@clinic.com",
    "password": "StrongPassword123!",
    "role": "DOCTOR",
    "clinicId": "clinic-01"
  }
  ```
- **Response `201`**:
  ```json
  {
    "uid": "u_a8b9c0d1e2f3",
    "email": "doctor@clinic.com",
    "role": "DOCTOR"
  }
  ```

### `POST /v1/auth/login`
Authenticates with email and password, issuing access and refresh tokens.
- **Auth**: None (Protected by IP and email rate throttling)
- **Body**:
  ```json
  {
    "email": "doctor@clinic.com",
    "password": "StrongPassword123!"
  }
  ```
- **Response `200`**:
  ```json
  {
    "accessToken": "eyJhbGciOiJIUzI1NiIs...",
    "refreshToken": "64_char_crypto_hex...",
    "uid": "u_a8b9c0d1e2f3",
    "email": "doctor@clinic.com",
    "role": "DOCTOR"
  }
  ```

### `POST /v1/auth/refresh`
Rotates refresh token and issues new access token with reuse detection.
- **Body**: `{ "refreshToken": "..." }`
- **Response `200`**: `{ "accessToken": "...", "refreshToken": "..." }`

### `POST /v1/auth/logout`
Revokes the refresh token and active session family.
- **Body**: `{ "refreshToken": "..." }`
- **Response `200`**: `{ "loggedOut": true }`

### `POST /v1/auth/request-password-reset`
Generates a cryptographically random, single-use password reset token with 15-minute TTL.
- **Body**: `{ "email": "doctor@clinic.com" }`
- **Response `200`**: `{ "message": "If the account exists, a reset instruction has been dispatched." }`

### `POST /v1/auth/reset-password`
Validates reset token and updates password hash.
- **Body**: `{ "token": "...", "newPassword": "NewStrongPassword456!" }`
- **Response `200`**: `{ "reset": true }`

### `POST /v1/auth/claim-account`
Secure administrative account claiming requiring RS256 Google OIDC verification.
- **Body**:
  ```json
  {
    "token": "claim_token_hex",
    "idToken": "google_oidc_id_token",
    "newPassword": "InitialPassword123!"
  }
  ```
- **Response `200`**: `{ "claimed": true, "uid": "..." }`

### `GET /v1/auth/me`
Retrieves authenticated user details.
- **Auth**: Bearer token
- **Response `200`**:
  ```json
  {
    "user": {
      "uid": "u_123456",
      "email": "doctor@clinic.com",
      "role": "DOCTOR",
      "status": "ACTIVE",
      "created_at": "2026-12-17T00:00:00Z"
    }
  }
  ```

---

## 3. Clinics & Public Directory (`/v1/clinics/*`)

### `GET /v1/clinics`
Lists active clinics.
- **Auth**: None

### `GET /v1/clinics/:clinicId`
Retrieves public clinic details.
- **Auth**: None

### `GET /v1/clinics/:clinicId/doctors`
Lists active doctors in the clinic.
- **Auth**: None

### `GET /v1/clinics/:clinicId/doctors/:doctorId/availability/:dateKey`
Returns resolved doctor date availability.
- **Auth**: None

### `GET /v1/clinics/:clinicId/appointments/:appointmentId`
Returns appointment details (authorized for staff or the patient owner).
- **Auth**: Bearer token

---

## 4. Live Queue & Booking (Durable Object)

### `POST /v1/bookings/online`
Atomically allocates sequential queue ticket for an online patient.
- **Auth**: Bearer token
- **Body**:
  ```json
  {
    "clinicId": "clinic-01",
    "doctorId": "dr-sharma",
    "operatingDate": "2026-12-17",
    "patientName": "Asha Patil",
    "mobileNumber": "9876543210",
    "villageOrTown": "Dharwad",
    "mobileOwnership": "PATIENT_OWN"
  }
  ```

### `POST /v1/bookings/walk-in`
Walk-in queue booking by receptionist with optional overrides.
- **Auth**: Bearer token (RECEPTIONIST or OWNER role)

### `POST /v1/appointments/reassign`
Reassigns an appointment to another doctor/date with audit log and history preservation.
- **Auth**: Bearer token (Staff role)

### `POST /v1/queue/call-next`
Advances doctor consultation to the next patient in line.
- **Auth**: Bearer token (Doctor or Receptionist)

### `GET /v1/queue/live?clinicId=...&doctorId=...&operatingDate=...`
Returns current consultation status, active queue number, and waiting count.

### `GET /v1/queue/ws?clinicId=...&doctorId=...&operatingDate=...`
WebSocket upgrade for real-time live queue notifications.
- **Auth**: Optional Bearer token or `X-Role` header.
- **Broadcast Events**: `PATIENT_CALLED`, `BOOKING_CREATED`, `APPOINTMENT_REASSIGNED`.
- **Public/Patient Payload**: PII-scrubbed (`currentQueueNumber`, `currentQueueLabel`, `waitingCount`).
- **Staff Payload**: Full operational delta.

---

## 5. Daily Close & Reports

### `POST /v1/daily-close`
Verifies outbox is drained and locks daily register totals.
- **Auth**: Bearer token (Staff role)
- **Body**: `{ "clinicId": "clinic-01", "operatingDate": "2026-12-17" }`

### `GET /v1/reports/daily?clinicId=...&operatingDate=...`
Returns aggregated patient counts and verified financial totals.
- **Auth**: Bearer token (Staff role)
