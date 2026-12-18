import test from "node:test";
import assert from "node:assert/strict";
import { collectSnapshot, createReader } from "../scripts/firestore-source-export.mjs";

test("snapshot preserves IDs, timestamps, raw fields, and marks excluded collections", async () => {
  const calls = [];
  const readPage = async path => {
    calls.push(path);
    if (path === "platformAdmins?pageSize=1000") return { documents: [{
      name: "projects/p/documents/platformAdmins/a1",
      createTime: "2024-01-01T00:00:00Z",
      fields: { count: { integerValue: "9007199254740993" } }
    }] };
    if (path === "clinics?pageSize=1000") return {
      documents: [{ name: "projects/p/documents/clinics/c1" }]
    };
    return { documents: [] };
  };
  const result = await collectSnapshot({ projectId: "p", databaseId: "d", readPage });
  assert.equal(result.platformAdmins[0].id, "a1");
  assert.equal(result.platformAdmins[0].fields.count.integerValue, "9007199254740993");
  assert.equal(result.clinics[0].collections.appointments.length, 0);
  assert.equal(result.clinics[0].collections.patientTokens, null);
  assert.equal(result.clinics[0].collectionInventory.patientTokens.status, "excluded_sensitive");
  assert.equal(result.compatibility.migratorInput, false);
  assert.equal(calls.some(x => x.includes("patientTokens")), false);
});

test("snapshot follows paginated Firestore collection responses", async () => {
  const readPage = async path => {
    if (path === "platformAdmins?pageSize=1000") return { documents: [], nextPageToken: "next" };
    if (path === "clinics?pageSize=1000") return { documents: [{ name: "projects/p/documents/clinics/c" }] };
    if (path === "clinics/c/doctors?pageSize=1000") return {
      documents: [{ name: "projects/p/documents/clinics/c/doctors/d1" }], nextPageToken: "more"
    };
    if (path === "clinics/c/doctors?pageSize=1000&pageToken=more") return {
      documents: [{ name: "projects/p/documents/clinics/c/doctors/d2" }]
    };
    return { documents: [] };
  };
  const result = await collectSnapshot({ projectId: "p", databaseId: "d", readPage });
  assert.deepEqual(result.clinics[0].collections.doctors.map(x => x.id), ["d1", "d2"]);
});

test("Firestore REST reader always uses GET", async () => {
  let method;
  const read = createReader({
    projectId: "p", databaseId: "d", accessToken: "token",
    fetchImpl: async (_url, init) => {
      method = init.method;
      return { ok: true, json: async () => ({ documents: [] }) };
    }
  });
  await read("clinics?pageSize=1000");
  assert.equal(method, "GET");
});
