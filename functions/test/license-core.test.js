"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { isLicenseClaimsCurrent, createLicenseClaims } = require("../license-core");
test("license claims are bound to the expected Firebase project and expiry", () => {
  const claims = createLicenseClaims({ role: "DOCTOR" }, "gen-lang-client-0473210133", 1000, 60000);
  assert.equal(claims.role, "DOCTOR");
  assert.equal(isLicenseClaimsCurrent(claims, "gen-lang-client-0473210133", 2000), true);
  assert.equal(isLicenseClaimsCurrent(claims, "another-project", 2000), false);
  assert.equal(isLicenseClaimsCurrent(claims, "gen-lang-client-0473210133", 61000), false);
});
test("missing and malformed claims fail closed", () => {
  assert.equal(isLicenseClaimsCurrent({}, "gen-lang-client-0473210133", 1), false);
  assert.equal(isLicenseClaimsCurrent({ clinicqueue_license: true, clinicqueue_project: "gen-lang-client-0473210133", clinicqueue_expires_at: "999999" }, "gen-lang-client-0473210133", 1), false);
});
test("claim creation preserves existing claims and rejects invalid input", () => {
  assert.throws(() => createLicenseClaims({}, "bad", 1000, 60000), TypeError);
  assert.throws(() => createLicenseClaims({}, "gen-lang-client-0473210133", 1000, 1), TypeError);
});
