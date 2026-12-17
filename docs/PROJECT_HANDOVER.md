# ClinicQueue — Project Handover & Development Memory

Last updated: 2026-12-12
Repository: ezygames1234-cyber/ggogle-studio--DOCT-APP
Android package: com.aistudio.clinicqueue.mvrkpx
Current clinic Firebase project: gen-lang-client-0473210133
Current patient PWA: https://gen-lang-client-0473210133.web.app

This is the durable project handover. Update it whenever architecture, product decisions, Firebase configuration, workflows or release status changes. Never commit passwords, private keys, service-account JSON, API secrets or keystore contents.

## 1. Product and branch strategy

ClinicQueue has an Android app for clinic owner/admin, doctor and receptionist, plus a patient-facing PWA. Firebase Authentication and Firestore store clinic-specific data.

Two product editions are planned:
- clinicqueue-free-uncontrolled: free edition without trial expiry, licence suspension, licence registration dependency or master-controller enforcement.
- clinicqueue-licensed: commercial edition integrated with Svanamsofts master licensing, trials and lifetime licences.
- firebase-complete-system: existing reference/integration branch. Preserve it while both editions are developed and validated.

The two new branches were created from baseline commit 93ce599bb69c54f2076ddd8adc1b69b21c2c1386 (developer footer across Android screens). Branch creation is complete, but actual licensing code and separate edition-specific APK/PWA release pipelines are NOT implemented yet. Do not describe either branch as a finished or independently released product until CI, APK artifacts, PWA builds, Firebase targets and device checks are verified.

Keep product-specific changes isolated. Shared bug fixes may be carefully merged/cherry-picked into both branches after tests. Never merge licence enforcement into the free branch.

## 2. Confirmed business and licensing decisions

Master controller identity: billionscapital369@gmail.com.
The master controller uses its own separate Firebase project, separate from each clinic's Firebase project. Master Firebase project: Svanam-ClinicQueue-Control; project ID `svanam-clinicqueue-control`; project number `905646797310`; billing plan Spark (no-cost). Web app nickname: `ClinicQueue-License-Admin`; Firebase web SDK configuration has been supplied by the owner. Firebase Hosting was selected during app registration; deployment is not yet verified. Master Firebase setup progress (2026-12-13): Cloud Firestore `(default)` was created in `asia-south1` (Mumbai). Firebase Authentication Email/Password provider is enabled. The master administrator user was created for `billionscapital369@gmail.com`; its Firebase Auth UID is `1ucCKq9OgoY9Ue0g7m9rcnf4E1W2`. Firestore rules were published to allow read/write only for that exact authenticated UID under `/licenses/{licenseId}` and `/adminConfig/{documentId}`, with all other paths denied. These rules are a starting database access boundary, not a clinic licence-verification service. Hosting site `svanam-clinicqueue-control` was selected during web-app registration; deployment remains unverified. The dashboard is not yet built. The master project stores licence metadata only; it must not store patient medical records, patient names, mobile numbers, appointments or payment history. Firestore rules currently restrict `/licenses` and `/adminConfig` to the master administrator UID; verify rules with the Firestore emulator before relying on them in production.

Each clinic uses its own Google account/Firebase project. One Firebase project is intended for one clinic.

Planned licence classes:
1. Trial: developer controls duration and can extend, pause, resume, expire or disable.
2. Lifetime: one-time payment; no trial expiry and no routine remote suspension. Permanently tied to the clinic's originally registered Firebase Project ID.
3. Subscription/enterprise: optional future class with renewals and licence management.

Lifetime rules:
- Permanent licence ID bound to original Firebase Project ID.
- Reinstalling on the same clinic project and changing phones remain allowed.
- No transfer to another Firebase project.
- If a clinic accidentally deletes its Firebase project, provide manual ownership-verification/recovery; do not automatically permit transfer.
- Lifetime means no trial expiry or routine licence lockout, not transferability or ownership of the software.
- No technical method guarantees that a determined person cannot copy or modify an APK. Signing, obfuscation and server verification only raise the barrier.

Never embed a master secret, private key, service-account credential or privileged Firebase credential in APK/PWA source. Client-side checks alone are not secure enforcement. Strong licensing requires a trusted backend/signature verification component. Spark can support Firebase Authentication, Firestore and Hosting, but it does not provide deployable Cloud Functions. A browser/mobile client reading a public licence-status document is not tamper-resistant enforcement. Before coding clinic-side enforcement, evaluate a genuinely trusted verification path that stays within the free plan; do not promise strong protection or enable Blaze billing/paid Google Cloud services without explicit approval.

## 3. Clinic Firebase and data isolation

Current clinic Firebase project ID: gen-lang-client-0473210133
Project number: 957626701621
Firestore database ID: ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f
Functions region configured: asia-south1
Hosting URL: https://gen-lang-client-0473210133.web.app

Clinic data stays in its own Firebase. Master licensing must not introduce cross-clinic patient-data access.

Cloud Functions deployment was attempted and failed because Cloud Build API enablement required permissions/billing configuration. Do not assume Functions are deployed. Booking clients were changed to use Firestore transactions directly. Avoid requiring paid Google Cloud services.

A GitHub Actions secret named FIREBASE_SERVICE_ACCOUNT was previously confirmed to exist. Never request or expose its value. Current Hosting workflow targets the project above.

## 4. Queue and booking requirements — preserve these

- One shared daily queue sequence across patient PWA online bookings and receptionist walk-ins: Q-1, Q-2, Q-3.
- Queue counters are date-specific Firestore documents; a new date naturally has a fresh counter. Clearing the doctor's chamber pointer is not the same as deleting/resetting the date counter.
- Patient PWA issues the queue number immediately; payment remains pending until reception manually verifies the UPI transaction reference.
- Opening GPay/PhonePe/UPI intent or displaying a QR is NOT proof of payment.
- At the clinic, reception confirms the same online queue number and collects any remaining amount. Never issue a second number for the same booking.
- Receptionist walk-in matching an existing online booking (date plus normalized patient identity) reuses that booking/token.
- Repeated confirmation taps must be idempotent.
- Same normalized patient name + 10-digit mobile + appointment date must not create duplicate queue numbers. Different family members sharing a mobile may book separately when names differ.
- Mobile input accepts exactly 10 digits, validates Indian mobile format beginning 6-9, strips non-digits and caps at 10.
- No fake waiting timers.
- Do not weaken patient PII privacy or permit arbitrary public reads.

## 5. Clinic selection and daily workflow

- Intended deployment is one Firebase project/account per clinic.
- Patient PWA auto-selects only when exactly one active clinic is found.
- If no active clinic exists, show a registration/inactive message.
- If multiple active clinics are found, pause booking and show a warning; never silently choose one.
- Server-side prevention of multiple clinic registrations in one project is not yet proven/enforced.
- Completed/cancelled appointments are excluded from active queue but remain in Daily Register/history.
- Firestore rules prohibit deleting historical appointment records.
- Finish Session resets the current chamber pointer/current queue display; it does not delete appointments or erase date-specific queue counter history.
- Future appointments and future doctor availability must remain unaffected by daily close/finish actions.

## 6. Existing features and important commits

- 010de8a5b77475d3a57a6ff903c0a2060badd470: patient queue number issued before payment; payment pending until manual verification.
- e18d670455f6cce8ba3dacab0e95babc263e4660: PWA direct Firestore transaction booking.
- 5afca00e94a2bbba90df124b1978fb225e5c0d47: PWA idempotent booking reference reuse.
- 84cc0002f96c31dfb7c69ccfcec252754ecbc9c12: Firestore rules state after removing temporary date-helper attempt.
- fbddac90faf72f1ffb9e2d08cb838112737e9481: Android direct Firestore transaction booking for online and walk-in.
- 27cd16b8b5bdb9df9e1c521b8766a0d910dfd16f, fccdfea5f2d1580c5677dba6c30d2ad3e42d03bd, ed01b028de1148280ac4247c11cb905d4af54941: admin PWA QR/share/print feature using local ZXing.
- 9ca0db6cc2f2a8f9fbeb5aa5347ac1605505a2d6: exact 10-digit mobile validation and normalized duplicate key.
- a5448e73249babd163e3b2f02e136f9f0ace0faf: patient PWA auto-selects exactly one active clinic and pauses for multiple.
- e14eba190c1b57ae02d8e2d06f4b5cc88b39e4f8 and 0604e37956531e37d2a496f83b4e8d2f8a297824: patient PWA developer credit footer and styling.
- 93ce599bb69c54f2076ddd8adc1b69b21c2c1386: Android developer credit across authenticated role screens.

Developer footer: “Developer: www.svanamsofts.com — Vijayapura”, linked to https://www.svanamsofts.com, shown in Android and patient PWA.
Admin PWA QR/share/print card uses https://gen-lang-client-0473210133.web.app and local QR generation.

## 7. Known risks and unverified items

- Firestore emulator security-rule tests were skipped in some recent CI runs. Never claim rules fully verified until the emulator suite passes.
- Direct client Firestore transactions require matching strict Firestore rules. Review appointments, queueCounters and idempotency permissions carefully.
- Cloud Functions are not deployed. Deployment reported Cloud Build API permission/enablement requirement.
- Check PWA dailyCapacity handling: a Number(dailyCapacity || 0) check may block all bookings if capacity is unset/zero.
- Test Android/PWA idempotency key parity, especially normalization and hash construction.
- Review receptionist walk-in authorization for intended owner/receptionist/doctor roles.
- Multiple-clinic registration is not server-side prevented; PWA pauses if it sees more than one active clinic.
- Do not claim deployment or APK availability based solely on commits. Verify exact workflow run and artifact.
- Current CI includes Android compile/unit tests, PWA build and Functions unit tests; Firestore emulator tests are conditional and may be skipped.
- Latest reference-branch CI for commit 93ce599bb69c54f2076ddd8adc1b69b21c2c1386 completed successfully (run 43, ID 48955076329). This is CI evidence only, not live deployment or device acceptance.

## 8. Build and release information

Android package: com.aistudio.clinicqueue.mvrkpx
Permanent release signing keystore is stored locally by owner at C:\Users\Administrator\clinicqueue-final.keystore; alias clinicqueue. Never commit keystore or passwords.
Registered signing SHA-1: 208e4407ca57e28b1333cee42f98c8af31185505
Registered signing SHA-256: 8dfe50a49f666ff4f7140ffe79089ddb50d902e3cfab6fe09b1d26d34d20255a

### Persistent CI Debug Signing Configuration (Required for Debug APKs & Google Sign-In)

All Android debug CI workflows (`.github/workflows/clinicqueue-ci.yml`, `.github/workflows/clinicqueue-debug-apk.yml`, and `.github/workflows/clinicqueue-production.yml`) restore a **dedicated persistent debug keystore** rather than generating ephemeral keys. Never reuse the licensed production release keystore (`LICENSED_RELEASE_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_BASE64`) for debug builds, and never commit keystores or passwords.

**Required GitHub Actions Repository Secrets:**
- `ANDROID_DEBUG_KEYSTORE_BASE64` — Base64-encoded contents of your dedicated persistent debug keystore (`.keystore` / `.jks`).
- `ANDROID_DEBUG_KEYSTORE_PASSWORD` — Keystore password for the persistent debug keystore.
- `ANDROID_DEBUG_KEY_ALIAS` — Key alias inside the persistent debug keystore (e.g., `androiddebugkey`).
- `ANDROID_DEBUG_KEY_PASSWORD` — Private key password for `ANDROID_DEBUG_KEY_ALIAS`.

If any of these four secrets is missing, the Android debug CI workflows fail closed with an explicit error (no random fallback keystore is generated).

**Setup & Firebase SHA-1 Registration Steps:**
1. Create (or reuse an existing dedicated) debug keystore locally (do **not** commit the file):
   ```powershell
   keytool -genkeypair -v -keystore clinicqueue-ci-debug.keystore -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=ClinicQueue CI Debug,O=Android,C=US"
   ```
2. Print the certificate fingerprints from that persistent debug keystore:
   ```powershell
   keytool -list -v -keystore clinicqueue-ci-debug.keystore -alias androiddebugkey
   ```
3. Register the printed **SHA-1** (and optionally **SHA-256**) in **Firebase Console** → project `gen-lang-client-0473210133` → **Project Settings** → Android app `com.aistudio.clinicqueue.mvrkpx` → **Add fingerprint**.
4. Download the updated `google-services.json` from Firebase Console and base64-encode both files into GitHub Actions Secrets (`GOOGLE_SERVICES_JSON_BASE64` and `ANDROID_DEBUG_KEYSTORE_BASE64`) along with `ANDROID_DEBUG_KEYSTORE_PASSWORD`, `ANDROID_DEBUG_KEY_ALIAS`, and `ANDROID_DEBUG_KEY_PASSWORD`:
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("clinicqueue-ci-debug.keystore")) | Set-Clipboard
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("google-services.json")) | Set-Clipboard
   ```
5. Re-run `ClinicQueue Debug APK` / `ClinicQueue CI`, install the signed APK on a test device, and verify Google Sign-In end-to-end before marking Google Sign-In resolved.

Owner's Windows ADB path: C:\Users\Administrator\Downloads\platform-tools
PowerShell install:
    cd C:\Users\Administrator\Downloads\platform-tools
    .\adb.exe devices
    .\adb.exe install -r "C:\Users\Administrator\Desktop\app-debug.apk"

CI workflow: .github/workflows/clinicqueue-ci.yml
PWA Hosting workflow: .github/workflows/firebase-hosting-deploy.yml
Functions workflow: .github/workflows/firebase-functions-deploy.yml (deployment blocked; do not rely on it).

Hosting deployment is explicitly triggered only from firebase-complete-system; CI triggers on main and firebase-complete-system. New edition branches need deliberate workflow changes and separate Firebase projects/Hosting sites before deployment. Never allow either new branch to deploy accidentally to the existing clinic's live Firebase project.

## 9. Required implementation sequence

1. Keep clinicqueue-free-uncontrolled free of licensing gates; add regression checks against licence dependencies.
2. Integrate Svanamsofts master licensing only into clinicqueue-licensed.
3. Design the master licence data model and trusted verification approach. Master administrator account: `billionscapital369@gmail.com`. Never put passwords, service-account private keys or privileged credentials in Git.
4. Bind licence immutably to clinic Firebase Project ID and permanent licence ID.
5. Implement trial, extension, pause, resume, expiry, lifetime activation and audited admin actions.
6. Lifetime licence stays tied to original Firebase Project ID; phone reinstall on same project is allowed; no project transfer.
7. Licence expiry/pause must not delete patient, appointment, queue or payment records. Define safe history access and clinic-facing status.
8. Separate APK application IDs/build flavors, signing/release channels and PWA deployment targets so editions cannot overwrite each other.
9. Add separate GitHub Actions builds/artifacts. Keep production deployment manual/explicit until each Firebase target is confirmed.
10. Run tests once per relevant change; do not duplicate successful CI suites. Run Firestore emulator tests whenever rules change.
11. Verify APK artifacts, PWA URLs, deployment targets and real-device behaviour before declaring either edition released.

## 10. Working preferences and release discipline

- Make direct repository changes when asked; user expects commits and workflow verification.
- Do not rerun the same tests without a code fix or environment failure.
- Do not claim APK installed, Hosting deployed, rules validated or licence controls live without evidence.
- Avoid paid Google Cloud services; do not request Blaze billing without explicit approval.
- Preserve current UPI flow and queue semantics.
- Give exact PowerShell paths for local ADB.
- User wants two separate editions and detailed Git-based handover memory for future sessions.

## 11. Branch creation status

clinicqueue-free-uncontrolled and clinicqueue-licensed were created from baseline 93ce599bb69c54f2076ddd8adc1b69b21c2c1386. At creation, both contain the same application code as the reference branch. Their behaviour is not yet separated; licensing integration and edition-specific release workflows remain future work.


## 9. Master dashboard implementation — 2026-12-13

An isolated React/Vite administrator dashboard now exists in `master-dashboard/` on `clinicqueue-licensed`. It is not part of `patient-pwa/`, does not reuse the clinic Firebase app initialisation, and does not change the root `.firebaserc`, `firebase.json`, Android `google-services.json`, clinic app code or patient PWA.

Dashboard capabilities implemented:
- Email/password sign-in against the separate master Firebase project.
- Client-side UID check against the configured master administrator UID; Firestore rules remain the actual database access boundary.
- Create trial licences with a selected duration, and lifetime licences.
- Store clinic name, clinic email and exact Firebase Project ID with licence metadata.
- Pause and resume trials; resuming extends the expiry by the paused duration.
- Manually expire trials; lifetime records have no pause/expire controls.
- Search and list licences.

Dashboard environment values are documented in `master-dashboard/.env.example`. Use only the Firebase Web App client configuration values and master admin UID. Never place service-account JSON, private keys or admin credentials in this dashboard. Firebase Web API configuration is a public client identifier, not an access-control secret.

A separate workflow `.github/workflows/master-dashboard-ci.yml` builds and typechecks the dashboard on changes to this directory. Initial run ID 49012127073 was queued/in progress at handover; check its final conclusion before claiming a passing build.

Not yet completed:
- Dashboard CI final result has not yet been confirmed.
- No master dashboard Hosting deployment has been made or verified. Do not use the existing root Firebase Hosting workflow: it deploys the clinic patient PWA to `gen-lang-client-0473210133`.
- No separate Hosting config/target or master deployment credentials have been created.
- No clinic-side licence verifier has been integrated.
- The current dashboard is an administrator CRUD interface, not a tamper-resistant licence enforcement service. A client APK/PWA cannot safely enforce a licence using an editable Firestore document alone. Investigate a trusted verification/signature design that stays within Spark before implementing clinic-side gates; do not enable Blaze or paid Google Cloud services without explicit owner approval.
- Expiry is stored as a timestamp and can be manually expired from the dashboard; automatic expiry enforcement/processing is not yet implemented.
- Firestore emulator tests for the master project's exact rules have not yet been added or run.

Dashboard schema currently written to `/licenses/{autoId}`:
`clinicName`, `clinicEmail`, `clinicProjectId`, `licenseType` (`TRIAL` or `LIFETIME`), `status` (`ACTIVE`, `PAUSED`, `EXPIRED`), `startsAt`, `expiresAt` (null for lifetime), `pausedAt`, `createdAt`, `updatedAt`.
Lifetime project binding is recorded by the dashboard but clinic-side enforcement of that binding is not implemented yet.


### Master dashboard Hosting preparation (2026-12-13 follow-up)

A separate Hosting configuration is present at `master-dashboard/firebase.json`, explicitly targeting the master site `svanam-clinicqueue-control` and output directory `dist`. The separate workflow `.github/workflows/master-dashboard-deploy.yml` is manual-only to prevent accidental deployment before credentials are configured. It builds from `master-dashboard/` and deploys only that entry point to the master project; it does not use the root clinic Hosting configuration.

Before running this deployment workflow, configure these GitHub Actions repository secrets:
- `MASTER_FIREBASE_API_KEY`: master Firebase Web App API key (public client config value; secret storage is used for build configuration convenience, not as a security boundary).
- `MASTER_FIREBASE_APP_ID`: master Firebase Web App appId.
- `MASTER_FIREBASE_SERVICE_ACCOUNT`: service-account JSON for the master project only, with the minimum Firebase Hosting deployment permissions required. Never reuse the clinic project's `FIREBASE_SERVICE_ACCOUNT` secret. Never paste the JSON into chat, source files or commits.

The dashboard is not yet deployed. Do not run the manual deployment until the master-project credential secret is configured and verified. The current Firebase Spark plan remains unchanged; do not enable Blaze or paid services. Deployment workflow requires review of the resulting run and live site before declaring success.
