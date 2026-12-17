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

### Runtime collection coverage audit (2026-12-18)

A direct comparison of `firestore.rules`, `src/services/clinicRepository.ts`, the current migrator implementation, and the initial D1 schema found additional blockers:

| Firestore source | Runtime evidence | Current migrator handling | D1 target candidate |
| --- | --- | --- | --- |
| `clinics/{id}/receptionists` | Read and written by the clinic repository; rules define the collection | No receptionist validation or insert loop, despite a report category being initialized | `receptionists` |
| `clinics/{id}/availability` | Read by the clinic repository; rules define the collection | No validation or insert loop | `clinic_availability_plans` |
| `clinics/{id}/doctorAvailability` | Read and written by the clinic repository; rules define the collection | No validation or insert loop | `doctor_availability_plans` |
| `clinics/{id}/auditLogs` | Read and written by the clinic repository; rules define the collection | No validation or insert loop | `audit_logs` |
| `clinics/{id}/patientDirectory` | Read and written by the clinic repository; rules define the collection | No validation or insert loop | `patient_directory` |
| `clinics/{id}/voiceAlertLogs` | Read and written by the clinic repository; rules define the collection | No validation or insert loop | `voice_alert_logs` |
| `clinics/{id}/campaigns` | Written by the clinic repository; rules define the collection | No validation or insert loop | `campaigns` |
| `clinics/{id}/queueCounters` | Rules define the collection | No validation or insert loop | `queue_counters` |
| `clinics/{id}/idempotency` | Rules define the collection | No validation or insert loop | `booking_idempotency` |
| `clinics/{id}/patientTokens` | Rules define the collection | No validation or insert loop | No verified D1 target in the reviewed schema |

The current migrator's clinic processing loops actually write clinic rows, clinic media, membership rows, doctor rows, and appointment rows. The other report categories initialized in the report object are not proof of implemented processing: the reviewed method contains no corresponding validation/insert loops for receptionists, availability plans, counters, patient directory, campaigns, voice alerts, audit logs, reassignments, or daily closures.

The `patientTokens` collection is security-sensitive and must not be copied or discarded by assumption. Its token purpose, lifecycle, and replacement behavior must be established before any migration decision. Likewise, rules alone establish that `queueCounters` and `idempotency` paths exist, but do not prove that every clinic currently has documents in them; the exporter must enumerate them and preserve explicit empty results.

The initial D1 schema includes candidate tables for most listed operational collections, but a table's existence is not proof that its source fields, nullability, enum semantics, ordering, or lifecycle match. `appointment_reassignments` and `daily_register_closures` also require source-path and data-model confirmation; do not infer their source records from similarly named audit events.

**Conclusion:** the current migrator is materially incomplete relative to the app's Firestore runtime and security-rule collection surface. Do not implement the exporter against the current three-array clinic contract yet. First establish a complete source-to-target field mapping for every collection, including receptionist records and operational state, then add fixture coverage for populated and empty collections. No production data has been accessed or changed in this audit.

### Receptionist and availability mapping audit (2026-12-18)

#### Receptionists

The source is `clinics/{clinicId}/receptionists/{receptionistId}`. The application writes the following fields in `saveReceptionist()`:

- `clinicId`, `receptionistId`, `uid`, `name`, `email`, `contactNumber`, `active`
- `createdAt` is set on document creation and retained on updates.
- `updatedAt` is set on create and every update.

The Firestore rules require `clinicId`, `name`, `active`, `createdAt`, and `updatedAt`, and validate the timestamp values. This provides a source for both D1 NOT NULL timestamp columns. The target `receptionists` table has matching columns for the profile fields and a clinic-scoped primary key. A future converter can map the Firestore document ID to D1 `id`, while preserving the explicit `receptionistId` field; it must not assume those two identifiers are interchangeable.

The current migrator does not yet validate or insert receptionist records. The application subscription also normalizes some missing optional fields for display; those UI fallbacks must not be copied into the migration because they are not source values.

#### Doctor-specific availability

The source is `clinics/{clinicId}/doctorAvailability/{availId}`. Firestore rules define the document ID as `{doctorId}__{dateKey}` and require:

- `clinicId`, `doctorId`, `dateKey`, `status`, `returnDate`, `planGroupId`, `note`, `updatedByUid`
- `createdAt` and `updatedAt`

The D1 target `doctor_availability_plans` has corresponding business fields and requires both timestamps. However, the inspected `saveDoctorAvailabilityPlanRange()` Firestore write currently sets `updatedAt` but does not set `createdAt`. The rules require `createdAt` on create, so this write path and the persisted production document shape must be reconciled before migration. Do not manufacture a creation timestamp in the exporter. The app's read mapping also does not expose timestamps, which is not evidence that they are absent from stored documents.

#### Legacy clinic-wide availability

The source is `clinics/{clinicId}/availability/{dateKey}`, explicitly labeled legacy/backward-compatible in Firestore rules. The app reads this collection and the D1 schema has a separate `clinic_availability_plans` table. Preserve it as a distinct collection; do not merge it with doctor-specific availability or discard it because it is labeled legacy. The source rule contract requires the clinic/date/status/return/group/note/updater fields and both timestamps. The application read mapping omits timestamp fields, so the actual write paths and historical stored documents still need inspection before the exporter contract is finalized.

**Implementation decision:** receptionist mapping is structurally feasible but still needs validator, insert logic, and tests. Availability migration remains blocked pending verification of actual create/update paths and timestamp presence in existing records. No Firestore production documents were queried or modified; this audit is based on repository source and security rules only.

### Availability write-path follow-up (2026-12-18)

#### Doctor-specific availability: create/update mismatch confirmed

The Firestore branch of `saveDoctorAvailabilityPlanRange()` writes each document with `setDoc`/batch-set merge semantics and includes `updatedAt`, but omits `createdAt`. The security rules require `createdAt` on create and require it to remain unchanged on update. Therefore:

- A first write for a date has no `createdAt` and is rejected by the create rule.
- An update to a pre-existing valid document can retain its existing `createdAt` because merge semantics preserve fields not supplied in the update.
- The code does not first read the document or distinguish create from update; the actual success of updates depends on the stored document already having a valid timestamp.

Do not fix this by assigning a historical timestamp in a migration. A future application correction should use a server timestamp for genuinely new documents while preserving the existing creation timestamp on updates, with tests for both paths and Firestore rules.

The same function constructs the document ID and stores `doctorId` from `doctor.id`. Elsewhere, the profile model also carries a distinct `doctor.doctorId` field, and the Cloudflare path passes `doctor.doctorId || doctor.id`. The source rule only checks that the document ID equals the stored `doctorId + '__' + dateKey`; it does not establish whether `doctor.id` and the business `doctorId` are interchangeable. The export converter must resolve the availability record to its doctor using the source doctor document identifier and preserve the target's intended doctor identifier without guessing.

#### Legacy clinic-wide availability: writer not established

In the inspected `src/services/clinicRepository.ts`, the Firestore branch subscribes to and reads `clinics/{clinicId}/availability`, but no write function for that collection was found. Repository code search for the collection path and likely save-function names also returned no matches. This is not proof that no historical documents exist or that no writer exists elsewhere (for example, in another module or an older app version). The Firestore rules define a create/update contract with both timestamps, while the current read mapping omits timestamps. Treat this collection as a required export inventory target, but keep its write provenance and historical timestamp completeness unresolved until the full repository/history and production data inventory are checked.

**Decision:** availability remains blocked for migration. The doctor-specific first-create path is demonstrably inconsistent with current rules; clinic-wide legacy availability has no verified writer in the inspected repository path. No source code, Firebase data, or production configuration was changed in this audit.
