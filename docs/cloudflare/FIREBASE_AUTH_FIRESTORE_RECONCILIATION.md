# Firebase Auth and Firestore UID reconciliation

## Purpose and safety

`clinic-api/scripts/firebase-auth-firestore-reconcile.mjs` creates a local, report-only reconciliation from two separately generated source snapshots. It never calls Firebase, Cloudflare, D1, or a network service. It does not mutate either input and does not produce migrator input.

It joins Firebase Auth identities to Firestore profile documents by exact UID only. Email is never used as a join key and no accounts are merged. The Auth and Firestore snapshots must identify the same Firebase project.

## Explicit profile mapping is mandatory

The exporter deliberately does not guess which Firestore collections represent user profiles. Create a local mapping JSON after reviewing the actual Firestore schema. Example shape only; replace every value with verified source field and collection names:

```json
{
  "profileCollectionPaths": ["clinics/{clinicId}/users"],
  "uidField": "uid",
  "roleField": "role",
  "statusField": "status",
  "createdAtField": "createdAt",
  "updatedAtField": "updatedAt",
  "validStatuses": ["active", "inactive", "disabled", "pending"]
}
```

A collection path is relative to the Firestore `documents/` root. Use literal collection IDs and `{placeholder}` for document IDs. Do not configure a path until the source schema and application role/status semantics have been verified. The example is not a claim that ClinicQueue stores profiles at that path.

## Local invocation

After both source snapshots exist locally and the mapping has been independently verified:

```powershell
npm run reconcile:firebase-auth-firestore --prefix clinic-api -- --auth "C:\ClinicQueue-Backups\firebase-auth-inventory.json" --firestore "C:\ClinicQueue-Backups\firestore-source-snapshot.json" --mapping "C:\ClinicQueue-Backups\verified-profile-mapping.json" --output "C:\ClinicQueue-Backups\auth-firestore-reconciliation.json"
```

The output must be outside the repository and is never overwritten. Treat it as sensitive clinic metadata; keep it encrypted and access-restricted. Do not commit, upload to GitHub, or paste source snapshots or reports into chat.

## Reported conditions

The report identifies Auth identities without profiles, profiles without Auth identities, missing profile UIDs, multiple profiles for a UID, conflicting roles/statuses, missing or invalid profile timestamps/statuses, disabled Auth identities, and duplicate normalized Auth/profile emails. It reports identifiers and source paths needed to investigate; it does not copy raw email addresses into findings.

No role, account status, membership, or timestamp is synthesized. An Auth disabled flag is reported separately and is not silently converted into an application status. Duplicate emails are warnings, never proof of identity. No UID is changed.

## CI boundary and readiness

CI uses synthetic fixtures only. No production Firebase snapshots, secrets, or customer data are read or stored by GitHub Actions. The report generator is not a migration converter and does not authorize production export, D1 writes, Cloudflare deployment, or cutover.

The source profile collection paths and field mappings remain unresolved until verified against a protected local snapshot and the app's actual data model.
