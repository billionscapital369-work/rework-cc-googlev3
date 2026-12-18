import test from "node:test";
import assert from "node:assert/strict";
import { collectSnapshot, createReader } from "../scripts/firestore-source-export.mjs";

function mockReader({ documents = {}, collections = {} } = {}) {
  const calls = [];
  const readPage = async path => {
    calls.push({ method: "GET", path });
    const key = path.split("?")[0];
    const token = new URLSearchParams(path.split("?")[1] || "").get("pageToken") || "";
    return (documents[key] || {})[token] || { documents: [] };
  };
  readPage.listCollectionIds = async (parent, pageToken = "") => {
    calls.push({ method: "POST", parent, pageToken });
    return (collections[parent] || {})[pageToken] || { collectionIds: [] };
  };
  readPage.calls = calls;
  return readPage;
}

test("recursive snapshot preserves source metadata and discovers unknown nested collections", async () => {
  const readPage = mockReader({
    documents: {
      platformAdmins: { "": { documents: [{ name: "projects/p/databases/d/documents/platformAdmins/a1", fields: { role: { stringValue: "admin" } } }] } },
      clinics: { "": { documents: [{ name: "projects/p/databases/d/documents/clinics/c1", createTime: "2024-01-01T00:00:00Z" }] } },
      "clinics/c1/doctors": { "": { documents: [{ name: "projects/p/databases/d/documents/clinics/c1/doctors/d1" }] } },
      "clinics/c1/doctors/d1/doctorNotes": { "": { documents: [{ name: "projects/p/databases/d/documents/clinics/c1/doctors/d1/doctorNotes/n1", fields: { text: { stringValue: "private note" } } }] } }
    },
    collections: {
      "": { "": { collectionIds: ["clinics", "platformAdmins", "rootExtra"] } },
      "clinics/c1": { "": { collectionIds: ["doctors", "patientTokens"] } },
      "clinics/c1/doctors/d1": { "": { collectionIds: ["doctorNotes"] } },
      "platformAdmins/a1": { "": { collectionIds: [] } }
    }
  });
  const result = await collectSnapshot({ projectId: "p", databaseId: "d", readPage, exportedAt: "2026-01-01T00:00:00Z" });
  assert.equal(result.formatVersion, 2);
  assert.equal(result.clinics[0].collections.doctors[0].collections.doctorNotes[0].id, "n1");
  assert.equal(result.collections.rootExtra.length, 0);
  assert.equal(result.clinics[0].collections.patientTokens, null);
  assert.equal(result.clinics[0].collectionInventory.patientTokens.status, "excluded_sensitive");
  assert.equal(result.platformAdmins[0].id, "a1");
  assert.equal(result.compatibility.migratorInput, false);
  assert.equal(readPage.calls.some(c => c.method === "GET" && c.path.includes("patientTokens")), false);
});

test("collection ID discovery follows pagination and sorts IDs", async () => {
  const readPage = mockReader({
    collections: { "": {
      "": { collectionIds: ["zeta"], nextPageToken: "next" },
      next: { collectionIds: ["alpha"] }
    } }
  });
  const result = await collectSnapshot({ projectId: "p", databaseId: "d", readPage });
  assert.deepEqual(Object.keys(result.collections), ["alpha", "zeta"]);
});

test("document listing follows pagination and retains large integer encodings", async () => {
  const readPage = mockReader({
    documents: {
      clinics: { "": { documents: [{ name: "projects/p/databases/d/documents/clinics/c" }] } },
      "clinics/c/appointments": {
        "": { documents: [{ name: "projects/p/databases/d/documents/clinics/c/appointments/a1", fields: { count: { integerValue: "9007199254740993" } } }], nextPageToken: "more" },
        more: { documents: [{ name: "projects/p/databases/d/documents/clinics/c/appointments/a2" }] }
      }
    },
    collections: { "": { "": { collectionIds: ["clinics"] } }, "clinics/c": { "": { collectionIds: ["appointments"] } } }
  });
  const result = await collectSnapshot({ projectId: "p", databaseId: "d", readPage });
  assert.deepEqual(result.clinics[0].collections.appointments.map(d => d.id), ["a1", "a2"]);
  assert.equal(result.clinics[0].collections.appointments[0].fields.count.integerValue, "9007199254740993");
});

test("Firestore reader uses GET for document pages and POST only for read-only listCollectionIds", async () => {
  const calls = [];
  const read = createReader({
    projectId: "p", databaseId: "d", accessToken: "token",
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      return { ok: true, json: async () => ({ documents: [], collectionIds: [] }) };
    }
  });
  await read("clinics?pageSize=1000");
  await read.listCollectionIds("");
  await read.listCollectionIds("clinics/c1", "next");
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[1].method, "POST");
  assert.match(calls[1].url, /documents:listCollectionIds$/);
  assert.deepEqual(JSON.parse(calls[1].body), { pageSize: 1000 });
  assert.deepEqual(JSON.parse(calls[2].body), { pageSize: 1000, pageToken: "next" });
});
