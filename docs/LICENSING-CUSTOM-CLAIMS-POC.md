# ClinicQueue custom-claims licensing proof of concept

## Scope
This is an emulator-only rules experiment on the `clinicqueue-licensed` branch. It does not provision Firebase Authentication custom claims, contact a clinic Firebase project, alter the production `firestore.rules`, or enforce a licence in the shipped Android/PWA clients.

## Claim contract under test
A trusted provisioning service would set these Firebase Authentication custom claims:

- `clinicqueue_license`: `ACTIVE` only while the licence is active; non-active values such as `PAUSED` are denied.
- `clinicqueue_project`: the exact clinic Firebase project identifier to which the claim is scoped.

The test rules require both values for every document under `licensed-data`; all other paths default-deny. The test suite checks missing claims, paused claims, a claim scoped to another project, and a valid active claim.

## What a passing emulator test proves
It proves only that Firestore Security Rules can gate direct client access based on these custom-claim fields in the emulator. It does not prove that claims are safely provisioned or revoked, that existing tokens refresh promptly, that all current app data paths are protected, or that a clinic owner has authorised project-level provisioning.

## Production gates — not yet completed
1. A separate, explicitly authorised non-production Firebase project and test identities.
2. Trusted Admin SDK claim provisioning with least-privilege access and auditability.
3. Token refresh and pause/revocation-delay measurement.
4. Inventory and migration of every Android and PWA Firestore path before any production rules cutover.
5. Clinic owner approval, rollback plan, and security review.

Until those gates are met, no APK or PWA may be labelled as licence-enforced.
