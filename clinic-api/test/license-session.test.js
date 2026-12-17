import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveMasterLicenseResult,
  fetchAndVerifyMasterLicense,
  LicenseRejectionError,
} from "../src/license-core.js";

const BASE_ENV = {
  CLINIC_PROJECT_ID: "gen-lang-client-0473210133",
  MASTER_LICENSE_API_URL: "https://clinicqueue-license-api.billionscapital369.workers.dev",
};

test("approves active TRIAL licence and preserves actual Master expiry timestamp", () => {
  const now = Date.parse("2026-12-14T12:00:00.000Z");
  const resolved = resolveMasterLicenseResult({
    valid: true,
    status: "ACTIVE",
    licenseType: "TRIAL",
    expiresAt: "2027-03-13T10:00:49.495Z",
  }, now);

  assert.equal(resolved.licensed, true);
  assert.equal(resolved.status, "ACTIVE");
  assert.equal(resolved.licenseType, "TRIAL");
  assert.equal(resolved.expiresAt, "2027-03-13T10:00:49.495Z");
});

test("approves active LIFETIME licence with null expiry date", () => {
  const resolved = resolveMasterLicenseResult({
    valid: true,
    status: "ACTIVE",
    licenseType: "LIFETIME",
    expiresAt: "2099-01-01T00:00:00.000Z",
  }, Date.parse("2026-12-14T12:00:00.000Z"));

  assert.equal(resolved.licensed, true);
  assert.equal(resolved.status, "ACTIVE");
  assert.equal(resolved.licenseType, "LIFETIME");
  assert.equal(resolved.expiresAt, null);
});

test("rejects TRIAL licence when expiry timestamp has passed even if stale status says ACTIVE", () => {
  const now = Date.parse("2027-03-14T00:00:00.000Z");
  const resolved = resolveMasterLicenseResult({
    valid: true,
    status: "ACTIVE",
    licenseType: "TRIAL",
    expiresAt: "2027-03-13T10:00:49.495Z",
  }, now);

  assert.equal(resolved.licensed, false);
  assert.equal(resolved.status, "EXPIRED");
  assert.equal(resolved.code, "LICENSE_EXPIRED");
});

test("rejects PAUSED, EXPIRED, and NOT_FOUND Master responses with exact status codes", () => {
  const paused = resolveMasterLicenseResult({
    valid: false,
    status: "PAUSED",
    licenseType: "TRIAL",
    expiresAt: "2027-03-13T10:00:49.495Z",
  });
  assert.equal(paused.licensed, false);
  assert.equal(paused.status, "PAUSED");
  assert.equal(paused.code, "LICENSE_PAUSED");

  const expired = resolveMasterLicenseResult({
    valid: false,
    status: "EXPIRED",
    licenseType: "TRIAL",
    expiresAt: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(expired.licensed, false);
  assert.equal(expired.status, "EXPIRED");
  assert.equal(expired.code, "LICENSE_EXPIRED");

  const notFound = resolveMasterLicenseResult({
    valid: false,
    status: "NOT_FOUND",
  });
  assert.equal(notFound.licensed, false);
  assert.equal(notFound.status, "NOT_FOUND");
  assert.equal(notFound.code, "LICENSE_NOT_FOUND");
});

test("rejects mismatched client-supplied projectId without trusting frontend input", async () => {
  let fetched = false;
  await assert.rejects(
    () => fetchAndVerifyMasterLicense(BASE_ENV, {
      requestedProjectId: "other-fake-project",
      fetchImpl: async () => {
        fetched = true;
        return new Response(JSON.stringify({ valid: true, status: "ACTIVE" }), { status: 200 });
      },
    }),
    err => err instanceof LicenseRejectionError && err.message === "WRONG_PROJECT" && err.details?.status === "WRONG_PROJECT",
  );
  assert.equal(fetched, false);
});

test("handles Master Worker temporary network failure or 503 without falsely granting licence", async () => {
  await assert.rejects(
    () => fetchAndVerifyMasterLicense(BASE_ENV, {
      fetchImpl: async () => {
        throw new Error("network timeout");
      },
    }),
    err => err.message === "LICENSE_SERVICE_UNAVAILABLE",
  );

  await assert.rejects(
    () => fetchAndVerifyMasterLicense(BASE_ENV, {
      fetchImpl: async () => new Response("upstream error", { status: 503 }),
    }),
    err => err.message === "LICENSE_SERVICE_UNAVAILABLE",
  );
});

test("reflects updated Master status immediately on subsequent verification calls", async () => {
  let state = {
    valid: true,
    status: "ACTIVE",
    licenseType: "TRIAL",
    expiresAt: "2027-03-13T10:00:49.495Z",
  };
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.projectId, BASE_ENV.CLINIC_PROJECT_ID);
    return new Response(JSON.stringify(state), { status: 200 });
  };

  const first = await fetchAndVerifyMasterLicense(BASE_ENV, {
    fetchImpl: fakeFetch,
    now: Date.parse("2026-12-14T12:00:00.000Z"),
  });
  assert.equal(first.licensed, true);
  assert.equal(first.status, "ACTIVE");

  state = {
    valid: false,
    status: "PAUSED",
    licenseType: "TRIAL",
    expiresAt: "2027-03-13T10:00:49.495Z",
  };
  await assert.rejects(
    () => fetchAndVerifyMasterLicense(BASE_ENV, {
      fetchImpl: fakeFetch,
      now: Date.parse("2026-12-14T12:01:00.000Z"),
    }),
    err => err instanceof LicenseRejectionError && err.message === "LICENSE_PAUSED" && err.details?.status === "PAUSED",
  );
});
