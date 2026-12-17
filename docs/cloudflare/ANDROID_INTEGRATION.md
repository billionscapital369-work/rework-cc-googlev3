# Android Native Application Integration Guide

## 1. Overview & Default Backend Mode
The ClinicQueue Android app (`app/`) continues using Firebase (`ClinicRepository.kt`, Firestore, Firebase Auth, FCM) by default.  
`app/src/main/java/com/example/data/BackendModeConfig.kt` enforces `BackendMode.FIREBASE` unless Cloudflare mode is explicitly enabled with valid HTTPS `https://` API and `wss://` WebSocket endpoints.

---

## 2. Security & Token Storage (`CloudflareRepository.kt`)

### 2.1 Hardware-Backed Encrypted Storage
- `KeystoreEncryptedTokenStore` generates and stores a non-exportable 256-bit AES-GCM key in `AndroidKeyStore` (`clinicqueue_cf_auth_aes256_v1`).
- Access and refresh tokens are encrypted with random 12-byte IVs and persisted as Base64 `iv:ciphertext` strings in private `SharedPreferences`.
- Plaintext fallback is prohibited: decryption or keystore initialization failures clear stored tokens fail-closed so the user cleanly re-authenticates.

### 2.2 Single-Flight Refresh & Contract Alignment
- All auth responses parse nested `{ accessToken, refreshToken, expiresIn, user: { uid, email, role, clinicId } }` envelopes.
- `registerPatient()` strictly sets `role = "PATIENT"` (privileged staff accounts are provisioned via `acceptStaffInvitation()`).
- Concurrent 401 responses serialize through a `kotlinx.coroutines.sync.Mutex` (`refreshMutex`) so rotated refresh tokens are never doubly consumed or trigger reuse-detection lockouts.

---

## 3. Live WebSocket Notifications
- Connects to authenticated `/v1/queue/ws` over `wss://` passing `Authorization: Bearer <accessToken>` on upgrade and supporting `REAUTHENTICATE` frames when tokens rotate.
- Never falls back to mock data or plain HTTP in production (`require(isHttpsUrl)` enforced).
