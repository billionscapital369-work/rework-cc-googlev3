# D1 auth and clinic-membership schema compatibility audit

## Scope and outcome

Read-only source/schema audit of the migration contract on branch `migration/export-pipeline-review`. No production Firebase data was read or changed; no D1 database was provisioned or written; no Cloudflare deployment or cutover occurred.

The existing D1 schema can represent multiple clinic memberships for one UID and multiple clinic roles within one membership row. However, the current source evidence cannot populate all required identity and membership fields without inventing semantics or timestamps. The existing migrator therefore is not migration-ready.

## Verified D1 schema

- `0001_initial_schema.sql` creates `users` with UID, email, display name, auth origin, account status, and required created/updated timestamps. It has no global application role column.
- `0001_initial_schema.sql` creates `clinic_memberships` with composite primary key `(clinic_id, uid)`, separate owner/staff/doctor/receptionist flags, and NOT NULL `created_at` and `updated_at`. This key supports one UID belonging to multiple clinics and role flags within each clinic.
- `0003_auth_schema.sql` creates `auth_users` with one NOT NULL global `role` constrained to PATIENT, DOCTOR, RECEPTIONIST, or ADMIN; status is constrained to PENDING_CLAIM, ACTIVE, or DISABLED. Email is NOT NULL UNIQUE. Created/updated timestamps are NOT NULL.
- `platform_admins` is a separate table with UID primary key, unique non-null email, and required created timestamp.

## Verified migrator requirements and incompatibilities

- `validateAuthUser()` requires email, a single global role, status, createdAt, and updatedAt before accepting an Auth user. The Firebase Auth exporter supplies Auth identity fields, not a verified clinic application role or application status. The audited Firestore source does not establish one canonical global role for a UID with multiple clinic roles.
- The migrator writes both `auth_users` and `users`. The SQL tables exist across migrations 0001 and 0003, so this is not a missing-table issue. The blocker is unsupported source semantics for the required global role/status and timestamps.
- The Auth export includes Auth account creation and last-sign-in metadata, but last sign-in is not an application updated timestamp. Do not substitute it. Do not infer application status solely from Auth disabled state without an approved mapping contract.
- `clinic_memberships` can store the role flags, but its required timestamps are relationship timestamps. Clinic document timestamps and doctor/receptionist directory timestamps describe different records and cannot be copied into membership timestamps.
- Directory timestamps are therefore excluded from the deterministic membership projection. All membership rows remain timestamp-blocked unless a verified source provides actual relationship timestamps or an approved schema migration makes those fields nullable with documented semantics.
- Platform-admin enumeration remains separate: the client rules allow individual admin document reads but deny list. The current source evidence does not establish a complete exportable admin inventory.

## Safe next decisions

1. Define an approved model for `auth_users.role` when one UID has multiple clinic roles. Do not select one clinic role as a global role.
2. Define the provenance and mapping for `auth_users.status` and the distinction between Auth account disabled state and application claim status.
3. Decide whether membership timestamps can be recovered from an authorized source. If not, review a versioned D1 schema migration that permits unknown relationship timestamps without fabricating values; do not apply it until approved.
4. Keep platform-admin migration blocked until an authorized, auditable enumeration source is identified.

## Safety

This is a schema/code audit only. No live Firebase reads/writes, D1 writes, Cloudflare resources, deployment, or production cutover. Master Licence Control remains separate and unchanged.


## Runtime authorization contract audit (follow-up)

A targeted source trace of the current Cloudflare prototype confirms that the global-role conflict is not only a schema concern:

- `auth-service.js` invitation acceptance updates `auth_users.role` to the invited clinic role, then adds clinic-scoped membership flags. A user invited into a second clinic with a different role would overwrite the first global role.
- The same service resolves one "primary" clinic membership and places the global `auth_users.role` into access-token claims and the login response. The primary clinic is selected by ordering, not by an explicit user-selected clinic context.
- `index.js` clinic setup promotes a PATIENT global role to DOCTOR while creating an owner membership. This writes a clinic-specific role into the global identity record.
- The `/me` endpoint returns the global role alongside a list of clinic memberships. It does not define a selected-clinic role contract.
- Request authorization code does inspect clinic membership flags for a requested clinic, which is a safer clinic-scoped basis; however, JWT validation still requires one of the global role enum values.

Therefore, changing only the SQL column to nullable or removing it would break existing auth/token consumers or leave ambiguous claims. The eventual correction must be an end-to-end versioned authorization contract: identity status remains global; clinic roles are resolved from the selected clinic membership; platform-admin authority remains a separate verified source; tokens and API checks must bind role claims to an explicit clinic context. No such runtime change is included in this audit commit.

## Platform-admin writer trace

- Android `ClinicRepository.isPlatformAdmin` reads `admins/{uid}` by document ID; this is a read, not a writer.
- Firestore rules allow individual `get`, deny `list`, and restrict create/update/delete to the bootstrapped-admin condition.
- The targeted repository trace did not identify an ordinary client-side admin writer. A complete platform-admin inventory still cannot be inferred from client code or list access. Do not synthesize admin rows from hardcoded bootstrap email checks.
