# ClinicQueue — Final System Architecture

## 1. Executive Summary
ClinicQueue is transitioned from a Google Cloud/Firebase architecture to a sovereign, zero-cost Cloudflare Free Tier architecture while maintaining 100% functional parity, zero disruption to existing clinic workflows, and zero dependency on paid cloud services.

```
                      +---------------------------------------+
                      |       Master Licence Control          |
                      |  (clinicqueue-license-api Worker)     |
                      +-------------------+-------------------+
                                          ^
                     HTTPS Auth Check     |
                                          v
+-----------------------+     HTTPS / WSS     +----------------------------------+
| Android Native App    | <=================> |  Cloudflare Worker API           |
| (CloudflareRepository)|                     |  (clinicqueue-backend)           |
+-----------------------+                     +-----------------+----------------+
                                                                |
+-----------------------+     HTTPS / WSS                       |
| Patient PWA           | <=================>                   |
| (Cloudflare Pages)    |                                       |
+-----------------------+                                       v
                                              +-----------------+----------------+
                                              | Durable Object: ClinicQueueRoom  |
                                              | (Authoritative Queue Engine)     |
                                              +--------+----------------+--------+
                                                       |                |
                                            Outbox Sync|                |WebSocket
                                                       v                v
                                              +--------+------+   +-----+--------+
                                              | Cloudflare D1 |   | Live Clients |
                                              | (SQLite)      |   | (Hibernated) |
                                              +---------------+   +--------------+
```

## 2. Core Architectural Pillars

### 2.1 Edge API Worker (`cloudflare-prototype/src/index.js`)
- Runs globally on Cloudflare edge runtime (0ms cold-start).
- Serves HTTP REST endpoints and handles WebSocket upgrades.
- Enforces Master Licence validity by querying the external Master Licence API before processing operational requests.
- Validates first-party HS256 JWT access tokens.

### 2.2 Durable Objects (`ClinicQueueRoom`)
- Single authoritative actor per `clinicId`.
- Completely serialized transactional processing in DO SQLite storage:
  - Per-doctor atomic sequential numbering (`D-<doctorId>-<000>`).
  - Clinic daily capacity tracking.
  - Idempotent deduplication for online and walk-in requests.
  - Reassignment tracking with preserved historical lineage.
  - Real-time queue state transitions (`IN_CONSULTATION`, `WAITING`, `COMPLETED`, `ABSENT`, `CANCELLED`).
- Transactional Outbox pattern: records mutations into `do_outbox` and asynchronously flushes to D1 with idempotent deduplication via `delivered_outbox_events`.
- WebSocket Hibernation: maintains thousands of idle patient connections at zero compute cost, broadcasting PII-scrubbed queue position updates.

### 2.3 Cloudflare D1 Database (SQLite)
- 25 relational tables with strict Foreign Keys and CHECK constraints.
- Serves read-heavy queries (clinic public profiles, historical reports, doctor directories).
- Stores user credentials in `auth_users` (PBKDF2-SHA256 with 100,000 rounds) and refresh tokens in `refresh_tokens`.

### 2.4 Master Licence Enforcement
- External authoritative licence control via `https://clinicqueue-license-api.billionscapital369.workers.dev`.
- Edge API Worker caches verified licence status for 15 seconds to minimize latency while enforcing real-time revocation.

### 2.5 Client Adapters
- **Web Portal**: `src/services/cloudflareClinicApi.ts` provides complete REST and WebSocket communication.
- **Patient PWA**: Hosted on Cloudflare Pages; communicates via `patient-pwa/src/services/cloudflareApi.ts`.
- **Android App**: `com.example.data.CloudflareRepository.kt` handles local token storage, background WebSocket connections, and coroutines.
