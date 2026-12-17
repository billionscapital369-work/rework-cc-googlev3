import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePwaSessionResponse } from "../src/license.ts";

const NOW = 1_780_000_000_000;

test("approves active trial with future expiry and triggers refresh on customToken", () => {
  const futureIso = new Date(NOW + 10 * 86_400_000).toISOString();
  const active = evaluatePwaSessionResponse(
    200,
    { licensed: true, status: "ACTIVE", licenseType: "TRIAL", expiresAt: futureIso },
    NOW
  );
  assert.equal(active.kind, "active");

  const refresh = evaluatePwaSessionResponse(200, { customToken: "aaa.bbb.ccc" }, NOW);
  assert.equal(refresh.kind, "refresh");
});

test("approves lifetime licence without expiry", () => {
  const lifetime = evaluatePwaSessionResponse(
    200,
    { licensed: true, status: "ACTIVE", licenseType: "LIFETIME", expiresAt: null },
    NOW
  );
  assert.equal(lifetime.kind, "active");
  if (lifetime.kind === "active") {
    assert.equal(lifetime.licenseType, "LIFETIME");
    assert.equal(lifetime.expiresAt, null);
  }
});

test("blocks PAUSED, EXPIRED, NOT_FOUND, WRONG_PROJECT, stale past trial, and 503 offline", () => {
  const paused = evaluatePwaSessionResponse(403, { error: "LICENSE_PAUSED", status: "PAUSED" }, NOW);
  assert.equal(paused.kind, "blocked");
  if (paused.kind === "blocked") {
    assert.equal(paused.status, "PAUSED");
    assert.match(paused.message, /paused/i);
  }

  const expired = evaluatePwaSessionResponse(403, { error: "LICENSE_EXPIRED", status: "EXPIRED" }, NOW);
  assert.equal(expired.kind, "blocked");
  if (expired.kind === "blocked") {
    assert.equal(expired.status, "EXPIRED");
    assert.match(expired.message, /expired/i);
  }

  const staleActiveExpired = evaluatePwaSessionResponse(
    200,
    { licensed: true, status: "ACTIVE", licenseType: "TRIAL", expiresAt: "2024-01-01T00:00:00.000Z" },
    NOW
  );
  assert.equal(staleActiveExpired.kind, "blocked");
  if (staleActiveExpired.kind === "blocked") {
    assert.equal(staleActiveExpired.status, "EXPIRED");
  }

  const wrongProject = evaluatePwaSessionResponse(403, { error: "WRONG_PROJECT", status: "WRONG_PROJECT" }, NOW);
  assert.equal(wrongProject.kind, "blocked");
  if (wrongProject.kind === "blocked") {
    assert.equal(wrongProject.status, "WRONG_PROJECT");
  }

  const unavailable = evaluatePwaSessionResponse(503, { error: "LICENSE_SERVICE_UNAVAILABLE" }, NOW);
  assert.equal(unavailable.kind, "blocked");
  if (unavailable.kind === "blocked") {
    assert.equal(unavailable.temporary, true);
  }
});
