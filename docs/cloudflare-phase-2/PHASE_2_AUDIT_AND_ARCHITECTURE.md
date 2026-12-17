# ClinicQueue — Phase 2: Cloudflare D1 Database & `ClinicQueueRoom` Durable Object Prototype Report

**Repository Verified:** `https://github.com/billionscapital369-work/rework-cc-googlev3` (`main` @ `5b8b9aa`)  
**Phase Status:** Phase 2 Isolated Prototype & Tests Complete — **STOPPED awaiting explicit Phase 3 approval**  
**Production Impact:** **Zero** (`app/`, `src/`, `patient-pwa/`, `clinic-api/`, `functions/`, `master-dashboard/`, `firestore.rules`, and `.github/` are completely unmodified; zero Cloudflare resources provisioned or deployed).

---

## 1. Repository & Audit-Scope Verification

### 1.1 Upstream Repository Verification (`rework-cc-googlev3` `main` @ `5b8b9aa`)
- Verified the local workspace against `https://github.com/billionscapital369-work/rework-cc-googlev3` (`main` @ `5b8b9aa`) via isolated comparison in `/tmp/rework-check` (subsequently deleted cleanly).
- Every tracked file matched identically. The only local differences outside this Phase 2 prototype were gitignored `app/google-services.json` and local `bun.lock`.

### 1.2 Direct Source Inspection Scope
Every D1 table, constraint, queue rule, idempotency formula, and outbox payload in `cloudflare-prototype/` was derived directly from the inspected source code:
- `firestore.rules` (all 14 Firestore paths & schema assertions, including `themeId` and `reassignmentHistory`)
- `firebase-blueprint.json`
- `app/src/main/java/com/example/domain/ClinicModels.kt` & `app/src/main/java/com/example/data/ClinicRepository.kt`
- `clinic-api/src/index.js` & `clinic-api/src/booking-core.js`
- `functions/index.js` & `functions/clinic-profile-core.js`
- `patient-pwa/src/App.tsx`
- `src/domain/models.ts` & `src/services/clinicRepository.ts`

### 1.3 Source-Level Findings & Refinements vs Earlier Phase 1 Audit
1. **Exact Phase 2 Schema Table Count (`20` tables):** Earlier Phase 1 planning estimated `23` tables by including Phase 3+ authentication/backup/licence cache tables (`sessions`, `backup_manifests`, `restore_jobs`, `licence_verification_cache`, `patient_guest_tokens`). Strictly scoping Phase 2 to Firestore clinic entities + outbox synchronization yields **`20` SQLite tables**: `18` domain/relational tables (mapping 13 active Firestore collections + `users` identity boundary) plus `schema_migrations` and `delivered_outbox_events`. The 14th Firestore collection (`/clinics/{clinicId}/patientTokens/{uid}`) is explicitly **retired** (replaced by WebSocket Hibernation + Android Foreground Service in Phase 8).
2. **Doctor Queue Label Parity:** `clinic-api/src/booking-core.js` generates `D-${doctorId}-${String(queueNumber).padStart(3, '0')}` (e.g., `D-dr-sharma-001`), while legacy unassigned records fall back to `Q-${000}`. `ClinicQueueRoom` preserves `formatDoctorQueueLabel()` identically.
3. **Dual Counter Document Pattern:** `queue_counters` stores BOTH clinic-wide capacity counters (`counter_id = '{operatingDate}'`, `total_issued_count`) and per-doctor queue counters (`counter_id = '{operatingDate}__{doctorId}'`, `last_queue_number`).
4. **Root Web App (`src/`) Deltas Observed (Not Modified in Phase 2):**
   - `src/domain/models.ts` does not yet carry `themeId` (present in Android `ClinicModels.kt`, `firestore.rules`, `clinic-api`, and `patient-pwa`).
   - `src/services/clinicRepository.ts` contains `buildSeededLocalDb()` / `localStorage` fallback. Neither `src/` file was touched in Phase 2; instead, fail-closed config enforcement is implemented and tested inside `cloudflare-prototype/src/config-guard.js`.

---

## 2. Complete Firestore-to-D1 Collection & Field Mapping

| # | Firestore Path | D1 Table(s) | Primary Key / Unique Constraints | Special Normalization & Handling |
|---|---|---|---|---|
| 1 | `/admins/{userId}` | `platform_admins` | `PK (uid)`, `UNIQUE (email)` | Super-admin allowlist for platform diagnostics. |
| 2 | *(Auth Boundary)* | `users` | `PK (uid)` | Prepared for Phase 3 non-Google auth mapping (`FIREBASE_MIGRATED` / `PENDING_PASSWORD_SETUP`). |
| 3 | `/clinics/{clinicId}` | `clinics` | `PK (id)` | Scalar clinic profile, `theme_id` (`teal`, `chocolate-citrus`, `modern-vibrant`, `gold-navy`), UPI/advance/capacity/Sunday rules, consultation state, Drive/WhatsApp metadata. |
| 3a | `/clinics/{clinicId}` (`staffUids`, `doctorUids`, `receptionistUids`, `ownerUid`) | `clinic_memberships` | `PK (clinic_id, uid)` | Firestore arrays normalized into relational membership rows (`is_owner`, `is_staff`, `is_doctor`, `is_receptionist`, `active`) for indexed RBAC lookup without array-contains scans. |
| 3b | `/clinics/{clinicId}` (`logoImageData`, `upiQrImageData`) & `/doctors/{id}` (`photoImageData`) | `clinic_media` | `PK (id)`, `UNIQUE (clinic_id, entity_type, entity_id)` | Base64 data URLs split out of `clinics`/`doctors` into `clinic_media` so hot queue/list queries stay lightweight and edge-cacheable without exceeding D1 row-read budgets or requiring R2. |
| 4 | `/clinics/{clinicId}/doctors/{doctorId}` | `doctors` | `PK (clinic_id, id)`, `UNIQUE (clinic_id, doctor_id)` | `working_days_json`, `start_time`, `end_time`, per-doctor `current_location_status`, `consultation_status`, `active_operating_date`, `current_queue_number`, `current_appointment_id`, soft-removal (`is_removed`, `removed_at`). |
| 5 | `/clinics/{clinicId}/receptionists/{receptionistId}` | `receptionists` | `PK (clinic_id, id)`, `UNIQUE (clinic_id, receptionist_id)` | Receptionist profile, `uid`, `email`, `contact_number`, `active`. |
| 6 | `/clinics/{clinicId}/doctorAvailability/{availId}` | `doctor_availability_plans` | `PK (clinic_id, id)`, `UNIQUE (clinic_id, doctor_id, date_key)` | Per-doctor date overrides (`OUT_OF_TOWN`, `ON_LEAVE`, `HOSPITAL_CLOSED`, etc.), `return_date`, `plan_group_id`. |
| 7 | `/clinics/{clinicId}/availability/{dateKey}` | `clinic_availability_plans` | `PK (clinic_id, date_key)` | Clinic-wide date overrides (`HOSPITAL_CLOSED`, `IN_TOWN`, etc.). |
| 8 | `/clinics/{clinicId}/queueCounters/{counterId}` | `queue_counters` | `PK (clinic_id, counter_id)` | Dual rows per clinic/date: `counter_id = '{YYYY-MM-DD}'` (`total_issued_count` clinic capacity) and `counter_id = '{YYYY-MM-DD}__{doctorId}'` (`last_queue_number`). |
| 9 | `/clinics/{clinicId}/idempotency/{key}` | `booking_idempotency` | `PK (clinic_id, idempotency_key)` | Deduplicates `ONLINE`, `WALK_IN` (both current SHA-256 and legacy Android key formats), and `REASSIGN` requests. |
| 10 | `/clinics/{clinicId}/appointments/{appointmentId}` | `appointments` | `PK (clinic_id, id)`, `UNIQUE (clinic_id, operating_date, doctor_id, queue_number)` | Full appointment lifecycle, payment state, priority flags, override metadata, voice alert tracking, and monotonic `do_seq`. |
| 10a | `appointments.reassignmentHistory[]` | `appointment_reassignments` | `PK (id)`, `UNIQUE (clinic_id, request_id)`, `FK (clinic_id, appointment_id)` | Array normalized into append-only audit trail recording source/target doctor, date, queue number/label, reason, and `actor_uid`. |
| 11 | `/clinics/{clinicId}/patientDirectory/{recordId}` | `patient_directory` | `PK (clinic_id, id)` | Patient CRM directory & WhatsApp consent state. |
| 12 | `/clinics/{clinicId}/campaigns/{campaignId}` | `campaigns` | `PK (clinic_id, id)` | Village-targeted outreach campaign logs. |
| 13 | `/clinics/{clinicId}/voiceAlertLogs/{alertId}` | `voice_alert_logs` | `PK (clinic_id, id)` | Announcement delivery audit (`fcm_dispatched` preserved as legacy column `0` for historic imports; replaced by WebSocket/FGS state). |
| 14 | `/clinics/{clinicId}/auditLogs/{logId}` | `audit_logs` | `PK (clinic_id, id)` | Includes reassignment fields (`from_doctor_id`, `to_doctor_id`, `from_operating_date`, `to_operating_date`, `from_queue_label`, `to_queue_label`). |
| 14a | `/clinics/{clinicId}/auditLogs/daily-close-{YYYY-MM-DD}` | `daily_register_closures` | `PK (clinic_id, operating_date)`, `FK (clinic_id, audit_log_id)` | Structured end-of-day financial closure totals (`net_verified_inr`, `verified_cash_inr`, `verified_upi_inr`, `refunded_inr`). |
| 15 | `/clinics/{clinicId}/patientTokens/{userId}` | *(RETIRED)* | — | **Not migrated.** FCM push tokens are eliminated in Cloudflare migration. |
| 16 | *(D1 Operational)* | `schema_migrations` | `PK (version)` | Tracks applied SQLite migration versions (`0001`, `0002`). |
| 17 | *(D1 Operational)* | `delivered_outbox_events` | `PK (clinic_id, op_id)` | Guarantees idempotent at-least-once DO-to-D1 outbox delivery without double-applying mutations. |

**IST Date Keys (`UTC+05:30`):** All `operating_date` / `date_key` values use `YYYY-MM-DD` evaluated in Asia/Kolkata (`currentIstDateKey()`) identically across `booking-rules.js`, `ClinicQueueRoom`, and `D1`.

---

## 3. D1 Schema & Versioned Migrations

- **`cloudflare-prototype/migrations/0001_initial_schema.sql`**:
  - Enables `PRAGMA foreign_keys = ON;`.
  - Creates all 18 core clinic/domain tables using strict `CHECK` constraints matching Kotlin enums and `firestore.rules`, composite multi-tenant keys `(clinic_id, ...)`, `ON DELETE RESTRICT` foreign keys, and `UNIQUE (clinic_id, operating_date, doctor_id, queue_number)` to make duplicate queue numbers structurally impossible at the database layer.
- **`cloudflare-prototype/migrations/0002_indexes_and_outbox.sql`**:
  - Creates `schema_migrations` and `delivered_outbox_events`.
  - Adds 14 composite tenant-scoped indexes (`idx_appt_clinic_date_doc`, `idx_appt_booked_by`, `idx_appt_booking_ref`, `idx_appt_idempotency`, `idx_memberships_uid`, `idx_doctors_clinic_active`, etc.) so queue and lookup queries never perform full-table scans (critical for D1 Free's 5M rows/day read quota).
  - Verified with `EXPLAIN QUERY PLAN` in `tests/d1-schema.test.js` (`USING INDEX idx_appt_clinic_date_doc`).

---

## 4. Database ER / Relationship Diagram

### 4.1 Mermaid ER Diagram
```mermaid
erDiagram
    clinics ||--o{ clinic_media : "has media"
    clinics ||--o{ clinic_memberships : "has staff roles"
    clinics ||--o{ doctors : "employs"
    clinics ||--o{ receptionists : "employs"
    clinics ||--o{ doctor_availability_plans : "overrides"
    clinics ||--o{ clinic_availability_plans : "overrides"
    clinics ||--o{ queue_counters : "tracks capacity & doctor seq"
    clinics ||--o{ booking_idempotency : "deduplicates"
    clinics ||--o{ appointments : "owns queue"
    clinics ||--o{ patient_directory : "stores directory"
    clinics ||--o{ campaigns : "sends"
    clinics ||--o{ voice_alert_logs : "logs"
    clinics ||--o{ audit_logs : "audits"
    clinics ||--o{ delivered_outbox_events : "deduplicates DO ops"

    appointments ||--o{ appointment_reassignments : "history trail"
    audit_logs ||--o| daily_register_closures : "anchors closure"
```

### 4.2 ASCII Tenant-Isolation Topology
```
clinics (PK: id)
 ├── clinic_memberships       (PK: clinic_id, uid)
 ├── clinic_media             (PK: id; UNIQUE: clinic_id, entity_type, entity_id)
 ├── doctors                  (PK: clinic_id, id; UNIQUE: clinic_id, doctor_id)
 │    └── doctor_availability_plans (PK: clinic_id, id; UNIQUE: clinic_id, doctor_id, date_key)
 ├── receptionists            (PK: clinic_id, id; UNIQUE: clinic_id, receptionist_id)
 ├── clinic_availability_plans(PK: clinic_id, date_key)
 ├── queue_counters           (PK: clinic_id, counter_id)
 ├── booking_idempotency      (PK: clinic_id, idempotency_key)
 ├── appointments             (PK: clinic_id, id; UNIQUE: clinic_id, operating_date, doctor_id, queue_number)
 │    └── appointment_reassignments (PK: id; FK -> appointments(clinic_id, id))
 ├── audit_logs               (PK: clinic_id, id)
 │    └── daily_register_closures   (PK: clinic_id, operating_date; FK -> audit_logs(clinic_id, id))
 ├── patient_directory        (PK: clinic_id, id)
 ├── campaigns                (PK: clinic_id, id)
 ├── voice_alert_logs         (PK: clinic_id, id)
 └── delivered_outbox_events  (PK: clinic_id, op_id)
```

---

## 5. `ClinicQueueRoom` Durable Object Queue Prototype Design

Implemented in `cloudflare-prototype/src/clinic-queue-room.js` (with pure shared rules in `cloudflare-prototype/src/booking-rules.js`):

- **Sharding:** 1 `ClinicQueueRoom` instance per `clinicId` (`idFromName(clinicId)`). Every clinic's bookings, walk-ins, reassignments, queue calls, and WebSocket broadcasts run inside a single-threaded, strongly consistent SQLite-backed Durable Object.
- **Per-Doctor Sequential Queues:** Each `(operatingDate, doctorId)` maintains an independent counter (`{operatingDate}__{doctorId}`) producing labels `D-${doctorId}-${000}`, while clinic-wide daily capacity is enforced simultaneously via `{operatingDate}`.
- **Complete Parity Rules:**
  - `bookOnline`: Active clinic/doctor checks, scheduled weekday check, date availability & Sunday closure (`CLINIC_CLOSED_SUNDAY`), clinic capacity (`DAILY_CAPACITY_FULL`), SHA-256 idempotency deduplication, atomic DO SQLite `transactionSync`.
  - `bookWalkIn`: Owner/receptionist RBAC check, legacy + current idempotency reuse across online & walk-in keys, exact `WEEKDAY_CAPACITY` / `SUNDAY_HOLIDAY` / `OUT_OF_TOWN_EXCEPTION` override validation, immediate cash/UPI payment verification, and audit log generation.
  - `reassignAppointment`: Blocks `CANCELLED`, `COMPLETED`, `IN_CONSULTATION`, unassigned records, or same-queue targets; enforces destination date capacity when moving across dates; increments destination doctor queue counter; appends full entry to `reassignment_history_json` + D1 `appointment_reassignments` + `audit_logs`.
  - `callNextPatient`: Uses `sortActiveQueue` priority order (`IN_CONSULTATION` -> `WAITING[emergency -> absentReturn -> arrived -> queueNumber]` -> `ABSENT`) and enforces a single `IN_CONSULTATION` appointment per doctor per date.
- **Hibernated WebSockets:** Upgrades sockets with `ctx.acceptWebSocket` and `serializeAttachment({ role, doctorId, operatingDate })`. Broadcasts omit patient PII (`patientName`, `mobileNumber`, `villageOrTown`) on `PATIENT` sockets while providing full queue snapshots to staff sockets, and automatically prune broken sockets.

---

## 6. Outbox & Recovery Design (Authoritative DO vs D1 Projection)

```
Client Request
     │
     ▼
ClinicQueueRoom DO (Single-Threaded + ACID ctx.storage.transactionSync)
  ├─ 1. Validate clinic, doctor, schedule, availability, capacity, idempotency
  ├─ 2. Allocate queueNumber & update do_queue_counters + do_appointments + do_idempotency
  ├─ 3. Append durable outbox event in do_outbox (same local SQLite commit!)
  └─ COMMIT ──► Rollback on pre-commit error => bookingConfirmed: false, 0 skipped tokens
     │
     ▼ (Serialized single-flight flushOutboxBestEffort)
D1OutboxConsumer.applyBatch(events) inside SQLite BEGIN IMMEDIATE
  ├─ INSERT OR IGNORE INTO delivered_outbox_events(clinic_id, op_id)
  │    └─ If changes === 0 => already applied (idempotent ACK!)
  ├─ Upsert appointments WHERE excluded.do_seq >= appointments.do_seq
  └─ Upsert queue_counters with MAX(last_queue_number), MAX(total_issued_count)
     │
     ├─► Success: mark do_outbox.delivered_at
     └─► Transient D1 Failure: record attempt, schedule DO alarm() backoff (2s..60s)
                               Daily Register Closure blocks (OUTBOX_PENDING_FOR_DAILY_CLOSE)
                               until outbox drains cleanly.
```

**Explicit Consistency Guarantee:**
- **No false cross-system 2PC claim:** DO SQLite and D1 are two separate storage engines; distributed two-phase commit does not exist between them.
- **Authoritative DO + Idempotent Eventual D1 Convergence:** DO SQLite is the single authoritative operational state. Every state mutation writes atomically to `do_outbox` in the same DO SQLite transaction. D1 projection failures never roll back or lose committed queue numbers; `alarm()` replays pending outbox rows with bounded exponential backoff, and `delivered_outbox_events` prevents duplicate writes if an ACK is lost after D1 commit.
- **Eviction / Restart Hydration:** `hydrateFromD1()` restores DO SQLite state from D1 on cold start without resetting `last_queue_number` or `do_idempotency`.

---

## 7. Prototype Test Files & Verbatim Execution Results

### 7.1 Test Files Created
- `cloudflare-prototype/tests/helpers/sqlite-harness.js` — Real `node:sqlite` (`DatabaseSync`) harness mimicking D1 (`prepare/bind/first/all/run/batch/withTransaction`) and DO (`ctx.storage.sql`, `transactionSync`, `setAlarm`, Hibernated WebSockets).
- `cloudflare-prototype/tests/d1-schema.test.js` — Migration execution, idempotent re-runs, `20` table verification, FK enforcement, CHECK constraints, unique queue constraints, and `EXPLAIN QUERY PLAN` composite index verification.
- `cloudflare-prototype/tests/clinic-queue-room.test.js` — Multi-doctor queues, concurrent `Promise.all` booking race, idempotency, capacity & Sunday closure rules, walk-in overrides, reassignment history, and pre-commit SQLite rollback safety.
- `cloudflare-prototype/tests/outbox-and-ws.test.js` — D1 transient failure recovery via `alarm()`, daily register closure block while outbox pending, duplicate outbox replay deduplication via `delivered_outbox_events`, DO cold-restart hydration from D1, and hibernated WebSocket PII-free patient broadcasts + dead-socket pruning.
- `cloudflare-prototype/tests/config-guard.test.js` — Missing bindings/secrets fail closed, placeholder rejection, wildcard CORS rejection, and prohibition of `ALLOW_LOCAL_FALLBACK` / `ENABLE_DEMO_DATA`.

### 7.2 Verbatim Command & Test Output (`node --check` + `npm --prefix cloudflare-prototype test`)
```text
$ for f in cloudflare-prototype/src/*.js; do node --check "$f"; done && npm --prefix cloudflare-prototype test

> clinicqueue-cloudflare-prototype@0.1.0 test
> node --test tests/*.test.js

TAP version 13
# Subtest: Multi-doctor independent sequential queue numbers, idempotency, and concurrent race protection
ok 1 - Multi-doctor independent sequential queue numbers, idempotency, and concurrent race protection
# Subtest: Capacity limit, Sunday holiday rule, doctor schedule, and receptionist walk-in overrides
ok 2 - Capacity limit, Sunday holiday rule, doctor schedule, and receptionist walk-in overrides
# Subtest: Appointment reassignment moves doctor/date, allocates destination queue, preserves history, and blocks active IN_CONSULTATION
ok 3 - Appointment reassignment moves doctor/date, allocates destination queue, preserves history, and blocks active IN_CONSULTATION
# Subtest: Pre-commit SQLite failure rolls back transaction completely: no false confirmation, no skipped counter
ok 4 - Pre-commit SQLite failure rolls back transaction completely: no false confirmation, no skipped counter
# Subtest: Config guard fails closed when required Cloudflare bindings or secrets are missing
ok 5 - Config guard fails closed when required Cloudflare bindings or secrets are missing
# Subtest: Config guard rejects placeholder secrets, wildcard origins, and forbidden local/demo fallback flags
ok 6 - Config guard rejects placeholder secrets, wildcard origins, and forbidden local/demo fallback flags
# Subtest: Config guard passes only when all required Cloudflare bindings, secrets, and origins are valid
ok 7 - Config guard passes only when all required Cloudflare bindings, secrets, and origins are valid
# Subtest: D1 migrations apply cleanly, create all 20 tables, and are idempotent on re-run
ok 8 - D1 migrations apply cleanly, create all 20 tables, and are idempotent on re-run
# Subtest: D1 foreign keys, CHECK constraints, and unique per-doctor queue constraints enforce data integrity
ok 9 - D1 foreign keys, CHECK constraints, and unique per-doctor queue constraints enforce data integrity
# Subtest: Outbox handles transient D1 failure, prevents daily close while pending, recovers via alarm(), and deduplicates duplicate replays
ok 10 - Outbox handles transient D1 failure, prevents daily close while pending, recovers via alarm(), and deduplicates duplicate replays
# Subtest: DO eviction / restart cold-hydrates from D1 without queue counter drift or duplicate numbers
ok 11 - DO eviction / restart cold-hydrates from D1 without queue counter drift or duplicate numbers
# Subtest: Hibernated WebSockets broadcast PII-free updates to patients, full delta to staff, and prune dead sockets
ok 12 - Hibernated WebSockets broadcast PII-free updates to patients, full delta to staff, and prune dead sockets
1..12
# tests 12
# pass 12
# fail 0
```

---

## 8. Free-Tier Limits & Capacity Assessment

> **Mandatory Load-Test Disclaimer:** **No production clinic capacity (`1`, `10`, or `20` clinics) is claimed or guaranteed without real load-test evidence** against deployed Cloudflare Workers, Durable Objects, and D1. Figures below are analytical estimates (`>= 30%` target safety margin).

### 8.1 Verified Cloudflare Free-Plan Ceilings
- **Cloudflare D1:** `5 GB` total account-wide storage, `500 MB` per-database limit, max `10` databases/account, `5,000,000` rows read/day, `100,000` rows written/day, 7-day Time Travel included.
- **Durable Objects (SQLite):** `5 GB` account-wide storage, `1 GB` per-object storage limit, `100,000` requests/day, `13,000 GB-s/day` duration. Outgoing WS broadcasts and `setWebSocketAutoResponse()` pings cost `0` DO requests; incoming client WS messages meter at `20:1`; hibernated idle connections consume `0 GB-s`.
- **Workers / Pages / KV:** Workers `100,000` req/day; Pages unlimited static requests (`500` builds/month); KV `1,000` writes/day (licence/session state must NOT use per-clinic KV writes); **R2 = unused (`0`)**.

### 8.2 Analytical Capacity Estimate (`~80` patients/day, `5` staff/clinic, WebSocket-first + Edge Cache) `[UNTESTED ASSUMPTION]`

| Metric | `1` Clinic / Day | `10` Clinics / Day | `20` Clinics / Day | Free Ceiling | `20`-Clinic Est. Utilization | Margin (`>= 30%` req.) |
|---|---|---|---|---|---|---|
| **Workers HTTP + WS Upgrades** | `~2,800` | `~28,000` | `~56,000` | `100,000 / day` | `56.0%` | `44.0%` |
| **Durable Object Requests** | `~1,150` | `~11,500` | `~23,000` | `100,000 / day` | `23.0%` | `77.0%` |
| **DO Compute Duration** | `~15 GB-s` | `~150 GB-s` | `~300 GB-s` | `13,000 GB-s / day` | `2.3%` | `97.7%` |
| **D1 Rows Written** *(incl. index write amp.)* | `~1,900` | `~19,000` | `~38,000` | `100,000 / day` | `38.0%` | `62.0%` |
| **D1 Rows Read** *(composite idx + cache)* | `~140,000` | `~1,400,000` | `~2,800,000` | `5,000,000 / day` | `56.0%` | `44.0%` |
| **D1 Storage (1-Year Projected)** | `~17 MB` | `~170 MB` | `~340 MB` | `500 MB / DB` (`5 GB` acct) | `68.0%` of 1 DB (`6.8%` acct) | `32.0%` of 1 DB |
| **DO SQLite Storage (Active-Day)** | `< 5 MB` | `< 50 MB` | `< 100 MB` | `1 GB / DO` (`5 GB` acct) | `< 0.5%` / DO (`2%` acct) | `> 98%` |

**Fail-Closed Behavior Under Overload:** When `do_outbox` backpressure (`MAX_PENDING_OUTBOX`) or Worker quota limits trigger, `ClinicQueueRoom` rejects new mutations before committing (`OUTBOX_BACKPRESSURE_RETRY_LATER` / `HTTP 503`), preventing silent booking confirmations or counter corruption.

---

## 9. Exact List of Created & Modified Files

### Modified Existing Files
- **None (`0` existing files modified).**

### Newly Created Files (All Isolated Under `cloudflare-prototype/` and `docs/cloudflare-phase-2/`)
1. `cloudflare-prototype/package.json`
2. `cloudflare-prototype/wrangler.toml`
3. `cloudflare-prototype/migrations/0001_initial_schema.sql`
4. `cloudflare-prototype/migrations/0002_indexes_and_outbox.sql`
5. `cloudflare-prototype/src/config-guard.js`
6. `cloudflare-prototype/src/booking-rules.js`
7. `cloudflare-prototype/src/clinic-queue-room.js`
8. `cloudflare-prototype/src/d1-outbox-consumer.js`
9. `cloudflare-prototype/tests/helpers/sqlite-harness.js`
10. `cloudflare-prototype/tests/d1-schema.test.js`
11. `cloudflare-prototype/tests/clinic-queue-room.test.js`
12. `cloudflare-prototype/tests/outbox-and-ws.test.js`
13. `cloudflare-prototype/tests/config-guard.test.js`
14. `docs/cloudflare-phase-2/PHASE_2_AUDIT_AND_ARCHITECTURE.md`

---

## 10. Remaining Risks & Unresolved Questions (Before Phase 3)

1. **Legacy Staff/Patient UID Mapping (Phase 3):** Migrated Firestore data carries Google/Firebase UIDs (`ownerUid`, `staffUids`, `doctorUids`, `receptionistUids`, `bookedByUid`). Phase 3 auth migration must preserve historical UID ownership (via `users.uid` + verified email/mobile claim linking) when users transition to non-Google credentials.
2. **Root Web App (`src/`) Alignment (Phase 7):** `src/services/clinicRepository.ts` still contains `buildSeededLocalDb()` and `src/domain/models.ts` lacks `themeId`. Must be cut over cleanly without modifying Phase 2 files first.
3. **Android Background Constraints (Phase 8):** On `targetSdk = 36`, Android `specialUse` Foreground Service + `WorkManager` cannot survive user Force-Stop or device reboot (`BOOT_COMPLETED` restrictions) without user re-open; mandatory UI disclosures remain required.
4. **D1 Backfill & Dual-Write Cutover Order (Phase 4–5):** Live production migration will require read-only Firestore export -> D1 import -> DO hydration verification before routing live traffic, plus real Cloudflare load testing (`wrangler dev` + staging deployment) to validate Free-plan margins empirically.
5. **Edge Media Caching:** Keep `clinic_media` base64 payloads strictly behind immutable/versioned edge `Cache-Control` endpoints so clinic logos/QR reads do not consume daily D1 row-read quotas.
