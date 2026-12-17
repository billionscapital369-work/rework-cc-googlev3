import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHistoryEntry,
  computeDaysRemaining,
  computeNewLicenseDates,
  computeTrialExtensionExpiry,
  hasDuplicateProjectId
} from "../src/licenseAdmin.ts";

test("prevents duplicate Firebase Project ID registration", () => {
  const existing = [{ clinicProjectId: "gen-lang-client-0473210133" }];
  assert.equal(hasDuplicateProjectId(existing, " gen-lang-client-0473210133 "), true);
  assert.equal(hasDuplicateProjectId(existing, "GEN-LANG-CLIENT-0473210133"), true);
  assert.equal(hasDuplicateProjectId(existing, "another-clinic-project"), false);
});

test("computes trial dates from duration or explicit expiry date, and lifetime with null expiry", () => {
  const now = new Date("2026-06-01T10:00:00.000Z");

  const trialDuration = computeNewLicenseDates(
    {
      clinicName: "Arogya Clinic",
      clinicEmail: "admin@arogya.in",
      clinicProjectId: "clinic-arogya-01",
      licenseType: "TRIAL",
      durationDays: "30",
      startDate: "",
      expiryDate: ""
    },
    now
  );
  assert.ok(!("error" in trialDuration));
  assert.equal(computeDaysRemaining(trialDuration.expiresAt, now.getTime()), 30);

  const trialExplicit = computeNewLicenseDates(
    {
      clinicName: "Arogya Clinic",
      clinicEmail: "admin@arogya.in",
      clinicProjectId: "clinic-arogya-01",
      licenseType: "TRIAL",
      durationDays: "30",
      startDate: "2026-06-01",
      expiryDate: "2026-07-15"
    },
    now
  );
  assert.ok(!("error" in trialExplicit));
  assert.ok(trialExplicit.expiresAt !== null);

  const lifetime = computeNewLicenseDates(
    {
      clinicName: "Arogya Clinic",
      clinicEmail: "admin@arogya.in",
      clinicProjectId: "clinic-arogya-01",
      licenseType: "LIFETIME",
      durationDays: "30",
      startDate: "",
      expiryDate: ""
    },
    now
  );
  assert.ok(!("error" in lifetime));
  assert.equal(lifetime.expiresAt, null);
});

test("computes trial extension, expired reactivation, and administrative history entries", () => {
  const now = new Date("2026-06-15T10:00:00.000Z");
  const pastExpiryMs = new Date("2026-05-01T00:00:00.000Z").getTime();

  const reactivated = computeTrialExtensionExpiry({
    currentExpiryMs: pastExpiryMs,
    extraDays: 30,
    now
  });
  assert.ok(!("error" in reactivated));
  assert.ok(reactivated.expiresAt.getTime() > now.getTime());

  const entry = buildHistoryEntry({
    action: "UPGRADED_TO_LIFETIME",
    actorUid: "master-1",
    actorEmail: "owner@svanam.com",
    summary: "Upgraded to Lifetime",
    previousStatus: "ACTIVE",
    newStatus: "ACTIVE",
    previousType: "TRIAL",
    newType: "LIFETIME",
    newExpiresAt: null,
    at: now
  });
  assert.equal(entry.action, "UPGRADED_TO_LIFETIME");
  assert.equal(entry.newType, "LIFETIME");
  assert.equal(entry.newExpiresAtIso, null);
});
