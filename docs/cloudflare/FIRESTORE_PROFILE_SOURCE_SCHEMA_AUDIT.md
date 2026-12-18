# Firestore profile and membership source-schema audit

## Outcome

No single authoritative global Firestore user-profile collection has been verified in the repository as the source for every D1 auth-user field. Production reconciliation mapping remains blocked. This audit deliberately records what is established by repository rules and what remains unknown; it does not infer a profile path from test fixtures.

## Verified structures

Source: `firestore.rules`.

| Firestore path | Verified meaning | Migration limitation |
|---|---|---|
| `admins/{userId}` | Separate admin document; individual get is allowed to the matching UID or an admin; list is denied. | Not a complete user directory. |
| `clinics/{clinicId}` | Clinic record with `ownerUid`, `staffUids`, `doctorUids`, and `receptionistUids` authorization fields. | UID arrays do not carry per-membership timestamps or complete user profile attributes. |
| `clinics/{clinicId}/doctors/{doctorId}` | Clinic-scoped doctor directory record. | Document ID is not proven to equal Auth UID; inspect explicit `uid` field where present. |
| `clinics/{clinicId}/receptionists/{receptionistId}` | Clinic-scoped receptionist directory record. | Document ID is not proven to equal Auth UID; inspect explicit `uid` field where present. |
| `users/{userId}` | Rule permits self-read (or admin read) of a user document. | Rules alone do not establish the writer, required fields, or whether every Auth identity has a document. |

## Reconciliation constraints

- Reconciliation joins Firebase Auth identities to profile records by exact UID only.
- Email is a duplicate-detection signal, never an identity merge key.
- A clinic's UID arrays are authorization membership evidence, not a substitute for a user profile or membership record with source timestamps.
- A directory document ID must not be treated as a UID unless the source contract explicitly guarantees that equivalence.
- Do not derive role from a Google provider, status from the Auth disabled flag, or application `updatedAt` from Auth last-sign-in metadata.
- Do not invent `createdAt`/`updatedAt` for memberships from clinic or user timestamps.
- The reconciliation mapping must explicitly name collection path patterns and field names. There is no production default.

## Test-fixture warning

The synthetic fixture path `clinics/{clinicId}/users` in `clinic-api/test/firebase-auth-firestore-reconcile.test.js` exists only to exercise the report generator. It is not evidence that this collection exists in production. Do not copy that mapping into a production mapping file without verifying the actual app write path and source records.

## Remaining source-tracing work

1. Trace all Firestore write operations for `users/{uid}`, `admins/{uid}`, doctor directory records, and receptionist directory records across Android, web, and Cloud Functions.
2. Record the actual fields written, including role, account status, UID, and source timestamps.
3. Determine whether clinic membership has a first-class source record or only clinic-level UID arrays.
4. Add a versioned, explicit mapping only after these facts are verified; cover it with synthetic fixtures and negative tests.
5. Keep production exports local, encrypted, read-only, and outside GitHub Actions.

## Safety status

- No production Firebase data queried or changed by this audit.
- No D1 writes, Cloudflare deployment, or cutover.
- Master Licence Control remains out of scope and unchanged.
