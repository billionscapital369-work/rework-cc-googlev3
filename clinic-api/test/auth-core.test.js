import test from "node:test";
import assert from "node:assert/strict";
import { PROJECT_ID, ISSUER, validateFirebaseClaims, isClinicRole, corsHeaders, createLicensedCustomToken, isLicenseClaimsCurrent } from "../src/auth-core.js";
import { generateKeyPairSync } from "node:crypto";
import { importSPKI, jwtVerify } from "jose";

const now = 1_800_000_000;
const valid = { iss: ISSUER, aud: PROJECT_ID, sub: "uid-123", exp: now + 300, iat: now - 10, auth_time: now - 20 };

test("accepts a correctly scoped, unexpired Firebase identity", () => {
  assert.equal(validateFirebaseClaims(valid, now).uid, "uid-123");
});
test("rejects wrong project, issuer, expired tokens and missing subject", () => {
  for (const claims of [
    { ...valid, aud: "another-project" }, { ...valid, iss: "https://evil.invalid" },
    { ...valid, exp: now }, { ...valid, sub: "" }
  ]) assert.throws(() => validateFirebaseClaims(claims, now));
});
test("owner and explicit clinic roles are scoped to their own UID lists", () => {
  const clinic = { ownerUid: "owner", doctorUids: ["doc"], receptionistUids: ["front"] };
  assert.equal(isClinicRole(clinic, "owner", []), true);
  assert.equal(isClinicRole(clinic, "doc", ["doctor"]), true);
  assert.equal(isClinicRole(clinic, "front", ["receptionist"]), true);
  assert.equal(isClinicRole(clinic, "stranger", ["doctor", "receptionist"]), false);
  assert.equal(isClinicRole(clinic, "doc", ["receptionist"]), false);
});
test("browser CORS is allowlisted; native clients without Origin remain supported", () => {
  const allowed = new Request("https://api.invalid", { headers: { Origin: "https://gen-lang-client-0473210133.web.app" } });
  const denied = new Request("https://api.invalid", { headers: { Origin: "https://attacker.invalid" } });
  assert.equal(corsHeaders(allowed, "https://gen-lang-client-0473210133.web.app")["Access-Control-Allow-Origin"],
    "https://gen-lang-client-0473210133.web.app");
  assert.throws(() => corsHeaders(denied, "https://gen-lang-client-0473210133.web.app"));
  assert.equal(corsHeaders(new Request("https://api.invalid"), "https://gen-lang-client-0473210133.web.app").Vary, "Origin");
});

test("issues a project-scoped Firebase custom token carrying time-limited licence claims", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048, privateKeyEncoding: { type:"pkcs8", format:"pem" },
    publicKeyEncoding: { type:"spki", format:"pem" }
  });
  const token = await createLicensedCustomToken({
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email:"clinic-api@test-project.iam.gserviceaccount.com", private_key:privateKey })
  }, "uid-licensed", now * 1000);
  const key = await importSPKI(publicKey, "RS256");
  const { payload } = await jwtVerify(token, key, {
    issuer:"clinic-api@test-project.iam.gserviceaccount.com",
    audience:"https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit"
  });
  assert.equal(payload.uid, "uid-licensed");
  assert.equal(payload.claims.clinicqueue_license, true);
  assert.equal(payload.claims.clinicqueue_project, PROJECT_ID);
  assert.equal(isLicenseClaimsCurrent(payload.claims, now * 1000), true);
  assert.equal(isLicenseClaimsCurrent(payload.claims, now * 1000 + 20 * 60 * 1000), false);
});
