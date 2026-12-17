# Deployment & Environment Setup Guide

## 1. Prerequisites
- Node.js 20+ installed.
- Free Cloudflare account (zero credit card or billing setup required).
- Wrangler CLI (`npm install -g wrangler` or `npx wrangler`).

---

## 2. Cloudflare D1 Database Provisioning

### Step 1: Create the D1 Database
```bash
cd cloudflare-prototype
npx wrangler d1 create clinicqueue-db
```
Wrangler will output the `database_id` and database binding snippet.

### Step 2: Configure `wrangler.toml`
Add the database binding to `wrangler.toml`:
```toml
[[d1_databases]]
binding = "DB"
database_name = "clinicqueue-db"
database_id = "<your-d1-database-id>"
migrations_dir = "migrations"

[[durable_objects.bindings]]
name = "CLINIC_QUEUE_ROOM"
class_name = "ClinicQueueRoom"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["ClinicQueueRoom"]
```

### Step 3: Apply Relational Schema Migrations
```bash
npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0001_initial_schema.sql
npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0002_indexes_and_outbox.sql
npx wrangler d1 execute clinicqueue-db --remote --file=migrations/0003_auth_schema.sql
```

---

## 3. Environment Variables & Secrets

Configure required secrets via Wrangler (never commit secrets to git):
```bash
# 1. Master Licence Key (provided from Master Dashboard)
npx wrangler secret put CLINIC_LICENCE_KEY

# 2. JWT Secret (min 32 bytes)
npx wrangler secret put SESSION_JWT_SECRET

# 3. Token Pepper (min 16 bytes)
npx wrangler secret put TOKEN_PEPPER

# 4. Google Client ID (for RS256 account claiming)
npx wrangler secret put GOOGLE_CLIENT_ID
```

Set runtime environment variables in `wrangler.toml`:
```toml
[vars]
RUNTIME_MODE = "PRODUCTION"
MASTER_LICENSE_API_URL = "https://clinicqueue-license-api.billionscapital369.workers.dev"
ALLOWED_ORIGINS = "https://clinicqueue.pages.dev,https://patient.clinicqueue.pages.dev"
```

---

## 4. Deploying the Cloudflare Worker API
```bash
npx wrangler deploy
```
The Worker will deploy to your free `*.workers.dev` subdomain and start serving requests immediately.

---

## 5. Deploying the Patient PWA to Cloudflare Pages
```bash
cd ../patient-pwa
npm install
npm run build
npx wrangler pages deploy dist --project-name clinicqueue-patient-pwa
```
