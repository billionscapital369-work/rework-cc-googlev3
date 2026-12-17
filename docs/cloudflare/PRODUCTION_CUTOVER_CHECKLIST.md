# Production Cutover Operational Checklist

## Phase A: Pre-Cutover Verification Gates (T-48 Hours)

- [ ] **Automated Test Validation**: Run full test suite; confirm 27/27 tests pass:
  ```bash
  npm --prefix cloudflare-prototype test
  ```
- [ ] **Zero Paid Flag Verification**: Inspect `wrangler.toml` and Worker code to verify no paid Cloudflare or third-party services are enabled.
- [ ] **Config Guard Validation**: Run `config-guard.test.js` to ensure no placeholder secrets, wildcard origins, or demo fallback flags exist.
- [ ] **Master Licence API Connectivity**: Confirm Master Licence endpoint responds:
  ```bash
  curl -s https://clinicqueue-license-api.billionscapital369.workers.dev/health
  ```
- [ ] **D1 Database Provisioning**: Create remote D1 database and apply migrations:
  ```bash
  npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0001_initial_schema.sql
  npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0002_indexes_and_outbox.sql
  npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0003_auth_schema.sql
  ```
- [ ] **Worker Secrets Configuration**: Set production secrets in Cloudflare Workers (`CLINIC_LICENCE_KEY`, `SESSION_JWT_SECRET`, `TOKEN_PEPPER`, `GOOGLE_CLIENT_ID`).

---

## Phase B: Data Migration & Reconciliation (T-4 Hours)

- [ ] **Export Firestore Snapshot**: Export active clinic documents to `firestore-export.json`.
- [ ] **Execute Dry-Run**: Run `firestore-to-d1-migrator.js` in dry-run mode and inspect `report.errors`.
- [ ] **Execute Production Import**: Run `firestore-to-d1-migrator.js --execute`.
- [ ] **Checksum Reconciliation**: Confirm that SHA-256 hashes of clinics, doctors, and active appointments match exactly between Firestore and D1.

---

## Phase C: Cutover Window (T-0 to T+30m)

- [ ] **Deploy Cloudflare Worker**: Deploy edge API via `npx wrangler deploy`.
- [ ] **Deploy Patient PWA**: Deploy PWA build to Cloudflare Pages.
- [ ] **Deploy Web Portal**: Deploy clinic web portal build to Cloudflare Pages.
- [ ] **Install Native Android APK**: Distribute updated Android APK with `CloudflareRepository` enabled.
- [ ] **Go / No-Go Decision Gate**:
  - Worker health check returns HTTP 200.
  - Master Licence verification passes.
  - Test walk-in booking generates sequential ticket without error.
  - WebSocket connection delivers live queue position update.
  - If any gate fails, abort and execute `DISASTER_RECOVERY_AND_ROLLBACK.md`.

---

## Phase D: Post-Cutover Monitoring (T+24 Hours)

- [ ] Monitor Cloudflare Worker analytics: ensure request count is within Free tier (<100k/day).
- [ ] Monitor D1 read/write volume: ensure writes stay within 100k/day quota.
- [ ] Verify End-of-Day register closure executes cleanly via `/v1/daily-close`.
- [ ] Confirm clinic staff report smooth operations with zero queue desynchronization.
