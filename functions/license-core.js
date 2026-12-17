"use strict";
function isLicenseClaimsCurrent(claims, expectedProjectId, now = Date.now()) {
  return Boolean(claims && claims.clinicqueue_license === true &&
    claims.clinicqueue_project === expectedProjectId &&
    Number.isSafeInteger(claims.clinicqueue_expires_at) &&
    claims.clinicqueue_expires_at > now);
}
function createLicenseClaims(existingClaims, projectId, now = Date.now(), ttlMs = 20 * 60 * 1000) {
  if (typeof projectId !== "string" || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new TypeError("Invalid Firebase project ID");
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(ttlMs) || ttlMs < 60000 || ttlMs > 30 * 60 * 1000) throw new TypeError("Invalid licence claim lifetime");
  return { ...(existingClaims && typeof existingClaims === "object" ? existingClaims : {}),
    clinicqueue_license: true, clinicqueue_project: projectId,
    clinicqueue_checked_at: now, clinicqueue_expires_at: now + ttlMs };
}
module.exports = { isLicenseClaimsCurrent, createLicenseClaims };
