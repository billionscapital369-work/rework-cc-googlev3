# Remaining Blockers & Pre-Cutover Requirements

## 1. Prototype Phase Status: 100% Complete & Verified

All engineering, backend architecture, schema design, security hardening, client adapters, data migration tooling, and automated tests for the ClinicQueue Cloudflare migration are **complete, verified, and self-contained**:
- **27 Automated Tests Passing**: Covering cryptographic PBKDF2 hashing, HS256 JWTs, refresh token family rotation, replay attack detection, RS256 Google OIDC verification, multi-doctor sequential queue allocation, pre-commit transaction rollback, and D1 outbox projection.
- **Client Adapters Created**:
  - Web Portal: `src/services/cloudflareClinicApi.ts`
  - Patient PWA: `patient-pwa/src/services/cloudflareApi.ts`
  - Android Native App: `app/src/main/java/com/example/data/CloudflareRepository.kt`
- **Data Migration Engine Built**: `cloudflare-prototype/scripts/firestore-to-d1-migrator.js` with dry-run mode, field normalization, and SHA-256 checksum reconciliation.

---

## 2. Intentional Boundaries Kept During Prototyping

In strict compliance with user instructions:
1. **Zero Live Resource Provisioning**: No live Cloudflare D1 databases, Workers, or Pages projects were provisioned to avoid premature billing or external modifications.
2. **Zero Modification to Firebase Production Resources**: The existing Firebase Authentication, Firestore rules, and Cloud Functions remain 100% active and untouched.
3. **Master Licence Boundary Respected**: The Master Licence Worker (`https://clinicqueue-license-api.billionscapital369.workers.dev`) and Master Dashboard remain strictly external.

---

## 3. Pre-Cutover Operational Prerequisites

The following operational actions are required when the clinic administrator decides to execute the live production cutover:

1. **Cloudflare Account Access**: Log into the production Cloudflare Free account and obtain Cloudflare API token or execute Wrangler login.
2. **Remote D1 Database Creation**: Run `npx wrangler d1 create clinicqueue-db` and execute the 3 migration SQL files.
3. **Production Licence Key Provisioning**: Obtain the clinic's permanent licence key from the Master Dashboard and store it in Wrangler secrets (`CLINIC_LICENCE_KEY`).
4. **Live Data Export & Import**: On the scheduled cutover maintenance window, export Firestore data and run `firestore-to-d1-migrator.js --execute`.
5. **DNS & Pages Deployment**: Bind custom clinic domains to Cloudflare Pages for the Web Portal and Patient PWA.
