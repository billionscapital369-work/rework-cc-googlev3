# Read-only Firestore source snapshot

## Purpose and limits

This utility creates a local archival snapshot from Firestore. It is not valid input for FirestoreD1Migrator, does not perform a D1 migration, and does not modify Firebase data.

It reads top-level `platformAdmins` and `clinics`, plus the explicitly enumerated clinic subcollections in `clinic-api/scripts/firestore-source-export.mjs`. It does not discover arbitrary or unknown subcollection names. Empty arrays mean only that a configured collection returned no documents.

It never requests `patientTokens`. Firebase Authentication users are not included and require a separate export.

## Access prerequisites

- Use a trusted workstation with Node.js 22, npm, and Google Cloud CLI.
- Authenticate with an account approved for read-only access to the intended Firebase project.
- Grant only the Firestore document get/list permissions required. Do not grant Editor or Owner as a workaround.
- Confirm the exact project ID and database ID with the project owner.

The exporter receives a short-lived OAuth access token through an environment variable. It does not accept or print service-account private keys.

## Windows PowerShell

Run from the repository root on `migration/export-pipeline-review`:

```powershell
npm ci --prefix clinic-api
gcloud auth application-default login
$env:CLINIC_PROJECT_ID = "YOUR_CONFIRMED_FIREBASE_PROJECT_ID"
$env:FIRESTORE_DATABASE_ID = "(default)"
$env:FIRESTORE_ACCESS_TOKEN = (gcloud auth application-default print-access-token)

New-Item -ItemType Directory -Force "C:\ClinicQueue-Backups" | Out-Null
npm run export:firestore:read-only --prefix clinic-api -- --output "C:\ClinicQueue-Backups\firestore-source-snapshot.json"

Remove-Item Env:FIRESTORE_ACCESS_TOKEN
Remove-Item Env:CLINIC_PROJECT_ID
Remove-Item Env:FIRESTORE_DATABASE_ID
```

Replace the project ID only after independently confirming the source project. The output path must be outside the repository. Existing output files are never overwritten; use a new filename for another snapshot.

If authentication or permissions fail, stop and resolve access with the project owner. Do not broaden privileges to bypass the failure.

## Output handling

- Firestore field encodings, document IDs, source paths, and source create/update times are retained.
- Empty configured subcollections are represented as empty arrays with a zero count.
- `patientTokens` is marked `excluded_sensitive`; token documents are not read.
- Firebase Auth users are marked as not included.
- Snapshot data is sensitive clinic data. Store it encrypted with restricted access and approved retention. Do not commit it, upload it to GitHub, paste it into chat, or put it in a public/shared folder.
- Keep an independent protected backup before any future migration.

## Before any migration

Do not pass this snapshot to the current migrator. Further work must separately export Firebase Auth users, discover unknown subcollections, resolve source-to-target mappings and timestamp gaps without inventing data, implement all required converters, and validate counts/references against controlled fixtures.

No production Firebase reads are run by GitHub Actions. The workflow runs tests only and does not deploy to Cloudflare.
