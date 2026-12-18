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

## Client and transport consumer audit (follow-up)

The client trace confirms the current global-role and implicit-clinic contract is consumed beyond the auth service:

- Web app `src/services/clinicRepository.ts` maps `login.user.role` and `login.user.clinicId` into its `AuthUserSession`; session restoration repeats that mapping from `GET /v1/auth/me`. The app's API client attaches the bearer token, while clinic operations pass a clinic ID in endpoint paths or request payloads. The login/session object therefore exposes one global role and one server-selected clinic rather than an explicit selected-clinic authorization context.
- Shared web API client `src/services/cloudflareClinicApi.ts` types the user role as the four-value global enum and types clinicId as optional. It persists user/token state, refreshes access tokens, and exposes `GET /v1/auth/me` as a user plus optional memberships response. This is a compile-time and persisted-session compatibility surface for any future contract version.
- Android `CloudflareRepository.kt` persists `currentUserRole` and `currentClinicId` from login, refresh, and current-user responses. Its request layer sends the bearer token; clinic operations supply clinic IDs separately. `CloudflareClinicDataSource.kt` uses the current role for a platform-admin check and opens queue WebSockets with the bearer token and clinic ID in the URL. Role and clinic response changes must therefore update Android parsing, persisted session state, admin checks, and WebSocket authorization together.
- Patient PWA `patient-pwa/src/services/cloudflareApi.ts` persists a user session containing a string role and optional clinicId, manages bearer/refresh tokens, and uses bearer-authenticated clinic-scoped API requests and queue WebSockets. It is primarily a patient workflow, but still depends on the existing token/session shape.
- The WebSocket transport carries clinicId as a query parameter and the access token separately. A future selected-clinic contract must ensure the server validates membership for that exact clinic on every HTTP and WebSocket path; a client-supplied clinic ID is context, not proof of membership.
- Android's platform-admin check recognizes `PLATFORM_ADMIN` in its local role/session check, while the prototype JWT verifier's accepted global role enum is `PATIENT`, `DOCTOR`, `RECEPTIONIST`, and `ADMIN`. The platform-admin source must remain separately verified and must not be made equivalent to an ordinary clinic role or inferred from a client-side string.

## Required compatibility plan before runtime implementation

1. Introduce a versioned auth response and token contract with an explicit selected clinic context. Do not silently reinterpret existing `role` or `clinicId` fields.
2. Inventory and update web, Android, and PWA session models, token persistence/refresh, role-gated UI, HTTP requests, and WebSocket handshake/re-authentication in the same coordinated change.
3. On the server, derive effective permissions from the active membership for the requested/selected clinic. Reject absent, inactive, or mismatched membership context; never select a clinic by row ordering as an authorization fallback.
4. Keep identity account status global and platform-admin authority separate. Define an auditable platform-admin verification source before issuing any platform-admin capability.
5. Add cross-client contract tests for users with multiple clinics, different roles across clinics, multiple role flags within one clinic, no active membership, refresh, WebSocket re-authentication, and platform-admin separation.
6. Preserve legacy clients only through an explicitly tested compatibility window. Do not remove the global role claim or change D1 schema until the coordinated contract and migration provenance are approved.

This remains a read-only audit. No runtime code, schema, production Firebase data, D1 data, deployment, or cutover was changed.
