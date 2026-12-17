import test from "node:test";
import assert from "node:assert/strict";
import { decodeFirestoreValue, decodeFirestoreFields } from "../src/firestore-rest.js";

test("decodes Firestore scalar values without losing numeric or boolean types", () => {
  assert.equal(decodeFirestoreValue({ stringValue: "hello" }), "hello");
  assert.equal(decodeFirestoreValue({ integerValue: "42" }), 42);
  assert.equal(decodeFirestoreValue({ doubleValue: 2.5 }), 2.5);
  assert.equal(decodeFirestoreValue({ booleanValue: true }), true);
  assert.equal(decodeFirestoreValue({ nullValue: "NULL_VALUE" }), null);
});
test("decodes nested arrays and maps returned by Firestore REST", () => {
  assert.deepEqual(decodeFirestoreFields({
    staffUids: { arrayValue: { values: [{ stringValue: "staff-1" }] } },
    profile: { mapValue: { fields: { town: { stringValue: "Vijayapura" } } } }
  }), { staffUids: ["staff-1"], profile: { town: "Vijayapura" } });
});
test("does not expose unsupported Firestore value shapes as objects", () => {
  assert.equal(decodeFirestoreValue({ referenceValue: "projects/p/databases/d/documents/x/y" }), null);
});
