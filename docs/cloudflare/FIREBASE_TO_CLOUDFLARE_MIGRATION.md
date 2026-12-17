# Firebase to Cloudflare Data Migration Guide

## 1. Non-destructive migration principles

- Firebase remains the production source of truth until an explicitly approved cutover.
- Do not modify or delete Firebase source records during export or migration.
- The D1 migrator is intended to default to dry-run; never use `--execute` until export completeness, schema compatibility, and reconciliation have been independently verified.
- Never place service-account credentials, private keys, user passwords, or exported personal data in Git or chat.
- A successful parser run is not proof of a complete export or zero data loss.

## 2. Migrator input contract (not a native Firestore export)

The current `cloudflare-prototype/scripts/firestore-to-d1-migrator.js` consumes an application-level JavaScript object with these required top-level arrays:

- `platformAdmins`
- `authUsers` (the migrator also accepts `users` as an alternate property)
- `clinics`

Each clinic object must include explicit arrays for:

- `memberships`
- `doctors`
- `appointments`

An empty collection must be represented as `[]`. Missing, null, or non-array values are rejected. The migrator validates these nested arrays before processing that clinic.

**A native Cloud Firestore managed export is not this JSON format.** The command `gcloud firestore export gs://...` creates a managed backup in Cloud Storage; it does not create a single `firestore-export.json` file with the arrays above. Firebase Authentication users are also not part of a Firestore database export.

The repository currently has no verified export/conversion program that turns a native Firestore backup plus an Authentication user export into the migrator input contract. Do not pass a managed-export directory or an assumed JSON filename directly to the migrator.

## 3. Source collections that require explicit mapping

The application code currently reads or writes these clinic subcollections, among others:

- `clinics/{clinicId}/doctors`
- `clinics/{clinicId}/receptionists`
- `clinics/{clinicId}/appointments`
- `clinics/{clinicId}/availability`
- `clinics/{clinicId}/doctorAvailability`
- `clinics/{clinicId}/auditLogs`
- `clinics/{clinicId}/patientDirectory`
- `clinics/{clinicId}/voiceAlertLogs`
- `clinics/{clinicId}/campaigns`

The migrator also reports categories for several datasets beyond the three nested arrays listed above. Before implementing a production exporter, every source collection and subcollection must be mapped to a destination table or explicitly classified as intentionally excluded with user approval. Do not silently omit a collection.

### Membership source mismatch

The reviewed application code and Firestore security rules show clinic role membership information stored on the clinic document (`ownerUid`, `staffUids`, `doctorUids`, and `receptionistUids`) and in the `doctors` and `receptionists` subcollections. They do not establish a Firestore `memberships` subcollection or membership documents with the `createdAt` and `updatedAt` fields required by `validateMembership()` in the migrator. The D1 `clinic_memberships` table therefore has no verified one-to-one Firestore source in the current repository evidence. Do not synthesize membership timestamps or silently derive membership records. This source-to-target mapping must be explicitly designed and approved before a converter can satisfy the migrator contract.

Platform-admin records and Firebase Authentication accounts require separate source identification and export handling. Confirm the actual production collection/document paths from the repository's data model and project configuration; do not infer a path from a display label.

## 4. Current implementation status

The migration guide previously showed a native `gcloud firestore export` command followed by passing `firestore-export.json` to the migrator. That sequence was incorrect and has been removed.

The current migrator file exports a `FirestoreD1Migrator` class, but the reviewed version does not contain a verified command-line entry point that reads a JSON file, constructs a D1 adapter, or handles `--execute`. Therefore, the example CLI commands are intentionally not provided here.

**Migration is not ready to run.** The next engineering tasks are:

1. Implement and test a deterministic exporter/converter for the confirmed Firestore source paths.
2. Export Firebase Authentication accounts separately using an approved secure method, then map them without inventing account status or credentials.
3. Validate completeness, pagination, nested collection coverage, and explicit empty arrays.
4. Implement a real migrator CLI and D1 adapter with dry-run as the default and an explicit execute gate.
5. Test the entire pipeline with synthetic fixtures and a non-production test database.
6. Reconcile source and destination record counts and per-record checksums before any production import.

## 5. Production safety

Do not run a production export, import, deployment, or backend cutover as part of this documentation or code review. Firebase must remain untouched until the user explicitly approves a separately reviewed migration plan.


### Membership timestamp and schema constraint

The target schema in `cloudflare-prototype/migrations/0001_initial_schema.sql` defines both `clinic_memberships.created_at` and `clinic_memberships.updated_at` as `TEXT NOT NULL`. The Firestore rules require `createdAt` and `updatedAt` on the clinic document, but those are clinic-level timestamps and are not evidence of when each individual user's membership was created or updated. The reviewed source model does not establish per-membership timestamps. Consequently, neither copying clinic timestamps onto membership rows nor inserting null values is a valid lossless mapping under the current schema. The membership migration remains blocked until the source semantics and an explicit, approved target-schema/data-contract change are established. Do not alter the NOT NULL constraints or fabricate timestamps as a workaround.
