# Firebase Authentication export and first-party account-claim audit

## Current source authentication evidence

The Android sign-in implementation in `app/src/main/java/com/example/auth/GoogleAuthHelper.kt` obtains a Google ID token and signs in through `Firebase.auth.signInWithCredential(GoogleAuthProvider.getCredential(...))`. The application therefore relies on Firebase Authentication for the current Google identity session.

A Firebase Authentication user record is a separate source from Firestore clinic/profile documents. An Auth user inventory can identify Firebase UIDs and provider identity metadata, but it does not by itself establish ClinicQueue application roles, clinic memberships, account status, or the required application-level update timestamp.

## Migrator contract and target schema

The current Firestore-to-D1 migrator requires each `authUsers` record to contain:
- `uid`
- `email`
- `role` in the approved application role set
- `status` in `PENDING_CLAIM`, `ACTIVE`, or `DISABLED`
- `createdAt`
- `updatedAt`

It optionally accepts `displayName`, `authOrigin`, `passwordHash`, `salt`, `iterations`, and `accountStatus`. The migrator writes the identity into both `auth_users` and `users`.

The D1 schema separates:
- `auth_users`: UID, email, password credential fields, role, auth status, and timestamps.
- `users`: UID, email, display name, auth origin, account status, and timestamps.

A Firebase Auth export alone cannot populate the complete migrator contract. Do not derive `role` from provider type, `status` from `disabled` alone, or `updatedAt` from last sign-in/creation metadata. Resolve application role and clinic authorization from verified Firestore application records and preserve their source paths/timestamps. Any missing or conflicting mapping must be reported, not guessed.

## Credential and identity handling rules

- Preserve Firebase UIDs as identity keys wherever possible because clinic ownership, doctor records, and memberships reference UIDs.
- Do not export Firebase ID tokens, refresh tokens, OAuth access tokens, provider secrets, MFA secrets, or session credentials.
- Do not attempt to transfer Firebase refresh sessions into the new authentication system.
- Do not assume a Firebase/Google credential can be copied into the first-party PBKDF2 password fields. Google sign-in identities must use the new system's verified Google OIDC/account-claim flow.
- Do not export or migrate Firebase password hashes/salts as if they were compatible with the new PBKDF2 password verifier. A credential migration requires an explicitly verified compatible algorithm and test vectors; otherwise use a deliberate account-claim/password-setup path.
- Never invent a password, hash, salt, role, status, or timestamp. A null password credential is not permission to silently activate an account.
- Treat email as an identity attribute, not sufficient proof to merge two different UIDs. Account linking must require verified identity and conflict handling.

## Safe implementation sequence

1. Confirm the Firebase project and the least-privilege Auth user-list permission with the project owner. No production Auth query is run by GitHub Actions.
2. Implement a separate read-only Auth inventory exporter, not mixed into the Firestore document reader. It should paginate users, preserve UID and source metadata, emit only the approved identity fields, and redact credentials/secrets by construction.
3. Join Auth identities to Firestore application profiles using exact UID. Report missing profiles, duplicate emails, conflicting roles, disabled users, and missing timestamps without assigning defaults.
4. Define and test the mapping into both D1 user tables. Keep the raw Auth inventory separate from migrator input until every required field has a verified source.
5. Use controlled synthetic fixtures for CI only. Never put production Auth exports, credentials, or user data in GitHub artifacts or logs.
6. Keep all migration execution dry-run only until the user separately authorizes a reviewed migration and cutover.

## Current readiness

- Firebase Auth export utility: not implemented.
- Production Firebase Auth data: not queried.
- Application role/status/timestamp join: unresolved and must be proven from Firestore records.
- Firebase password credential portability: not established; do not migrate hashes.
- Google identity continuity: requires the verified first-party OIDC/account-claim path and UID conflict tests.
- Cloudflare deployment/cutover: not authorized.

This document is an audit and implementation contract, not an instruction to run an export or alter production accounts.
