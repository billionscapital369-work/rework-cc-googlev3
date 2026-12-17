# Patient PWA Integration & Opt-In Adapter

## 1. Overview & Default Backend Mode
The ClinicQueue Patient PWA (`patient-pwa/`) runs on **Firebase** (`CLINIC_API_URL` + Firebase Auth) by default (`getPwaBackendMode()` in `patient-pwa/src/services/backendConfig.ts`).  
Cloudflare adapter mode in `patient-pwa/src/services/cloudflareApi.ts` activates only when BOTH `VITE_BACKEND_MODE=cloudflare` and `https://` `VITE_CLOUDFLARE_API_URL` are explicitly configured.

---

## 2. Authentication, Idempotency & Resilience

1. **Nested Auth Contract**: Uses `/v1/auth/register` (`PATIENT`-only), `/v1/auth/login`, `/v1/auth/logout`, and single-flight `/v1/auth/refresh` deduplication (`refreshInFlight`).
2. **Bearer Booking Requests**: Online bookings attach `Authorization: Bearer <accessToken>`, 15-second fetch timeouts (`AbortSignal.timeout`), and reuse a persistent per-draft `requestId` (`bookingRequestIdRef` in `patient-pwa/src/App.tsx`) across retries so network retries remain strictly idempotent without allocating duplicate queue numbers.
3. **Authenticated Live Queue Updates**:
   - Browser WebSockets connect to `/v1/queue/ws` passing `Sec-WebSocket-Protocol: bearer.<accessToken>`.
   - Supports live `REAUTHENTICATE` token rotation frames and closes cleanly on `4001 TOKEN_EXPIRED` while falling back to `/v1/queue/live` polling if sockets disconnect.
   - Public/patient frames contain only PII-free counters (`currentQueueNumber`, `currentQueueLabel`, `waitingCount`).
