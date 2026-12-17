# Cloudflare Free Plan Capacity, Limits & Architectural Boundaries

## 1. Cloudflare Free Tier Quota Envelope

All Cloudflare Worker and D1 designs fit within the standard Cloudflare Free Plan without requiring billing upgrades:

| Cloudflare Free Service | Free Allowance | Expected ClinicQueue Usage (Per Clinic / Day) | Notes |
| :--- | :--- | :--- | :--- |
| **Workers Requests** | 100,000 / day | 1,200 – 2,500 | Includes REST + WS upgrades |
| **Workers CPU Time** | 10 ms CPU / invocation | ~1 – 4 ms | Outbox & caching minimize D1 queries |
| **D1 Row Reads** | 5,000,000 / day | 15,000 – 35,000 | Edge TTL cache reduces repeat directory reads |
| **D1 Row Writes** | 100,000 / day | 600 – 1,200 | Batched outbox writes keep overhead low |
| **D1 Storage** | 5 GB total | ~12 MB / year | Compact relational schema |
| **Pages Hosting** | Unlimited requests/bandwidth | Static PWA & Web Portal | Zero per-request hosting fees |
| **Durable Objects (Free Plan SQLite)** | Free SQLite storage tier | 1 DO instance per active clinic/doctor/date room | Requires `new_sqlite_classes` migration |

---

## 2. Key Optimization & Safety Mechanics

1. **Keyed 5s Master Licence Cache**: `src/index.js` caches verified `{ projectId }` Master Licence approvals for **5 seconds** in global Worker memory (keyed by endpoint + `projectId`, cleared on error), balancing subrequest efficiency with fast suspension/expiry propagation.
2. **WebSocket Hibernation + `tokenExp` Enforcement**: `ClinicQueueRoom` uses Durable Object WebSocket hibernation (`serializeAttachment` / `deserializeAttachment`) and enforces `tokenExp` checks before returning `PONG`/`SUBSCRIBED` or broadcasting deltas.
3. **Environment & Verification Limits**:
   - All automated prototype backend tests currently validate D1 SQL and Durable Object SQLite logic against Node.js 22 `node:sqlite` harnesses, not live deployed Cloudflare Workers/D1/DO infrastructure.
   - Live Cloudflare deployment remains deferred until explicit cutover approval.
