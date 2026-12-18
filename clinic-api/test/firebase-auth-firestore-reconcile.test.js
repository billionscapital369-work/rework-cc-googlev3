import test from "node:test";
import assert from "node:assert/strict";
import { buildReconciliationReport } from "../scripts/firebase-auth-firestore-reconcile.mjs";
const auth=(identities)=>({format:"clinicqueue.firebase-auth-inventory",projectId:"p",identities});
const doc=(id,uid,role="doctor",status="active",extra={})=>({id,sourcePath:"projects/p/databases/(default)/documents/clinics/c1/users/"+id,fields:{uid:{stringValue:uid},email:{stringValue:extra.email||uid+"@example.com"},role:{stringValue:role},status:{stringValue:status},createdAt:extra.createdAt===null?undefined:{timestampValue:extra.createdAt||"2024-01-01T00:00:00.000Z"},updatedAt:extra.updatedAt===null?undefined:{timestampValue:extra.updatedAt||"2024-01-02T00:00:00.000Z"}}});
const firestore=(users)=>({format:"clinicqueue.firestore-source-snapshot",projectId:"p",collections:{clinics:[{id:"c1",sourcePath:"projects/p/databases/(default)/documents/clinics/c1",collections:{users},collectionInventory:{}}]}});
const mapping={profileCollectionPaths:["clinics/{clinicId}/users"],uidField:"uid",roleField:"role",statusField:"status",createdAtField:"createdAt",updatedAtField:"updatedAt",generatedAt:"2026-01-01T00:00:00.000Z"};
test("matches profiles by exact UID and produces deterministic report",()=>{
 const inputAuth=auth([{uid:"u1",email:"u1@example.com",disabled:false},{uid:"u2",email:"u2@example.com",disabled:false}]);
 const inputFirestore=firestore([doc("u1","u1")]);
 const before=JSON.stringify([inputAuth,inputFirestore]);
 const report=buildReconciliationReport({authInventory:inputAuth,firestoreSnapshot:inputFirestore,...mapping});
 assert.equal(report.inputCounts.matchedUids,1);
 assert.equal(report.findingCounts.AUTH_IDENTITY_WITHOUT_PROFILE,1);
 assert.equal(report.matching,"exact-uid-only");
 assert.equal(JSON.stringify([inputAuth,inputFirestore]),before);
 assert.deepEqual(report,buildReconciliationReport({authInventory:inputAuth,firestoreSnapshot:inputFirestore,...mapping}));
});
test("reports orphan profiles, disabled accounts, duplicate emails and role conflicts",()=>{
 const a=auth([{uid:"u1",email:"same@example.com",disabled:true},{uid:"u2",email:"SAME@example.com",disabled:false}]);
 const f=firestore([doc("a","u1","doctor"),doc("b","u1","owner"),doc("orphan","u3")]);
 const r=buildReconciliationReport({authInventory:a,firestoreSnapshot:f,...mapping});
 assert.equal(r.findingCounts.PROFILE_WITHOUT_AUTH_IDENTITY,1);
 assert.equal(r.findingCounts.AUTH_IDENTITY_DISABLED,1);
 assert.equal(r.findingCounts.DUPLICATE_AUTH_EMAIL,1);
 assert.equal(r.findingCounts.CONFLICTING_PROFILE_ROLES,1);
 assert.equal(r.findingCounts.MULTIPLE_PROFILES_FOR_UID,1);
});
test("reports missing UID and missing or invalid timestamps and status",()=>{
 const missingUid={id:"bad",sourcePath:"projects/p/databases/(default)/documents/clinics/c1/users/bad",fields:{role:{stringValue:"doctor"},status:{stringValue:"mystery"}}};
 const missingTimes=doc("u4","u4","doctor","mystery",{createdAt:null,updatedAt:"not-a-date"});
 const r=buildReconciliationReport({authInventory:auth([]),firestoreSnapshot:firestore([missingUid,missingTimes]),...mapping});
 assert.equal(r.findingCounts.PROFILE_UID_MISSING,1);
 assert.equal(r.findingCounts.PROFILE_STATUS_INVALID,1);
 assert.equal(r.findingCounts.PROFILE_CREATED_AT_MISSING_OR_INVALID,1);
 assert.equal(r.findingCounts.PROFILE_UPDATED_AT_MISSING_OR_INVALID,1);
});
test("rejects project mismatch, invalid format, and missing explicit mappings",()=>{
 assert.throws(()=>buildReconciliationReport({authInventory:auth([]),firestoreSnapshot:{...firestore([]),projectId:"other"},...mapping}),/SOURCE_PROJECT_MISMATCH/);
 assert.throws(()=>buildReconciliationReport({authInventory:auth([]),firestoreSnapshot:firestore([])}),/PROFILE_COLLECTION_PATHS_REQUIRED/);
});
test("does not join accounts by matching email",()=>{
 const r=buildReconciliationReport({authInventory:auth([{uid:"auth-uid",email:"same@example.com"}]),firestoreSnapshot:firestore([doc("profile","different-uid","doctor","active",{email:"same@example.com"})]),...mapping});
 assert.equal(r.inputCounts.matchedUids,0);
 assert.equal(r.findingCounts.AUTH_IDENTITY_WITHOUT_PROFILE,1);
 assert.equal(r.findingCounts.PROFILE_WITHOUT_AUTH_IDENTITY,1);
});
