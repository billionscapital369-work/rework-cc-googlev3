# ClinicQueue Licensed — Project Memory and Operating Record

Last updated: 14 December 2026  
Repository: `ezygames1234-cyber/ggogle-studio--DOCT-APP`  
Authoritative working branch: `clinicqueue-licensed`

> This file is the durable project handover for future development sessions. Keep it current when implementation, deployment, test status, or approved scope changes. It is documentation only; it does not replace source code, deployment records, or the live Master Licence Control record.

## 1. Non-negotiable scope and safety rules

1. Work only on Git branch `clinicqueue-licensed`.
2. Do not access, modify, rebuild, test, or deploy the Free edition.
3. Do not use the `main` branch proof-of-concept as the Licensed production backend.
4. Never deploy Cloudflare Workers, change production Firebase rules/data, alter billing, or deploy the production PWA without explicit user approval for that action.
5. The user has approved Licensed Firestore rules, Licensed Clinic API Worker, and Patient PWA deployment in principle. This does not mean every deployment has been performed or that every later deployment is automatically approved.
6. The Master Licence Worker deployment was performed by the user through the Cloudflare dashboard after the user supplied corrected code. Do not claim that ChatGPT deployed it.
7. Never hardcode licence expiry dates, trial lengths, clinic identity, or licence status into the Android app, PWA, or Clinic API. Read the live record from Master Licence Control.
8. Never commit secrets, private keys, service-account JSON, access tokens, signing keys, passwords, or private credentials. Use GitHub/Cloudflare/Firebase secret stores. If a credential is exposed, rotate it.
9. Do not claim a feature or deployment is verified until the relevant live test or deployment record confirms it.
10. Preserve existing production data and clinic configuration. Do not use destructive migrations or broad rule changes without explicit approval.

## 2. Product and release definition

ClinicQueue Licensed consists of:
- Android clinic application / signed Licensed APK.
- Patient-facing PWA hosted on Firebase Hosting.
- Licensed Clinic API Cloudflare Worker.
- Licensed clinic Firebase project and Firestore database.
- Separate Master Licence Controller dashboard, Firebase project, and API Worker.

The Master Licence Controller is the authority for clinic licence status and expiry. The Licensed app must consume that authority dynamically.

## 3. Account and service map

### A. Licensed clinic environment

- Google/Firebase login shown in console: `ezygames1234@gmail.com`
- Firebase project ID: `gen-lang-client-0473210133`
- Firebase project name: `Default Gemini Project`
- Firebase project number: `957626701621`
- Android application ID: `com.aistudio.clinicqueue.mvrkpx`
- Firebase web app: `ClinicQueue Patient PWA`
- Cloudflare account label: `ezygames1234`
- Clinic API Worker: `clinicqueue-licensed-clinic-api`
- Worker URL: https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev
- GitHub repository: `ezygames1234-cyber/ggogle-studio--DOCT-APP`
- Only development branch: `clinicqueue-licensed`

### B. Master Licence Controller environment

- Google/Firebase login shown in console: `billionscapital369@gmail.com`
- Firebase project ID: `svanam-clinicqueue-control`
- Firebase project name: `Svanam-ClinicQueue-Control`
- Firebase project number: `905646797310`
- Firebase web app: `ClinicQueue-License-Admin`
- Firebase Hosting site: `svanam-clinicqueue-control`
- Cloudflare account label: `billionscapital369`
- Master API Worker: `clinicqueue-license-api`
- Worker URL: https://clinicqueue-license-api.billionscapital369.workers.dev

Account labels and Worker subdomains identify the Cloudflare accounts; they are not proof of the corresponding login email. The emails above were observed in the Firebase console screenshots.

## 4. Architecture and request flow

1. Master Licence Control stores each clinic's authoritative record in the Firestore `licenses` collection in project `svanam-clinicqueue-control`.
2. Master Worker `clinicqueue-license-api` looks up the record using the clinic's `clinicProjectId`, validates status and start/expiry dates, and returns the current licence result.
3. Licensed Clinic API Worker `clinicqueue-licensed-clinic-api` calls the Master Worker using the Licensed Firebase project ID.
4. Licensed Clinic API endpoint `/v1/session` returns the session details, including `licenseType`, `expiresAt`, and `customToken`.
5. Android parses `expiresAt`, displays the expiry date in the Admin area, and shows a main-screen reminder only when 15 days or fewer remain. The reminder is intended to appear daily while the app is used.
6. Patient PWA reads the clinic's saved UPI QR image and displays it to patients. It must use the clinic-uploaded image; never display a fabricated placeholder QR.

### Important Clinic API configuration (non-secret identifiers)

In `clinic-api/wrangler.toml` the known configuration is:
- `CLINIC_PROJECT_ID = "gen-lang-client-0473210133"`
- `FIRESTORE_DATABASE_ID = "ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f"`
- `MASTER_LICENSE_API_URL = "https://clinicqueue-license-api.billionscapital369.workers.dev"`
- `ALLOWED_PWA_ORIGIN = "https://gen-lang-client-0473210133.web.app"`

Do not put service-account JSON or other secrets in this file.

## 5. Master licence data and expiry rules

Known Master dashboard record shown by the user:
- Clinic: `svanam`
- Clinic email: `ezygames1234@gmail.com`
- Clinic Firebase project ID: `gen-lang-client-0473210133`
- Licence type: `TRIAL`
- Status: `ACTIVE`
- Expiry displayed in dashboard at that time: 13 March 2027

The date above is a snapshot of the live dashboard at the time it was shown. It is not a constant and must never be embedded in source code. Always retrieve the current expiry from the Master Licence Control record.

### Master Worker response requirements

- For an active TRIAL licence, return `valid: true`, `status: "ACTIVE"`, `licenseType: "TRIAL"`, and the Firestore `expiresAt` timestamp as an RFC3339 timestamp.
- For a LIFETIME licence, return `expiresAt: null`.
- Do not omit `expiresAt` for active trial licences.
- The user supplied corrected Master Worker source which adds `expiresAt: expiresAtValue.timestampValue` to the active TRIAL response and `expiresAt: null` to the LIFETIME response.
- The Worker uses the Cloudflare secret `FIREBASE_SERVICE_ACCOUNT_JSON`; never store its value in Git.

## 6. Current known deployment and test record

### Licensed Firestore rules / QR save fix

Problem reported: saving a clinic UPI QR image returned `permission_denied: missing or insufficient permissions`.

Identified compatibility issue: older clinic documents did not contain all fields expected by the update validator. The legacy-missing-field helper allows a field to remain absent only when it was also absent in the existing document. It does not permit removing a field that already exists. New documents still require the required fields.

Fields involved:
- `doctorLocationStatus`
- `consultationStatus`
- `activeOperatingDate`
- `currentQueueNumber`
- `currentAppointmentId`
- `extendedHoursNote`

QR validation allows an optional JPEG data URI beginning `data:image/jpeg;base64,`, validates base64 characters, and limits the stored string to 650,000 characters. QR writes are restricted to owner/admin roles.

Recorded test/deployment:
- Firestore emulator test run `49145910330`: passed.
- Licensed Firestore rules deployment run `49152761550`: succeeded.
- Branch: `clinicqueue-licensed`.
- Commit: `02c072ad0def2e902076a7cbe35417b29eca14ec`.
- Actions run: https://github.com/ezygames1234-cyber/ggogle-studio--DOCT-APP/actions/runs/49152761550
- User confirmed that QR saving succeeded on the device after the rules fix.

### GitHub workflow records

- CI run `49152761563`: success.
- Firestore rules deploy run `49152761550`: success.
- Older CI run `49146165859`: success.
- Older rules deployment run `49146165969`: failed; superseded by successful run above.
- Emulator tests run `49145910330`: success.
- Android preview build run `49146147049`: success.
- Licensed release APK run `49146147009`: success.

Workflow files observed on the Licensed branch:
- `.github/workflows/clinicqueue-ci.yml`
- `.github/workflows/clinicqueue-licensed-release.yml`
- `.github/workflows/firebase-functions-deploy.yml`
- `.github/workflows/firebase-hosting-deploy.yml`
- `.github/workflows/firebase-licensed-rules-deploy.yml`
- `.github/workflows/master-dashboard-ci.yml`
- `.github/workflows/master-dashboard-deploy.yml`

The Firebase Hosting workflow uses manual dispatch and a branch guard for `clinicqueue-licensed`; it builds and deploys the Patient PWA to the Licensed Firebase Hosting project. A successful workflow definition is not proof that a deployment was run.

The Master dashboard workflow deploys Firebase Hosting dashboard content only. It does not deploy the Master API Worker.

### Cloudflare Worker deployment observations

Licensed Clinic API Worker:
- Worker: `clinicqueue-licensed-clinic-api`
- Dashboard showed deployment version `327b03bc`, status Ready.
- Source branch shown: `clinicqueue-licensed`.
- Invocations 77, errors 0 at screenshot time.

Master Licence API Worker:
- Worker: `clinicqueue-license-api`
- Dashboard showed deployment version `23c6e6c7`, status Ready.
- Deployment was manual from Cloudflare Dashboard by the user.
- Invocations 50, errors 0 at screenshot time.
- These counts are historical screenshot observations, not current live monitoring data.

## 7. APK release record

Latest known signed Licensed release:
- Workflow run: `49146147009`
- Artifact: `ClinicQueue-Licensed-Release-Signed`
- Artifact ID: `16689862964`
- Artifact size: 17,451,871 bytes
- Artifact expiry shown: 12 January 2027
- Workflow: https://github.com/ezygames1234-cyber/ggogle-studio--DOCT-APP/actions/runs/49146147009
- App version: 1.2
- Version code: 3
- Extracted APK filename: `app-release.apk`

A previous ADB install attempt failed with `INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`. A later fresh install was suggested, but successful ADB installation was not confirmed in the recorded conversation. Do not state that the APK is installed unless a new install result confirms it.

The file `ClinicQueue-Licensed-Preview-Not-Enforced.apk` is a preview/test build with licensing enforcement disabled. It is not the production Licensed APK. Use the signed `app-release.apk` for normal Licensed use.

## 8. Outstanding verification and next actions

1. Verify the Master Worker POST response for `projectId = gen-lang-client-0473210133`. Confirm `valid`, `status`, `licenseType`, and dynamic `expiresAt` are present and correct.
2. Verify Licensed Clinic API `/v1/session` returns the same dynamic `licenseType` and `expiresAt` values.
3. Install the current signed Licensed APK and confirm the Admin screen displays the expiry date from the API.
4. Confirm the main-screen reminder appears only when the live expiry is within 15 days; do not alter the live licence record merely to force a test.
5. Confirm the deployed Patient PWA displays the actual clinic-uploaded UPI QR image. QR save was confirmed by the user; PWA display is not yet confirmed.
6. If any code changes are required, inspect and modify only `clinicqueue-licensed`, run the relevant tests, and report exact commit/workflow evidence.
7. Keep deployment actions separate from code changes and obtain explicit approval before any production deployment that is not already explicitly approved.

## 9. Git repository and proof-of-concept separation

Repository: https://github.com/ezygames1234-cyber/ggogle-studio--DOCT-APP

- The working Licensed implementation is on branch `clinicqueue-licensed`.
- The `main` branch contains a separate licensing proof-of-concept under `licensing-poc/backend/queue-api.js`.
- That POC is explicitly not connected to the Android app, Patient PWA, clinic Firebase project, or deployed Clinic API Worker.
- Do not copy the POC backend into the Licensed release or treat its status as proof of Licensed production behaviour.

## 10. Source archive and local workspace record

A workspace scaffold ZIP was generated for the user:
- `CLINICQUEUE_WORKSPACE_14-DEC-2026.zip`
- Intended extraction location: `E:\`
- Extracted folder name: `E:\CLINICQUEUE_WORKSPACE`; user may rename it to `E:\CLINICQUEUE`.
- It contains project indexes, account/service mapping, architecture, operation order, this project-memory concept, deployment/test registers, and organised folders for both environments.
- Important limitation: the ZIP is a documentation/workspace scaffold with README placeholders, not a complete source-code mirror or backup of all deployed artifacts.
- A full Git branch source ZIP and the Master Worker source export are still needed to populate the workspace with complete source/build artifacts.

## 11. Repository privacy and runtime independence

Changing GitHub repository visibility to private does not by itself remove already-deployed Cloudflare Worker versions, Firebase Hosting content, Firebase data, or an installed APK. Existing runtime services normally continue serving their deployed versions.

However, future Git-based builds/deployments may stop working if Cloudflare's GitHub integration or GitHub Actions/Firebase deployment credentials cannot access the now-private repository. The Master Worker was observed as manually deployed from the Cloudflare dashboard, so its current deployed runtime is not inherently dependent on GitHub unless a Git-based build connection is configured separately.

GitHub visibility applies to the whole repository, not just one branch or selected files. Verify private-repository access for integrations before changing visibility. Never commit secrets as a substitute for making a repository private.

## 12. Working-session handover checklist

At the start of each future session:
- Read this file first.
- Confirm the target branch is `clinicqueue-licensed`.
- Inspect the actual current source and workflow state before assuming this record is still current.
- Separate confirmed facts from pending verification.
- Do not repeat completed QR rules work unless a new regression is reported.
- Prioritise dynamic licence expiry verification and Patient PWA QR display verification.
- Update this file in the same Licensed branch when durable decisions, code paths, tests, deployments, or release artifacts change.
- Never put credentials or private keys in this memory file.


## 13. First external clinic onboarding — Client 001 (14 December 2026)

User-approved decisions:
- Firebase project ownership: ClinicQueue operator (ours).
- Trial start: when setup is complete and the clinic is ready for handover.
- Trial term: six calendar months, controlled centrally by Master Licence Controller.
- Work only on `clinicqueue-licensed`.
- No production deployment without separate explicit approval.

Preparation plan: `docs/CLIENT_001_ONBOARDING_PLAN.md`.

Source inspection confirmed that the existing Licensed implementation is currently single-clinic configured:
- Clinic API `wrangler.toml` names the existing project/database and PWA origin.
- `clinic-api/src/auth-core.js` hardcodes the existing Firebase project ID for JWT issuer/audience validation and custom-token claims.
- Android `google-services.json` and Firestore database resource point to the existing clinic environment.
- Patient PWA uses environment variables, but its production environment and Hosting deployment workflow currently target the existing Firebase project/database.
- Clinic API auth tests currently assume the existing project ID.

Therefore, do not simply replace the email or reuse the existing clinic Firebase project. Prepare a separate Firebase project, Android/Web app registrations, Firestore database, clinic-specific API Worker configuration and PWA Hosting target. Keep the existing clinic environment and its secrets untouched. Make Clinic API project identity runtime-configurable with tests for cross-project token rejection before provisioning a second clinic environment.

No client-specific Firebase project has been created, no Master licence record has been created/activated, no client APK has been built, and no production service has been deployed as part of this onboarding preparation.


Client 001 contact detail update:
- Current client contact / clinic administrator email: `new-billionscapital.bc@gmail.com`.
- This replaces the earlier email supplied for Client 001. Use the updated email for future onboarding instructions and access setup. Do not grant access until the new Firebase project exists and the account/role is confirmed.


## Client 001 ownership correction (14 December 2026)

The user superseded the earlier operator-owned Firebase decision. Correct client contact/account email is `new-billionscapital.bc@gmail.com` (supersedes `krishnna41@gmail.com`).

Approved ownership model:
- Client creates and owns the new Firebase project under `new-billionscapital.bc@gmail.com`, including project billing and owner-level IAM.
- Client creates and owns its Cloudflare account under the same email.
- Client grants our designated Google/Cloudflare user only the scoped access needed to configure and support the clinic environment; confirm exact identities and roles before access.
- Client-specific Clinic API Worker runs in the client's Cloudflare account with a dedicated Firebase service-account secret stored only as a Cloudflare secret.
- Client-specific Patient PWA is hosted in the client's Firebase Hosting project.
- Master Licence Controller remains in our separate Cloudflare/Firebase control environment. Client Worker calls our Master API; the Master Controller remains the authority for licence status and expiry.
- Six-month TRIAL begins only when setup is ready for handover; activation and expiry are controlled centrally.
- Continue working only on `clinicqueue-licensed`. No production deployment, licence activation, or production data/rules change without separate explicit approval.

The earlier operator-owned Firebase proposal is superseded. Updated implementation/onboarding details are in `docs/CLIENT_001_ONBOARDING_PLAN.md`.


## Client 001 — confirmed account and Firebase project (14 December 2026)

This entry is the latest correction and supersedes all earlier Client 001 email and project-ownership notes above.

- Confirmed client Google account / contact email: `billionscapital.bc@gmail.com`.
- The previously proposed `new-billionscapital.bc@gmail.com` is incorrect; do not use it for this onboarding.
- Firebase project name: `Client 001`.
- Firebase project ID: `client-001-8e041`.
- Firebase project number: `541694165906`.
- Billing plan shown: Firebase Spark (no-cost).
- The project was visible in Firebase Console while signed in as `billionscapital.bc@gmail.com`.
- The Firestore creation wizard was reached and advanced to the optional scheduled-backups step. The user has not yet supplied a final database-created confirmation screen. Do not assume the database has been created or record a location/database ID beyond what the user has confirmed.
- Client 001 owns this Firebase/Google Cloud project and is intended to own its Cloudflare account. ClinicQueue retains control of the separate Master Licence Controller.
- Use the project ID, not the email address, as the clinic identity / Master Licence lookup key. The email is contact and account ownership metadata.
- Do not use `ezygames1234@gmail.com` or the existing clinic's Firebase project for Client 001.
- Continue only on `clinicqueue-licensed`. Never commit credentials, service-account JSON, API tokens, signing keys, or passwords.
