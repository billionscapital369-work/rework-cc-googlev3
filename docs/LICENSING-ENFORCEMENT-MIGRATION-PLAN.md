# ClinicQueue Licensed Edition — Licence Enforcement Migration Plan

Status: design only; no application code or Firestore rules changed by this document.

Target branch: `clinicqueue-licensed`  
Protected branch: `clinicqueue-free-uncontrolled` (must remain independent)  
Master licence project: `svanam-clinicqueue-control`  
Current verification Worker: `clinicqueue-license-api`

## 1. Current verified state

- The master dashboard stores licence metadata in the master Firestore `licenses` collection.
- Licence records use `clinicName`, `clinicEmail`, `clinicProjectId`, `licenseType` (`TRIAL` or `LIFETIME`), `status` (`ACTIVE`, `PAUSED`, `EXPIRED`), `startsAt`, `expiresAt`, and pause/audit timestamps.
- The Cloudflare Worker has a `POST /verify` endpoint. It queries the master `licenses` collection by `clinicProjectId` using the dedicated `clinicqueue-license-reader` service account and its Cloud Datastore Viewer permission.
- A request for an unknown project ID returned `valid: false, status: NOT_FOUND`. This verifies the Google token exchange and master Firestore read path for that request.
- The existing test licence has placeholder project ID text, so it does not prove a real clinic project can be matched.
- The Worker currently accepts unauthenticated requests and returns permissive CORS headers. Treat it as a prototype, not a protected production API.
- The reader service account is read-only. It must not be reused as a credential for writing clinic data.

## 2. Existing clinic application constraints

The current Android app and patient PWA access each clinic's Firestore directly. The app relies on Firestore transactions, batches, and snapshot listeners. Existing Firestore rules contain role checks, field validation, queue integrity and patient-data protections.

The migration must preserve, at minimum:

- A single daily queue sequence shared by online bookings and receptionist walk-ins.
- Atomic queue-number allocation and duplicate prevention.
- Idempotent retries and reuse of an existing online booking at reception.
- Payment remaining pending until reception verifies the UPI reference.
- Receptionist and doctor queue/session operations.
- Patient privacy, role-based access, audit history and immutable historical records.
- Live updates and sensible offline/error behaviour.

Do not replace transactions with client-side read-then-write logic. Do not loosen or replace existing Firestore rules with public access.

## 3. Security boundary and architecture choices

A client-side call to `/verify` is only a usability gate: a modified APK/PWA can remove it and continue calling Firestore directly wherever clinic rules permit. Firestore rules cannot make a synchronous HTTP call to this Cloudflare Worker.

A genuinely enforced design must make the protected data path depend on a trusted boundary. Candidate designs to evaluate:

### Option A — Authenticated API proxy for protected operations

- Android and PWA authenticate users and send protected operations to an API.
- The API independently verifies identity, clinic membership, role, and current licence before every protected operation.
- The API performs Firestore transactions and writes using a narrowly scoped identity for that clinic.
- Direct client access to the protected collections is denied by clinic Firestore rules after a carefully staged migration.
- Realtime subscriptions, transaction semantics, idempotency, upload/download access and offline behaviour require explicit designs.

This option is closest to strong central enforcement, but requires a substantial rewrite and secure per-clinic database authorisation. The master read-only service account cannot perform clinic writes. Never give the master reader broad access to clinic projects.

### Option B — Clinic-project enforcement integration

- Install a trusted enforcement component in each clinic Firebase project.
- Clinic Firestore rules must rely on a trusted, non-client-modifiable licence state or identity claim.
- The mechanism for securely refreshing and revoking that state must be designed and threat-modelled.
- Do not assume a client-written licence flag, API response cached by the app, or editable Firestore document is an enforcement boundary.

This option may reduce data-path proxying, but its secure provisioning and revocation mechanism is not yet established.

### Option C — Client startup gate only

This is easier, but bypassable. It may be used as a temporary warning or user-experience check only; it must not be represented as tamper-resistant licensing.

## 4. Required design work before implementation

1. Inventory every Android and PWA Firestore read, write, transaction, batch, listener, storage operation and authentication flow.
2. Classify each operation by role and data sensitivity.
3. Map each operation to its existing Firestore rules and required invariants.
4. Decide how API authentication proves the Firebase user identity; never trust a client-supplied UID or role.
5. Design per-clinic credential provisioning, least privilege, rotation and revocation. Avoid a single credential with broad access to all clinic projects.
6. Design atomic queue allocation, duplicate prevention, idempotency keys and retry handling at the trusted boundary.
7. Design realtime updates and patient-facing read access without exposing other patients' records.
8. Add rate limits, request size limits, abuse controls, audit logs, generic public errors and secret-safe diagnostics to the Worker/API.
9. Define behaviour when the licensing service is unavailable. For protected writes, fail closed; preserve locally entered data safely for retry rather than silently losing bookings.
10. Establish a migration and rollback plan that never opens unrestricted Firestore access.

## 5. Validation and release gates

No production migration until all of these pass:

- Unit tests for ACTIVE trial, not-yet-started trial, expired trial, PAUSED, EXPIRED, ACTIVE lifetime, missing/malformed fields, duplicate records and unknown project IDs.
- API authentication tests: missing, malformed, expired and wrong-project identity tokens are rejected.
- Authorisation tests for receptionist, doctor, patient and unauthorised users.
- Firestore rules emulator tests proving direct bypass paths are denied after migration.
- Concurrency tests proving queue numbers remain unique and sequential under simultaneous online and walk-in bookings.
- Retry/idempotency tests for duplicate submissions and network interruptions.
- Regression tests for payments, patient privacy, session finish, historical register and live updates.
- Android and PWA production builds plus staged end-to-end tests against a dedicated test Firebase project.
- Explicit rollback procedure and verification that the free edition has no licensing dependencies.

## 6. Cost and operational constraints

- Keep the master Firebase project on Spark / no-cost. Do not enable Blaze, billing or a trial.
- Do not depend on Firebase Cloud Functions for this design.
- Cloudflare Workers Free quotas and limits must be checked against expected traffic and realtime requirements.
- If the required security boundary cannot be delivered within the free-tier constraints, explain the limitation and present the cost/hosting trade-off before proceeding. Do not silently introduce paid services.

## 7. Current implementation decision

No architecture option is selected yet. The next implementation step is the code-level operation inventory and threat model, followed by a small proof of concept against a dedicated test project. Do not modify production Firestore rules, production clinic data paths, or the free branch as part of this design phase.


## 8. First-pass source inventory (read-only inspection)

Inspected on `clinicqueue-licensed`:

- `app/src/main/java/com/example/MainActivity.kt`: Firebase Auth state controls the signed-in application; the activity constructs a named Firestore database instance and passes it into `ClinicRepository`. Role-specific screens are driven by `ClinicViewModel` state.
- `app/src/main/java/com/example/data/ClinicRepository.kt` (1,167 lines): direct Firestore operations cover active clinic discovery; availability listeners; patient appointment listeners filtered by `bookedByUid`; staff appointment listeners filtered by `staffUids`; audit-log listeners; clinic creation/configuration; booking transactions; appointment state updates; batch updates for chamber/queue transitions; audit writes; availability creation/update/deletion; and retry/error handling.
- `patient-pwa/src/App.tsx` (235 lines): anonymous Firebase Auth is used for patient access; live listeners read active clinics, a selected clinic, date availability and the patient's appointment; booking is a Firestore transaction that reads clinic, idempotency, counter and availability state, optionally reads a prior appointment, then writes the appointment, daily counter and idempotency record. The PWA displays a queue number before payment and marks payment pending.
- `firestore.rules` (511 lines): default deny is present. Helper functions enforce signed-in identity, clinic membership/roles, field validation and timestamp checks. Active clinic documents are readable/listable to signed-in users; appointment, availability, counter, idempotency and audit access is governed by collection-specific rules later in the file. The rules also validate 10-digit Indian mobile numbers, queue bounds, appointment/payment states and audit actor identity.

### Consequences for the API design

- The Android repository is the main migration seam: preserve its public method contracts and move the underlying data operations behind an interface/API adapter in small groups.
- Realtime observation is a first-class requirement. A request/response-only Worker endpoint is not a replacement for Firestore snapshot listeners; the design must choose a secure realtime transport or retain a separately justified, tightly scoped read channel.
- The PWA's anonymous-auth flow must be examined separately from Android's signed-in staff flow. The server must not treat a client-provided clinic ID, UID, role, booking reference or patient identity as proof of authorisation.
- Queue allocation must remain one atomic server-side transaction. The API must preserve the existing idempotency keys and duplicate/reuse semantics, not generate a second number on retry.
- The initial scan is not yet a complete endpoint-by-endpoint mapping. Before coding, inspect every repository method and the remaining collection-specific rule blocks (including Storage use, if any), then produce a role × operation × collection matrix.


## 9. Operation × role × collection matrix (source-derived)

This is a first-pass map from the Android repository, patient PWA and current Firestore rules. It is a design inventory, not a replacement for emulator tests.

| Operation | Current client / identity | Collections and data | Current rule boundary / migration requirement |
|---|---|---|---|
| Discover active clinics | Android signed-in user; PWA anonymous Firebase user | `clinics` list; clinic profile/config | Any signed-in user can list active clinics under current rules. Keep only the public clinic fields needed for discovery; do not return staff/private configuration wholesale. |
| Read clinic live status | PWA anonymous user; Android staff | `clinics/{clinicId}` document | Signed-in read when active, owner, staff or admin. Patient-facing API response should be a deliberate public projection, not the full clinic document. |
| Read availability | Android staff/patient; PWA anonymous user | `clinics/{id}/availability/{date}` | Current read rule permits any signed-in user. Separate public date/status/return-date data from staff-only notes if notes are not intended for patients. |
| Read own appointments | Android signed-in patient | `appointments` filtered by `bookedByUid` | Owner-only read. API must derive UID from verified token, never accept caller-supplied UID as authority. |
| Read staff queue | Android doctor/receptionist/staff | `appointments` filtered by `staffUids` | Staff membership required by rules. Server must independently load clinic membership and role. |
| Read audit history | Android staff | `auditLogs` filtered by `staffUids` | Staff/admin only; do not expose to patient PWA. |
| Register clinic / update settings | Android clinic owner; admin where allowed | `clinics` | Create binds owner to auth UID. Updates are limited to owner/admin config fields or doctor live-session fields. Preserve these separate permissions. |
| Online booking | Android patient and PWA anonymous patient | `appointments`, `queueCounters`, `idempotency`, `availability`, `clinics`, `auditLogs` | Atomic transaction binds appointment, counter and idempotency record. Online patient cannot self-verify payment, bypass capacity or claim staff overrides. Server must keep the entire transaction atomic. |
| Walk-in booking | Android receptionist | Same queue collections as online booking | Requires receptionist/owner/admin; shares the same daily counter. Capacity override must remain explicit and audited. |
| Mark UPI intent initiated | Patient who booked | `appointments/{id}` | Only own non-final booking; PENDING → INITIATED, payment method UPI. Never marks payment verified. |
| Cancel own booking | Patient who booked | `appointments/{id}` | Only own WAITING booking; preserve historical document, no deletion. |
| Verify arrival/payment | Receptionist | `appointments/{id}`, `auditLogs` | Receptionist-only reconciliation; keep queue state and payment state distinct; payment verification must be a separate authorised action. |
| Start/complete consultation; session state | Doctor / authorised clinic role | `appointments`, clinic live pointer/status, `auditLogs` | Must remain atomic across appointment lifecycle and clinic current-queue pointer; enforce doctor vs receptionist capabilities. |
| Mark absent / return / emergency priority | Doctor and permitted staff actions | `appointments`, `auditLogs` | Preserve role restrictions, status transition rules and audit entries. |
| Update doctor location | Doctor/owner | Clinic document, `auditLogs` | Keep restricted to doctor/owner and only the allowed live-status fields. |
| Save/reset availability range | Doctor/owner | `availability`, `auditLogs` | Batch writes and audit must succeed together; no public unauthorised edits. |

### Identity and role split

- **Patient PWA:** the inspected PWA establishes a Firebase anonymous session. That UID can identify a session and own its booking, but it is not proof of a verified real-world patient identity. Do not treat anonymous auth as staff identity or grant staff operations to it. A future API should issue a narrow patient-session capability, bound to clinic + booking/session, with strict rate limits and minimal read scope.
- **Android staff:** the Android app uses Firebase Auth and repository methods check the current UID. Server authorisation must verify the Firebase ID token, then load owner/staff/doctor/receptionist membership from the clinic's trusted membership data. Do not trust role strings sent by the APK.
- **Platform admin:** the current rules contain a bootstrap admin email check and an `admins/{uid}` lookup. Do not blindly port the bootstrap email rule into an API. Establish the authoritative platform-admin identity and keep it separate from clinic roles.

### Key implementation risk: realtime and direct access

The existing UI relies on Firestore snapshot listeners for clinic status, availability, patient bookings, staff queue and audit logs. Cloudflare Workers request/response endpoints do not automatically replace these listeners. Also, while direct Firestore rules remain permissive for the app's current client paths, a client-side call to the licence endpoint can be removed. Therefore the cutover must be staged: introduce API-backed operations and a secure realtime approach, validate parity, then deny direct access to the protected collections in the licensed clinic project. Never make that rule change before the replacement reads/writes and rollback path are tested.

### Practical recommendation at this stage

Do not build a broad generic Firestore proxy. First prototype only two vertical slices in a non-production Firebase project: (1) patient online booking with atomic counter + idempotency, and (2) receptionist walk-in using the same counter. These are the highest-risk invariants and prove whether the chosen server can securely access a clinic database without handing it a reusable, broad service-account key. Separately prototype one realtime staff queue feed and one narrow public patient feed. If secure per-clinic authorisation and realtime cannot be achieved on the free tier, stop and present the trade-off before implementation.


## 10. Hosting and trust-boundary evaluation (official documentation checked 13 Dec 2026)

### Cloudflare Workers Free capacity

Cloudflare currently documents the Workers Free plan as 100,000 requests/day, 10 ms CPU per HTTP request, 128 MB memory, 50 external subrequests per invocation, and six simultaneous outgoing connections per request. Network wait time does not count toward CPU time, but JWT verification, JSON processing and transaction orchestration do. These limits may be adequate for a small API proof of concept, but they do not establish that the complete app (especially realtime feeds) will fit. Measure actual requests per booking, listener/reconnect behaviour, CPU and concurrency before committing to this platform. Source: Cloudflare Workers limits, https://developers.cloudflare.com/workers/platform/limits/ .

### Firebase REST authentication distinction

Firestore REST accepts Firebase Authentication ID tokens and Google OAuth access tokens. A Firebase ID token causes Firestore Security Rules to be evaluated. A service-account OAuth token uses IAM and bypasses Firestore Security Rules. Therefore:

- A Worker forwarding a patient's/staff member's Firebase ID token does not bypass existing rules and cannot by itself enforce a master licence if the client can continue calling Firestore directly.
- A Worker using a clinic project's service-account token can perform privileged operations outside Firestore rules. That is powerful, but it creates a high-impact credential for that clinic's patient data and requires careful least-privilege IAM, isolation, rotation, audit and owner consent.
- The master project's read-only licence-reader credential is not a clinic-data credential and must never be granted access to clinic projects.

Source: Firebase Use the Cloud Firestore REST API, https://firebase.google.com/docs/firestore/use-rest-api .

### Custom claims option

Firebase documents custom claims as a server-set access-control mechanism enforced by Security Rules. Claims must be set from a privileged server environment using the Admin SDK; they are not safely set by the client. This could support a clinic-project integration where each clinic explicitly authorises a provisioning service to manage a narrow licence claim. However, it requires privileged access to each clinic's Firebase Authentication project, a reliable claim refresh/revocation strategy, and a documented onboarding/credential-rotation process. Existing ID tokens may retain old claims until refreshed/expired, so claims alone are not instantaneous revocation. A clinic project owner can also change their own rules; licensing can deter normal app use but cannot technically prevent an owner who controls their Firebase project from modifying their own infrastructure.

Source: Firebase custom claims, https://firebase.google.com/docs/auth/admin/custom-claims .

### Decision comparison

| Approach | Enforces licence against a modified app? | Cost / effort | Decision |
|---|---|---|---|
| Client calls public `/verify` then connects directly to Firestore | No. Client can remove the check. | Low | Keep only as a UX/status check; never call it secure enforcement. |
| Worker forwards Firebase ID tokens to Firestore | Not by itself. Existing Firestore rules still decide access, and direct access remains possible unless rules are changed. | Low–medium | Useful as a migration transport, not the licensing boundary. |
| Worker uses one service account per clinic and proxies all protected operations | Potentially, if direct client access is denied and every path is proxied. | High operational/security burden; credentials grant privileged clinic data access; realtime and file handling are substantial. | Do not implement until owner-consented credential model, IAM isolation and security review are proven. |
| Clinic-authorised custom-claim provisioning + rules enforcement | Yes for normal client paths after rules require the claim; not against a clinic project owner who changes rules. Revocation can be delayed by token lifetime. | Medium–high; per-clinic privileged provisioning required. | Most promising incremental design to prototype, subject to proving safe onboarding and token refresh/revocation. |
| Move all clinic data to a centrally managed backend | Yes, if clients have no direct access to privileged storage. | Very high migration and ongoing operating cost; changes data ownership and realtime architecture. | Not selected under the current no-cost constraint. |

### Recommendation / gate

Do not start the full API rewrite yet. The lowest-risk next proof is a non-production custom-claim integration experiment: use a dedicated test Firebase project (not the live clinic project), provision one test user claim from a trusted server, enforce a test Firestore rule using that claim, verify direct client access is denied when the claim is absent/paused, and measure how quickly a forced token refresh applies a revoked claim. Separately test whether the clinic owner is willing and able to grant the minimum required project-level access during onboarding. No new licence record is required for this technical experiment.

If a clinic will not authorise a trusted component in its Firebase project, and we do not migrate its data behind our own backend, a strong central licence lock over that clinic's self-controlled Firestore project is not technically enforceable. In that case we should be transparent and offer only a best-effort app gate, not promise unbreakable control.



## 11. Production-rules claim audit — 13 Dec 2026

A direct source check was performed against the current `firestore.rules` on `clinicqueue-licensed` after the isolated claims emulator suite passed.

### Verified result

- The production rules file contains **zero** references to `clinicqueue_license` or `clinicqueue_project`.
- The rules continue to authorise access through the existing signed-in, clinic-owner, staff, doctor, receptionist and admin checks.
- The isolated `licensing-poc/firestore-claims.test.js` suite tests a separate sample ruleset under the emulator. Its passing result does **not** establish that production clinic collections require a licence claim.
- The Android repository and patient PWA still use direct Firestore operations. The patient PWA still creates anonymous Firebase Auth sessions.
- Consequently, the current licensed APK/PWA cannot honestly be described as licence-enforced. The Worker verification endpoint is not on the Firestore data path.

### Required implementation sequence

1. Keep production `firestore.rules` unchanged until a dedicated non-production Firebase project and test identities are confirmed.
2. Extend the emulator POC so it imports the actual production rules file and tests representative production paths. Add test-only claim conditions in a separate candidate rules file; do not silently change production authorisation.
3. Prove a trusted Admin SDK provisioning path using test-only credentials and identities. Test missing, ACTIVE, PAUSED, EXPIRED, wrong-project and refreshed-token cases.
4. Measure claim revocation delay, including an already-issued token and an explicit forced refresh. Document the residual token-validity window.
5. Map every Android and PWA operation to the candidate rules and run the full existing rules suite against those candidate rules. Patient anonymous access must be deliberately designed rather than accidentally treated as licensed staff access.
6. Only after the candidate rules, application flows, queue concurrency/idempotency, payment separation, role access, privacy and rollback tests pass should a clinic owner approve a staged non-production integration.
7. Production cutover requires explicit clinic-owner approval, a tested rollback, and a separately reviewed deployment. No production rules or live clinic data were changed by this audit.

### Release status

| Deliverable | Verified status |
|---|---|
| Master licence lookup prototype | Exists; not a protected production API |
| Isolated custom-claims rules test | Passed in CI |
| Production rules require licence claims | **No** |
| Trusted claim provisioning/revocation | Not implemented or verified |
| Android direct Firestore path migrated | No |
| Patient PWA direct Firestore path migrated | No |
| Licensed release APK/PWA | Not release-ready |
| Free edition licensing independence | Preserved; no licence claim enforcement added |

This section supersedes any interpretation that a passing isolated claims test means production licensing enforcement is complete.
