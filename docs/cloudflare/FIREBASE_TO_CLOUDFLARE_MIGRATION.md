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

### Queue counter and booking-idempotency audit (2026-12-18)

#### Firestore source contract

The Firestore rules define two separate clinic subcollections:

- `clinics/{clinicId}/queueCounters/{dateKey}`: exactly one document key per clinic/date. Required fields are `clinicId`, `dateKey`, `lastQueueNumber`, `lastAppointmentId`, and `updatedAt`. Creation requires queue number 1 and an appointment created in the same atomic write; updates must increment the previous queue number by exactly one, change the last appointment ID, and bind the counter to that appointment through `getAfter()`. Deletion is denied.
- `clinics/{clinicId}/idempotency/{idempotencyKey}`: required fields are `clinicId`, `dateKey`, `appointmentId`, `queueNumber`, `bookedByUid`, and `createdAt`. Creation must be atomic with the matching appointment. Updates and deletes are denied. Reads are limited to the booking user, clinic staff, or an administrator; collection listing is denied.

The rules therefore establish immutable booking-idempotency records and a date-keyed, clinic-scoped counter with strict appointment cross-document consistency. They do not prove that documents exist for every date or clinic.

#### Application write-path evidence and unresolved provenance

The inspected `src/services/clinicRepository.ts` contains local-sandbox idempotency checks, but no references to either Firestore subcollection. Its online and walk-in production paths call `CLINIC_API_URL/v1/bookings/online` and `/v1/bookings/walk-in` rather than writing these Firestore documents directly. The backend implementation behind `CLINIC_API_URL` is not established by this source inspection. Consequently, the repository does not yet establish which deployed service writes the Firestore counter/idempotency documents, whether all booking paths do so, or whether legacy documents exist.

The rules set `allow list: if false` for both subcollections. A normal client-side collection listing is therefore not a valid inventory method; a privileged, read-only export mechanism is required to enumerate them. Do not infer that the collections are empty from client listing failures or from the absence of direct client writes in this repository.

#### Cloudflare target comparison

The D1 schema has candidate tables:

- `queue_counters`: keyed by `(clinic_id, counter_id)`, with `doctor_id`, `date_key`, `last_queue_number`, `total_issued_count`, `last_appointment_id`, and `updated_at`.
- `booking_idempotency`: keyed by `(clinic_id, idempotency_key)`, with `date_key`, `doctor_id`, `appointment_id`, `queue_number`, optional label/reference, `booked_by_uid`, and `created_at`.

The Durable Object currently maintains its own transactional `do_queue_counters` and `do_idempotency` state. Booking creates appointment, counter and idempotency rows inside `transactionSync()`, then places their projection in the durable outbox for D1. The Durable Object's counter model has separate per-doctor sequence counters and a clinic-capacity counter. This is not a direct structural match for the Firestore rule's single `{dateKey}` counter document. The D1 schema can represent multiple counter identities, but that flexibility does not prove how historical Firestore counter state should be translated.

The Durable Object idempotency model also includes `request_type`, `doctor_id`, `queue_label`, and `booking_ref`, and its online/walk-in/reassignment key-generation behavior is implemented independently. Preserve the original Firestore document ID and fields in the export; do not regenerate historical keys or infer missing metadata from appointments without a separately approved deterministic mapping.

#### Migration decision

Queue counters and idempotency remain **unmapped for production migration** until all of the following are verified:

1. Identify the deployed Firebase booking backend and inspect its actual transaction/batch writes, including online, walk-in, retries, cancellation, and any legacy paths.
2. Use a privileged read-only export to enumerate both subcollections and capture explicit empty arrays per clinic, without weakening Firestore rules.
3. Reconcile each counter against its date and referenced appointment, and each idempotency record against its appointment, booking user, date, queue number, and stored key.
4. Define and test a deterministic conversion from the single Firestore date counter to the Durable Object's per-doctor counters plus clinic-capacity state. Do not copy one clinic-wide number into every doctor counter.
5. Define collision and historical-key compatibility behavior for Firestore idempotency records before importing them into `booking_idempotency` and `do_idempotency`.

No production Firestore data was queried or changed. No application, Worker, D1 schema, or Durable Object code was modified in this audit; this is a branch-only documentation update.

### Patient directory and push-token audit (2026-12-18)

#### Patient directory source and target

The Firestore source is `clinics/{clinicId}/patientDirectory/{recordId}`. The inspected Firestore rules allow clinic staff/administrators to read records and clinic owners/staff/administrators to create or update them. The required source fields are `clinicId`, `patientId`, `name`, `mobileNumber`, and `updatedAt`; `createdAt` is permitted but is not required. The rules prohibit deletion.

The inspected Firestore listener in `src/services/clinicRepository.ts` reads this collection and maps its document ID separately as `id`. It also maps patient identity, name, mobile number, village, registration/last-visit dates, WhatsApp consent fields, and record status. Its UI normalization (for example, empty strings/default status) is a display mapping, not proof that those values exist in stored documents.

The Firestore backup-restore write path sets `updatedAt` but does not set `createdAt`. This is permitted by the current source rules. The D1 `patient_directory` table has corresponding patient fields, but requires both `created_at` and `updated_at` as NOT NULL. The current migrator initializes a patientDirectory report category but has no patient-directory validation or insert implementation. Consequently, patient directory migration is not yet implemented, and the target's required creation timestamp does not match the source contract. Do not synthesize a historical `created_at`; either establish a trustworthy source for it or approve a schema/mapping that preserves its absence.

The Cloudflare Worker currently reads patient-directory rows for staff clinic state and exposes a patient restore endpoint. The inspected restore handler generates a new current timestamp for both D1 timestamps and uses the supplied patient ID as the row ID. This restore operation is not a faithful historical Firestore export/import contract: it does not preserve the original Firestore document ID or historical creation time. A dedicated migration converter must preserve the original source document ID and explicit fields, and must not reuse the backup-restore endpoint as a production migration shortcut.

#### Patient push-device tokens

The Firestore source is `clinics/{clinicId}/patientTokens/{userId}`. The rules identify these as patient push-device tokens and require `clinicId`, `uid`, `fcmToken`, `notificationsPermitted`, and `updatedAt`, with optional `platform`. The document key is user-scoped; create/update is restricted to the signed-in user whose UID matches both the document key and stored UID. The user can delete their own token, while staff/administrators have read access under the rule. The token value is constrained to a bounded string.

No corresponding D1 token table, token migration category, patient-token handler, or FCM delivery integration was identified in the inspected Cloudflare migration schema, migrator, and Worker files. The inspected `clinicRepository.ts` contains no patientTokens read/write path. This is a security- and lifecycle-sensitive gap: an FCM registration token is a device delivery credential, not ordinary clinic profile data. Do not export it into general migration JSON, log it, copy it into D1 without a dedicated protected design, or assume it remains valid after changing notification providers/projects.

Before implementing replacement notifications, establish which clients register tokens, which Firebase project/sender currently issues them, how token rotation/revocation and notification consent are handled, and which Cloudflare-compatible delivery provider will replace FCM (if any). Prefer fresh device registration against the approved destination provider rather than importing stale provider-specific tokens. Until that decision is made, explicitly report the source collection as inventoried but intentionally unmigrated; do not silently omit it.

#### Migration decision

- **Patient directory:** blocked. Implement strict validation, source document-ID preservation, source/target timestamp reconciliation, D1 writes, and populated/empty fixture tests before claiming coverage.
- **Patient push tokens:** no direct migration approved. Keep tokens out of the general exporter until a replacement provider, secret-handling policy, consent behavior, and rotation/revocation lifecycle are specified.
- The exporter inventory must include both collections and explicitly distinguish an empty collection from an unimplemented or intentionally excluded one.
- No production Firestore data was queried or changed. No application, Worker, D1 schema, Durable Object, or production configuration was changed in this audit; this is a branch-only source/rules audit.

### Campaign, voice-alert, audit, reassignment, and daily-closure audit (2026-12-18)

#### Campaigns

Firestore rules define `clinics/{clinicId}/campaigns/{campaignId}` as clinic-scoped, readable by staff/administrators, create-only, and immutable after creation. Required fields are `clinicId`, `campaignType`, `title`, `messageText`, `status`, `sentAt`, and `createdAt`; optional fields include target village and recipient count. The target D1 `campaigns` table has corresponding columns, including NOT NULL `sent_at` and `created_at`. The Worker has a campaigns POST route, but it generates a new ID and current timestamps for new Cloudflare campaigns; it is not a historical import path. The migrator only initializes a campaigns report category and has no campaign validator or insert loop. Historical migration must preserve the Firestore document ID and exact source timestamps/status; do not replay old campaigns through the POST route or regenerate IDs. The inspected repository path did not establish the complete Firebase campaign delivery writer/provider or whether all source fields have compatible representations.

#### Voice-alert logs

Firestore rules define `clinics/{clinicId}/voiceAlertLogs/{alertId}` as staff/admin-readable and create-only. Required fields include `clinicId`, `appointmentId`, `patientName`, `queueLabel`, `announcementText`, `deliveryStatus`, and `createdAt`; optional fields include doctor/patient contact, queue position/number, local audio and FCM dispatch flags, and `timestamp`. The D1 `voice_alert_logs` table has matching business fields, but requires `timestamp` NOT NULL even though the Firestore rule does not require it. The Firestore listener in `src/services/clinicRepository.ts` normalizes missing optional values for display (including a default announcement and delivery status); these display fallbacks must not become migrated source values. The Worker has a voice-alert creation route, but it creates new Cloudflare events rather than importing historical Firestore IDs/timestamps. The migrator has only a report category, with no validator or insert loop. Resolve the optional-source/required-target timestamp mismatch and establish delivery-status/FCM semantics before migration; do not invent historical timestamps or dispatch flags.

#### Audit logs

Firestore rules define `clinics/{clinicId}/auditLogs/{logId}` as readable by authorized clinic staff/admin and immutable after creation. Required fields include `clinicId`, `staffUids`, `actorUid`, `actorRole`, `action`, `targetId`, `details`, and `createdAt`; reassignment context fields are optional. D1 `audit_logs` stores the event identity, actor, action, target, details, reassignment context, and creation time, but has no `staff_uids` column. The Cloudflare Worker creates new audit records through its own helper. The migrator currently has no audit-log validation or insert implementation. A conversion must explicitly decide how source `staffUids` authorization/provenance is represented in the new authorization model, preserve the original audit ID and event timestamp, and reject unknown actor-role values rather than silently coercing them. Do not treat UI defaults such as `ADMIN` as source facts.

#### Appointment reassignments

The inspected Firestore rules and `src/services/clinicRepository.ts` did not establish a dedicated `appointmentReassignments` collection or subcollection. The Firestore audit-log contract permits optional from/to doctor, operating-date, and queue-label fields, which may preserve some reassignment history, but that does not prove a separate source record exists. D1 has an `appointment_reassignments` table with required appointment, from/to doctor/date/queue, reason, actor, request ID, and change time fields. These fields cannot safely be reconstructed from audit-log prose or appointment current state. The migrator initializes a reassignment report category but has no implementation. Keep this target unmapped until a real source path and field provenance are confirmed; if history exists only in audit logs, define an explicit one-to-one extraction contract and retain the original audit event.

#### Daily register closures

The inspected Firestore rules and `src/services/clinicRepository.ts` did not establish a source collection for daily register closures. D1 has `daily_register_closures`, and the Worker reads it for clinic state, but the inspected Worker code did not establish a historical Firestore source or a migration/import writer. Its foreign key to an audit-log record also means the closure and linked audit event must be reconciled together. The migrator has only a `dailyClosures` report category and no validation or insert implementation. Do not infer closures from appointment totals, payment rows, or audit prose. Keep this target unmapped until its source path, close-time semantics, totals, and audit linkage are evidenced.

#### Migration decision

- **Campaigns, voice-alert logs, audit logs:** source rules and D1 target tables exist, but migrator implementation is absent. Add strict source-ID-preserving converters, timestamp/enum checks, and populated/empty fixture tests after resolving the specific mismatches above.
- **Appointment reassignments and daily closures:** target tables exist, but a corresponding Firestore source path has not been established. They must not be represented as empty or migrated from inferred data; exporter inventory must mark their provenance as unresolved.
- The export report must distinguish source collection absent, source collection explicitly empty, and source/target implementation missing. A zero count alone is not proof of completeness.
- No production Firestore data was queried or changed. No application, Worker, D1 schema, Durable Object, or production configuration was changed in this audit; this is a branch-only source/rules audit.
