"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { PUBLIC_CLINIC_FIELDS, toPublicClinic } = require("../clinic-profile-core");

test("public clinic profile includes only approved patient-facing fields", () => {
  const clinic = toPublicClinic("clinic-123", {
    active: true,
    clinicName: "Svanam Clinic",
    townOrCity: "Vijayapura",
    upiId: "clinic@upi",
    ownerUid: "private-owner",
    staffUids: ["private-staff"],
    billingEmail: "private@example.com",
    secret: "never expose"
  });
  assert.equal(clinic.id, "clinic-123");
  assert.equal(clinic.clinicName, "Svanam Clinic");
  assert.equal(clinic.upiId, "clinic@upi");
  assert.equal("ownerUid" in clinic, false);
  assert.equal("staffUids" in clinic, false);
  assert.equal("billingEmail" in clinic, false);
  assert.equal("secret" in clinic, false);
  assert.deepEqual(Object.keys(clinic).sort(), ["active", "clinicName", "id", "townOrCity", "upiId"].sort());
});

test("inactive and missing clinic data are never returned", () => {
  assert.equal(toPublicClinic("inactive", { active: false, clinicName: "Hidden" }), null);
  assert.equal(toPublicClinic("missing", null), null);
});

test("public field allowlist does not contain ownership or patient data", () => {
  assert.equal(PUBLIC_CLINIC_FIELDS.includes("ownerUid"), false);
  assert.equal(PUBLIC_CLINIC_FIELDS.includes("staffUids"), false);
  assert.equal(PUBLIC_CLINIC_FIELDS.includes("appointments"), false);
});
