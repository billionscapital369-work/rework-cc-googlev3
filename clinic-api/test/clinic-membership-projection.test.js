import test from "node:test";
import assert from "node:assert/strict";
import { buildClinicMembershipProjection } from "../scripts/clinic-membership-projection.mjs";
const snap = clinics => ({ format: "clinicqueue.firestore-source-snapshot", projectId: "p", collections: { clinics } });
const field = value => typeof value === "string" ? { stringValue: value } : { arrayValue: { values: value.map(stringValue => ({ stringValue })) } };
const clinic = (id, fields, collections = {}) => ({ id, sourcePath: "projects/p/databases/(default)/documents/clinics/" + id, fields: Object.fromEntries(Object.entries(fields).map(([k,v]) => [k, field(v)])), collections });
const directory = (id, uid, times = {}) => ({ id, fields: { uid: field(uid), ...(times.createdAt ? { createdAt: { timestampValue: times.createdAt } } : {}), ...(times.updatedAt ? { updatedAt: { timestampValue: times.updatedAt } } : {}) } });
test("preserves clinic-scoped multi-role and multi-clinic memberships using UID arrays", () => {
 const input = snap([
  clinic("c1", { ownerUid: "u1", staffUids: ["u1","u2"], doctorUids: ["u1"] }, { doctors: [directory("DR001","u1",{createdAt:"2024-01-01T00:00:00Z",updatedAt:"2024-01-02T00:00:00Z"})] }),
  clinic("c2", { receptionistUids: ["u1"] })
 ]);
 const report = buildClinicMembershipProjection(input, { generatedAt: "2026-01-01T00:00:00Z" });
 assert.equal(report.memberships.length, 3);
 const u1c1 = report.memberships.find(x => x.clinicId === "c1" && x.uid === "u1");
 assert.equal(u1c1.isOwner, true); assert.equal(u1c1.isStaff, true); assert.equal(u1c1.isDoctor, true);
 assert.equal(report.memberships.find(x => x.clinicId === "c2").isReceptionist, true);
 assert.equal(report.d1MigrationReady, false);
 assert.equal(report.findingCounts.MEMBERSHIP_TIMESTAMP_MISSING, 3);
 assert.equal(u1c1.createdAt, null);
 assert.equal(u1c1.updatedAt, null);
});
test("does not substitute directory IDs or blank UIDs and reports mismatches", () => {
 const report = buildClinicMembershipProjection(snap([
  clinic("c1", { doctorUids: ["real-uid"] }, { doctors: [directory("DR777",""), directory("DR778","other-uid")] })
 ]));
 assert.equal(report.memberships.length, 1);
 assert.equal(report.memberships[0].uid, "real-uid");
 assert.equal(report.findingCounts.DIRECTORY_UID_MISSING, 1);
 assert.equal(report.findingCounts.DIRECTORY_UID_NOT_IN_ROLE_ARRAY, 1);
});
test("reports duplicate role UIDs and duplicate directory UIDs without collapsing source findings", () => {
 const report = buildClinicMembershipProjection(snap([
  clinic("c1", { receptionistUids: ["u1","u1"] }, { receptionists: [directory("R1","u1"), directory("R2","u1")] })
 ]));
 assert.equal(report.findingCounts.DUPLICATE_ROLE_UID, 1);
 assert.equal(report.findingCounts.DUPLICATE_DIRECTORY_UID, 1);
});
test("reports malformed UID arrays and never invents timestamps", () => {
 const bad = clinic("c1", { staffUids: "u1", doctorUids: [""] });
 const report = buildClinicMembershipProjection(snap([bad]));
 assert.equal(report.findingCounts.ROLE_UID_ARRAY_INVALID, 1);
 assert.equal(report.findingCounts.ROLE_UID_INVALID, 1);
 assert.equal(report.memberships.length, 0);
});
test("rejects invalid snapshot format", () => assert.throws(() => buildClinicMembershipProjection({}), /FIRESTORE_SNAPSHOT_INVALID/));
