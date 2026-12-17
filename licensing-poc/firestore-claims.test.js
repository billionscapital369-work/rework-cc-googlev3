const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after } = require("node:test");

const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "demo-clinicqueue";
const CLINIC_PROJECT = "demo-clinicqueue";
const rules = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function hasActiveClinicQueueLicense() {
      return request.auth != null
        && request.auth.token.clinicqueue_license == 'ACTIVE'
        && request.auth.token.clinicqueue_project == 'demo-clinicqueue';
    }
    match /licensed-data/{document=**} {
      allow read, write: if hasActiveClinicQueueLicense();
    }
    match /{document=**} {
      allow read, write: if false;
    }
  }
}`;

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules },
  });
});

after(async () => {
  if (env) await env.cleanup();
});

test("unlicensed user cannot read or write protected data", async () => {
  const db = env.authenticatedContext("user-no-claim").firestore();
  const ref = db.doc("licensed-data/record-1");
  await assertFails(ref.get());
  await assertFails(ref.set({ value: "blocked" }));
});

test("paused licence cannot read or write protected data", async () => {
  const db = env.authenticatedContext("user-paused", {
    clinicqueue_license: "PAUSED",
    clinicqueue_project: CLINIC_PROJECT,
  }).firestore();
  const ref = db.doc("licensed-data/record-1");
  await assertFails(ref.get());
  await assertFails(ref.set({ value: "blocked" }));
});

test("active claim scoped to another clinic project is denied", async () => {
  const db = env.authenticatedContext("user-wrong-project", {
    clinicqueue_license: "ACTIVE",
    clinicqueue_project: "some-other-project",
  }).firestore();
  await assertFails(db.doc("licensed-data/record-1").set({ value: "blocked" }));
});

test("active clinic-scoped claim permits protected data access", async () => {
  const db = env.authenticatedContext("user-active", {
    clinicqueue_license: "ACTIVE",
    clinicqueue_project: CLINIC_PROJECT,
  }).firestore();
  const ref = db.doc("licensed-data/record-1");
  await assertSucceeds(ref.set({ value: "allowed" }));
  await assertSucceeds(ref.get());
});
