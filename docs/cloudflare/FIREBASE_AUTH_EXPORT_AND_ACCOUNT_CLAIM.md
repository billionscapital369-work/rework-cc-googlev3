# Firebase Authentication export and first-party account-claim audit

## Source authentication and target contract

Android signs in with a Google ID token through Firebase Authentication. Firebase Auth identity records are separate from Firestore clinic/profile documents. The migrator requires UID, email, application role, auth status, createdAt, and updatedAt. Auth alone cannot establish role, clinic memberships, account status, or application update timestamps. Never derive role from provider type, status from disabled alone, or updatedAt from sign-in metadata. Resolve these values from verified Firestore records; report gaps and conflicts without defaults.

## Read-only Auth inventory exporter

`clinic-api/scripts/firebase-auth-source-export.mjs` uses the documented Identity Toolkit Admin endpoint:
- `GET https://identitytoolkit.googleapis.com/v1/projects/{projectId}/accounts:batchGet`
- Requires IAM permission `firebaseauth.users.get` and an OAuth token with an accepted scope such as `cloud-platform`.
- Paginates with `nextPageToken`, requesting at most 1,000 records per page.
- GET only; it does not create, update, delete, sign in, or revoke tokens.

The separate `clinicqueue.firebase-auth-inventory` output is explicitly marked `migratorInput: false`. It preserves UID, email, email verification, display name, disabled flag, source creation/last-sign-in metadata, and provider ID/provider UID pairs. Missing values remain null; source timestamp strings are unmodified.

Password hashes/salts, custom claims, MFA data, tokens, refresh/session data, phone numbers, and provider secrets are not serialized. Duplicate normalized emails are reported without merging identities; duplicate UIDs stop the export. Output is created outside the repository with restrictive permissions and is never overwritten.

### Manual Windows PowerShell invocation

Only after the project owner confirms the exact Firebase project and grants the narrow user-list permission. GitHub Actions never queries production Auth.

```powershell
npm ci --prefix clinic-api
gcloud auth application-default login
$env:CLINIC_PROJECT_ID = "YOUR_CONFIRMED_FIREBASE_PROJECT_ID"
$env:FIREBASE_AUTH_ACCESS_TOKEN = (gcloud auth application-default print-access-token)

New-Item -ItemType Directory -Force "C:\ClinicQueue-Backups" | Out-Null
npm run export:firebase-auth:read-only --prefix clinic-api -- --output "C:\ClinicQueue-Backups\firebase-auth-inventory.json"

Remove-Item Env:FIREBASE_AUTH_ACCESS_TOKEN
Remove-Item Env:CLINIC_PROJECT_ID
```

Keep the output encrypted and access-restricted. Never commit it, upload it as a GitHub artifact, or paste it into chat. Do not grant password-hash access; this exporter does not need it.

## Identity and credential rules

- Preserve Firebase UIDs because clinic ownership, doctor records, and memberships reference UIDs.
- Never export ID tokens, refresh tokens, OAuth access tokens, provider secrets, MFA secrets, or session credentials.
- Do not transfer Firebase refresh sessions.
- Do not copy Google credentials into PBKDF2 password fields. Use verified Google OIDC/account claim.
- Do not migrate Firebase password hashes/salts as if compatible with the new PBKDF2 verifier.
- Never invent password credentials, role, status, or timestamps.
- Email alone is insufficient proof to merge UIDs; require verified identity and conflict handling.

## Safe sequence

1. Confirm project and least-privilege Auth user-list permission.
2. Run the read-only Auth inventory manually only after confirmation.
3. Join identities to Firestore profiles by exact UID; report missing profiles, duplicate emails, conflicting roles, disabled users, and missing timestamps.
4. Define/test mapping to both D1 user tables. Keep raw Auth inventory separate from migrator input until every required field has a verified source.
5. Use synthetic fixtures in CI only. Never put production exports or credentials in CI artifacts/logs.
6. Keep migration dry-run until separately authorized.


## Firestore profile-source schema audit

The repository audit does **not** establish a single authoritative global Firestore user-profile collection with all fields required by the D1 auth contract.

Verified source structures from `firestore.rules`:

- `admins/{userId}` is a separate admin document path. Its rule permits an individual document read by that UID (or an admin), disables list access, and permits writes only through the bootstrap-admin condition. It is not evidence of a complete all-user profile directory.
- `clinics/{clinicId}` stores clinic-level authorization UID lists: `ownerUid`, `staffUids`, `doctorUids`, and `receptionistUids`. These are membership/authorization fields on a clinic document, not standalone per-user profiles and do not provide per-membership creation/update timestamps.
- `clinics/{clinicId}/doctors/{doctorId}` and `clinics/{clinicId}/receptionists/{receptionistId}` are clinic-scoped directory records. Their document IDs are not proven to be Firebase Auth UIDs; a `uid` field is optional in the documented rules for some records and must be read from each source record, never inferred from its document ID.
- The `/users/{userId}` rule allows a signed-in user to read their own document (or an admin to read it), but that rule alone does not prove which application code writes the document or that it contains the role, status, and timestamps required by the migrator.

Consequently, the synthetic fixture path `clinics/{clinicId}/users` used by reconciliation tests is a test mapping only, **not a verified production mapping**. Do not run a production reconciliation using that path unless the actual writer/schema is independently verified. The reconciliation CLI requires an explicit mapping file and must not gain an implicit default.

### Mapping decision

- Global profile collection path: unresolved.
- UID field and role/status field locations: unresolved across the candidate sources.
- Source of application-level `createdAt` and `updatedAt`: unresolved for user identities and clinic membership assignments.
- Clinic membership reconstruction: requires an explicit, tested transformation from clinic UID lists and directory records; do not synthesize membership timestamps.
- Production Auth/Firestore exports: not authorized or executed.

The next safe engineering step is to trace the actual application write paths and document the exact profile/membership schema before adding a production mapping. Until then, report-only reconciliation remains fixture-driven and exact-UID-only.


## Repository source-path finding

Current source tracing found no explicit `match /users/{userId}` rule and no verified global Firestore user-profile writer. Firebase Google sign-in in the inspected Android and web paths authenticates and returns the Firebase UID but does not create a Firestore profile. Clinic membership is represented primarily by UID arrays on `clinics/{clinicId}`, supplemented by clinic-scoped doctor and receptionist directory records with explicit optional UID fields. These structures do not provide a universal per-user role/status/timestamp record. See `docs/cloudflare/FIRESTORE_PROFILE_SOURCE_SCHEMA_AUDIT.md`; the synthetic `clinics/{clinicId}/users` test path is not a production mapping.

## Current readiness

- Auth inventory exporter: implemented and covered by synthetic tests; no production Auth query has run.
- Production Auth data: not queried.
- Role/status/timestamp join: unresolved.
- Password portability: not established.
- Google identity continuity: requires verified first-party OIDC/account-claim and UID conflict tests.
- Cloudflare deployment/cutover: not authorized.

This is an audit and implementation contract, not an instruction to query production or alter accounts.
