# Deployment & Environment Setup Guide

> **Safety Notice**: Firebase (`CLINIC_API_URL` + Firestore + Firebase Auth) remains the active production backend. Do **not** run `wrangler deploy` or provision live Cloudflare resources until a separate production cutover is approved.

## 1. Prerequisites
- Node.js 22+ installed (required by `node:sqlite` tests and Vite 6 builds).
- Cloudflare Free account (zero paid upgrades required when cutover is approved).

---

## 2. Cloudflare D1 Migrations (Target Schema)

`cloudflare-prototype/wrangler.toml` defines the D1 binding (`DB`), Durable Object binding (`CLINIC_QUEUE_ROOM`), and `CLINIC_PROJECT_ID = "gen-lang-client-0473210133"`.

Apply all four SQL migrations in order during an approved setup:
```bash
cd cloudflare-prototype
npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0001_initial_schema.sql
npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0002_indexes_and_outbox.sql
npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0003_auth_schema.sql
npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0004_security_hardening.sql
```

---

## 3. Secrets & Runtime Environment Variables

Never commit secrets to git or place defaults in `wrangler.toml`. Provision cryptographic secrets with `wrangler secret put`:
```bash
# Generate a >= 32-byte cryptographically random secret locally:
#   openssl rand -base64 48
npx wrangler secret put SESSION_JWT_SECRET

# Server-configured Google OAuth Client ID for account claiming:
npx wrangler secret put GOOGLE_CLIENT_ID
```

Non-secret configuration variables in `wrangler.toml` (`[vars]`):
- `RUNTIME_MODE = "PRODUCTION"`
- `MASTER_LICENSE_API_URL = "https://clinicqueue-license-api.billionscapital369.workers.dev"`
- `CLINIC_PROJECT_ID = "gen-lang-client-0473210133"`
- `ALLOWED_ORIGINS = "https://<web-portal-origin>,https://<patient-pwa-origin>"` (HTTPS origins only; localhost is rejected unless `ALLOW_DEV_LOCALHOST_ORIGINS="true"` in dev).

---

## 4. Client Backend Opt-In Flags (Default: Firebase)

All three clients default to **Firebase**:
- **Web Portal (`src/services/backendConfig.ts`)**: Remains `'firebase'` unless BOTH `VITE_BACKEND_MODE=cloudflare` and `VITE_CLOUDFLARE_API_URL=https://...` are explicitly configured.
- **Patient PWA (`patient-pwa/src/services/backendConfig.ts`)**: Same explicit opt-in via `VITE_BACKEND_MODE=cloudflare` + HTTPS `VITE_CLOUDFLARE_API_URL`.
- **Android (`app/src/main/java/com/example/data/BackendModeConfig.kt`)**: Defaults to `BackendMode.FIREBASE` (`CLOUDFLARE_ENABLED_DEFAULT = false`).
