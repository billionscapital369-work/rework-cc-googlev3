# Feature Parity Matrix: Firebase vs Cloudflare

| Functional Area | Firebase / Google Architecture | Cloudflare Free Architecture | Parity Status | Implementation Details |
| :--- | :--- | :--- | :--- | :--- |
| **Authentication** | Google Sign-In & Firebase Auth (Google OAuth, Credential Manager) | First-party Auth with PBKDF2-SHA256, HS256 JWT, Refresh Token Rotation | **100% (Upgraded)** | Eliminates external Google dependency; sovereign first-party credential storage. |
| **Account Claiming** | Automatic Google email binding | Server-verified RS256 Google OIDC verification | **100% (Hardened)** | Cryptographically verified against Google JWKS; client booleans rejected. |
| **Multi-Tenant Clinics** | Firestore `/clinics/{clinicId}` documents | Cloudflare D1 `clinics` table | **100%** | Full support for themes, clinic settings, UPI IDs, capacities. |
| **Media Assets** | Inline base64 in Firestore documents | Dedicated `clinic_media` table in D1 | **100% (Optimized)** | Normalized storage prevents row bloat and maintains high query throughput. |
| **Doctor Directory** | Firestore `/clinics/{id}/doctors/{docId}` | Cloudflare D1 `doctors` table | **100%** | Supports working days, consultation status, location status. |
| **Availability Planning** | Firestore `/availability` & `/doctorAvailability` | Cloudflare D1 `clinic_availability` & `doctor_availability` | **100%** | Daily overrides, hospital closures, and holiday rules preserved. |
| **Online Booking** | Firestore Transaction (`createOnlineBooking`) | Durable Object `bookOnline()` + SQLite SAVEPOINT | **100%** | Fully serialized, zero race conditions on sequential queue numbers. |
| **Walk-in Booking** | Firestore Transaction (`createWalkInBooking`) | Durable Object `bookWalkIn()` + Receptionist Overrides | **100%** | Strict policy checks on weekday capacity, Sunday closures, and out-of-town exceptions. |
| **Sequential Numbering** | `queueCounters` subcollection | Durable Object atomic counter generation (`D-<doc>-<000>`) | **100%** | Guaranteed monotonic sequence numbers with zero collision risk. |
| **Appointment Reassignment** | Firestore transaction with audit log write | Durable Object `reassignAppointment()` with lineage log | **100%** | Moves doctor/date, issues destination queue number, records history. |
| **Live Queue Updates** | Firestore `onSnapshot` client listeners | Hibernated WebSockets via Durable Object broadcasts | **100% (Superior)** | PII-scrubbed public stream for patients; full operational delta for staff. Zero idle cost. |
| **End of Day Close** | Manual review or batch Firestore update | Atomic `closeDailyRegister()` with outbox health verification | **100% (Hardened)** | Blocks close if pending outbox events exist; writes immutable closure record. |
| **Master Licence Control** | External Worker API check | External Worker API check (same authoritative API) | **100% (Unchanged)** | Queries `clinicqueue-license-api`; short memory cache; fail-closed enforcement. |
| **Mobile App (Android)** | Android Kotlin with Firebase SDK | Android Kotlin with `CloudflareRepository` (HTTP + WS) | **100%** | Native Android experience without Google Play Services or Firebase SDKs. |
| **Patient PWA** | Hosted on Firebase Hosting | Hosted on Cloudflare Pages | **100% (Zero-Cost)** | Ultra-fast global edge delivery, instant service worker caching. |
