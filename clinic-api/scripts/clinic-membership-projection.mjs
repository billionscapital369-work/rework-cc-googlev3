/**
 * Deterministic, read-only projection of verified clinic UID arrays.
 * Directory IDs are never treated as Auth UIDs; directory records only corroborate
 * UID-array membership. No membership timestamps are inferred.
 */
function decode(value) {
  if (!value || typeof value !== "object") return value ?? null;
  for (const key of ["stringValue", "booleanValue", "integerValue", "doubleValue", "timestampValue"]) {
    if (Object.hasOwn(value, key)) return value[key];
  }
  if (Object.hasOwn(value, "nullValue")) return null;
  if (Array.isArray(value.arrayValue?.values)) return value.arrayValue.values.map(decode);
  if (value.mapValue?.fields) return Object.fromEntries(Object.entries(value.mapValue.fields).map(([k, v]) => [k, decode(v)]));
  return null;
}
const value = (doc, key) => decode(doc?.fields?.[key]);
const ROLE_ARRAYS = [
  ["ownerUid", "owner"],
  ["staffUids", "staff"],
  ["doctorUids", "doctor"],
  ["receptionistUids", "receptionist"]
];
function walk(collections, prefix = "", output = []) {
  for (const [id, docs] of Object.entries(collections || {})) {
    if (!Array.isArray(docs)) continue;
    const path = prefix ? prefix + "/" + id : id;
    for (const doc of docs) {
      output.push({ path, doc });
      const documentPath = doc.sourcePath?.split("/documents/")[1];
      if (documentPath && doc.collections) walk(doc.collections, documentPath, output);
    }
  }
  return output;
}
export function buildClinicMembershipProjection(snapshot, { generatedAt = "1970-01-01T00:00:00.000Z" } = {}) {
  if (snapshot?.format !== "clinicqueue.firestore-source-snapshot" || !snapshot.projectId) {
    throw new Error("FIRESTORE_SNAPSHOT_INVALID");
  }
  const entries = walk(snapshot.collections);
  const clinics = entries.filter(x => x.path === "clinics");
  const memberships = [];
  const findings = [];
  for (const { doc: clinic } of clinics) {
    const clinicId = clinic.id;
    if (typeof clinicId !== "string" || !clinicId.trim()) {
      findings.push({ type: "CLINIC_ID_MISSING", sourcePath: clinic.sourcePath || null });
      continue;
    }
    const byUid = new Map();
    for (const [field, role] of ROLE_ARRAYS) {
      const raw = value(clinic, field);
      if (raw == null) continue;
      // ownerUid is a singular clinic field; the other role sources are UID arrays.
      const candidates = field === "ownerUid" && typeof raw === "string" ? [raw] : raw;
      if (!Array.isArray(candidates)) {
        findings.push({ type: field === "ownerUid" ? "ROLE_UID_INVALID" : "ROLE_UID_ARRAY_INVALID", clinicId, field });
        continue;
      }
      const seen = new Set();
      for (const candidate of candidates) {
        if (typeof candidate !== "string" || !candidate.trim()) {
          findings.push({ type: "ROLE_UID_INVALID", clinicId, field });
          continue;
        }
        const uid = candidate.trim();
        if (seen.has(uid)) findings.push({ type: "DUPLICATE_ROLE_UID", clinicId, field, uid });
        seen.add(uid);
        const row = byUid.get(uid) || {
          clinicId, uid, isOwner: false, isStaff: false, isDoctor: false, isReceptionist: false,
          sourceFields: [], createdAt: null, updatedAt: null
        };
        row[({ owner: "isOwner", staff: "isStaff", doctor: "isDoctor", receptionist: "isReceptionist" })[role]] = true;
        row.sourceFields.push(field);
        byUid.set(uid, row);
      }
    }
    const directoryByRole = [
      ["doctors", "isDoctor"],
      ["receptionists", "isReceptionist"]
    ];
    for (const [collection, flag] of directoryByRole) {
      const docs = clinic.collections?.[collection];
      if (docs == null) continue;
      if (!Array.isArray(docs)) {
        findings.push({ type: "DIRECTORY_COLLECTION_INVALID", clinicId, collection });
        continue;
      }
      const seenDirectoryUids = new Set();
      for (const record of docs) {
        const uidValue = value(record, "uid");
        if (typeof uidValue !== "string" || !uidValue.trim()) {
          findings.push({ type: "DIRECTORY_UID_MISSING", clinicId, collection, directoryId: record.id || null });
          continue;
        }
        const uid = uidValue.trim();
        if (seenDirectoryUids.has(uid)) findings.push({ type: "DUPLICATE_DIRECTORY_UID", clinicId, collection, uid });
        seenDirectoryUids.add(uid);
        const row = byUid.get(uid);
        if (!row || row[flag] !== true) {
          findings.push({ type: "DIRECTORY_UID_NOT_IN_ROLE_ARRAY", clinicId, collection, uid, directoryId: record.id || null });
          continue;
        }
        row.sourceFields.push(collection + ".uid");
        const createdAt = value(record, "createdAt");
        const updatedAt = value(record, "updatedAt");
        if (typeof createdAt === "string" && Number.isFinite(Date.parse(createdAt))) row.createdAt = createdAt;
        if (typeof updatedAt === "string" && Number.isFinite(Date.parse(updatedAt))) row.updatedAt = updatedAt;
      }
    }
    for (const row of byUid.values()) {
      row.sourceFields = [...new Set(row.sourceFields)].sort();
      if (!row.createdAt || !row.updatedAt) {
        findings.push({ type: "MEMBERSHIP_TIMESTAMP_MISSING", clinicId, uid: row.uid,
          missing: [!row.createdAt ? "createdAt" : null, !row.updatedAt ? "updatedAt" : null].filter(Boolean) });
      }
      memberships.push(row);
    }
  }
  memberships.sort((a, b) => a.clinicId.localeCompare(b.clinicId) || a.uid.localeCompare(b.uid));
  findings.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const counts = {};
  for (const finding of findings) counts[finding.type] = (counts[finding.type] || 0) + 1;
  return {
    format: "clinicqueue.clinic-membership-projection", formatVersion: 1,
    projectId: snapshot.projectId, generatedAt, mode: "read-only-projection",
    identityMatching: "explicit-uid-only", directoryIdsAreUids: false,
    timestampsInferred: false, d1MigrationReady: findings.every(x => x.type !== "MEMBERSHIP_TIMESTAMP_MISSING"),
    inputCounts: { clinics: clinics.length, memberships: memberships.length },
    findingCounts: counts, findings, memberships
  };
}
