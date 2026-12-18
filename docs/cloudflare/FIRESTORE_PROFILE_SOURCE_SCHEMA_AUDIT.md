# Firestore profile and membership source-schema audit

## Outcome

Repository source tracing did not find an authoritative global Firestore user-profile collection or a complete per-user membership collection. The previous candidate `users/{userId}` must **not** be treated as a verified source: the current `firestore.rules` has a global default-deny rule and no explicit `match /users/{userId}` block. The current Android and web Firebase sign-in functions authenticate with Firebase Auth and return the UID/email/display name; they do not create a global Firestore user profile.

Production Auth-to-Firestore reconciliation mapping remains blocked. This audit records source code facts only; no production data was queried.

## Verified source structures and write paths

| Source path | Verified writer/behavior | Migration meaning and limitation |
|---|---|---|
| `admins/{userId}` | Android repository checks whether the UID document exists. Rules permit individual get but deny list. Admin writes are permitted only through the bootstrap-admin rule; no normal app writer was verified in the inspected paths. | Separate platform-admin marker, not a complete user directory. Cannot enumerate all admins through the app's permitted list operation. |
| `clinics/{clinicId}` | Android and web clinic setup create clinic documents with `ownerUid`, `staffUids`, `doctorUids`, `receptionistUids`, clinic fields, and server `createdAt`/`updatedAt`. Roster synchronization recalculates UID arrays from clinic directory records. | This is the primary observed clinic authorization/membership representation. UID arrays have no per-membership timestamps and no email/name/account-status record for every UID. |
| `clinics/{clinicId}/doctors/{doctorId}` | Android and web create/update directory records with explicit `uid` (which may be blank), email, name, active flag, and server `createdAt` on create plus `updatedAt`. | Clinic-scoped role directory, not a global profile. Document ID is a doctor directory ID such as `DR001`, not necessarily Auth UID. Match only by explicit non-empty `uid`. |
| `clinics/{clinicId}/receptionists/{receptionistId}` | Android writes explicit `uid`, email, name, active, and server timestamps. Rules allow `uid` as an optional field. | Clinic-scoped role directory, not a global profile. Document ID is a receptionist directory ID, not necessarily Auth UID. Match only by explicit non-empty `uid`. |
| `users/{userId}` | No explicit rule block or writer was found in the audited current source. The global default-deny rule applies. | Not a verified collection. Do not export or map this path based on the earlier synthetic test fixture. |

## Auth and application identity facts

- Android Google sign-in obtains a Firebase Auth credential; web `signInWithGoogleFirebase()` returns UID, email, and display name from the Firebase Auth user. Neither inspected sign-in path writes a Firestore profile document.
- The app's effective clinic roles are represented by clinic UID arrays and doctor/receptionist directory records; the source does not establish one canonical global role field per Auth identity.
- `admins/{uid}` existence is used by Android as a platform-admin check, but list access is denied by rules. Do not infer a complete admin inventory from this check.
- The web client contains demo personas/local data. Those are not production identity records and must never be used as migration source data.

## Reconciliation constraints

- Auth identity matching is exact UID only. Email is a duplicate-detection signal, never an identity merge key.
- Doctor/receptionist directory document IDs are not UIDs. Use explicit `uid` fields only when present and non-empty.
- Clinic UID arrays establish authorization membership, not a timestamped membership record.
- Do not derive application role from Google provider type, application status from Auth disabled alone, or `updatedAt` from Auth sign-in metadata.
- Do not invent membership timestamps from clinic or user timestamps.
- The synthetic fixture path `clinics/{clinicId}/users` in `clinic-api/test/firebase-auth-firestore-reconcile.test.js` is test-only and is not a production mapping.
- Any production mapping must explicitly identify source paths, UID fields, role semantics, status semantics, and timestamp provenance. It must support multi-clinic memberships and conflicting roles without silently choosing one.

## Remaining source-tracing and design work

1. Complete a repository-wide search for every `admins/{uid}` writer and any privileged server-side profile writer not covered by the client repository files.
2. Define how the target `auth_users` role/status fields represent users with multiple clinic roles and clinic memberships; do not collapse clinic-specific roles into a global role without an explicit product rule.
3. Design a deterministic transformation from clinic UID arrays plus explicit doctor/receptionist directory records. Preserve each clinic relationship and report missing directory metadata or timestamp provenance.
4. Keep platform-admin inventory separate unless an authorized, auditable source export can enumerate it.
5. Add a versioned mapping only after the above semantics are approved and backed by verified source writers.

## Safety status

- No production Firebase Auth or Firestore data queried or changed.
- No D1 writes, Cloudflare deployment, or cutover.
- Master Licence Control remains out of scope and unchanged.

## Deterministic clinic-membership projection (version 1)

The read-only projection in `clinic-api/scripts/clinic-membership-projection.mjs` now consumes only the verified top-level `clinics` documents and their nested doctor/receptionist directories.

- Clinic membership fields are the authoritative membership source: singular `ownerUid`, plus the `staffUids`, `doctorUids`, and `receptionistUids` arrays.
- Multiple roles for the same UID in one clinic are preserved as separate boolean flags; the same UID in multiple clinics remains a separate clinic-scoped membership.
- Doctor and receptionist directory document IDs are never substituted for Auth UIDs. Only explicit, non-empty directory `uid` fields can corroborate the matching role array.
- Directory records that do not match the corresponding role array, blank UIDs, duplicate UIDs, malformed arrays, and duplicate directory UIDs are reported as findings. Directory records do not silently create membership rows.
- A directory record's own valid `createdAt` and `updatedAt` may be carried through for the corresponding role record, but they do not establish timestamps for other role assignments. No clinic-level or generated timestamps are copied into membership rows.
- Missing membership timestamps remain null and produce `MEMBERSHIP_TIMESTAMP_MISSING`; the report marks D1 migration readiness false while any such finding exists.
- This projection is a deterministic report only. It performs no Auth lookup, production request, D1 write, Cloudflare deployment, or cutover. Synthetic tests run in GitHub Actions.

This does not resolve the target-schema question for users with multiple roles, nor the missing per-membership timestamp problem. Do not feed this projection directly to the existing migrator until a reviewed conversion contract addresses those blockers.
