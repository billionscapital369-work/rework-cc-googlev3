import { open, link, unlink } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
const API_ROOT = "https://identitytoolkit.googleapis.com/v1/projects/";
const PAGE_SIZE = 1000;
export function createAuthReader({ projectId, accessToken, fetchImpl = fetch }) {
  if (!projectId || !accessToken) throw new Error("AUTH_EXPORT_CONFIG_REQUIRED");
  return async function readPage(pageToken = "") {
    const query = new URLSearchParams({ maxResults: String(PAGE_SIZE) });
    if (pageToken) query.set("nextPageToken", pageToken);
    const url = API_ROOT + encodeURIComponent(projectId) + "/accounts:batchGet?" + query.toString();
    const response = await fetchImpl(url, { method: "GET", headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" } });
    if (!response.ok) throw new Error("FIREBASE_AUTH_READ_FAILED:" + response.status);
    return response.json();
  };
}
function normalizeIdentity(user) {
  if (!user || typeof user.localId !== "string" || !user.localId.trim()) throw new Error("FIREBASE_AUTH_UID_MISSING");
  const providerData = Array.isArray(user.providerUserInfo) ? user.providerUserInfo.map(provider => ({
    providerId: typeof provider.providerId === "string" ? provider.providerId : null,
    providerUid: typeof provider.rawId === "string" ? provider.rawId : null
  })) : [];
  return {
    uid: user.localId,
    email: typeof user.email === "string" ? user.email : null,
    emailVerified: typeof user.emailVerified === "boolean" ? user.emailVerified : null,
    displayName: typeof user.displayName === "string" ? user.displayName : null,
    disabled: typeof user.disabled === "boolean" ? user.disabled : null,
    createdAt: typeof user.createdAt === "string" ? user.createdAt : null,
    lastSignInAt: typeof user.lastLoginAt === "string" ? user.lastLoginAt : null,
    providerData
  };
}
export async function collectAuthInventory({ projectId, readPage, exportedAt }) {
  if (!projectId || typeof readPage !== "function") throw new Error("AUTH_EXPORT_CONFIG_REQUIRED");
  const identities = [], seenUids = new Set();
  let pageToken = "", pageCount = 0;
  do {
    const page = await readPage(pageToken);
    if (!page || (page.users !== undefined && !Array.isArray(page.users))) throw new Error("FIREBASE_AUTH_RESPONSE_INVALID");
    pageCount += 1;
    for (const sourceUser of page.users || []) {
      const user = normalizeIdentity(sourceUser);
      if (seenUids.has(user.uid)) throw new Error("FIREBASE_AUTH_DUPLICATE_UID");
      seenUids.add(user.uid); identities.push(user);
    }
    pageToken = typeof page.nextPageToken === "string" ? page.nextPageToken : "";
  } while (pageToken);
  const emails = new Map();
  for (const user of identities) if (user.email) {
    const key = user.email.trim().toLowerCase(); emails.set(key, (emails.get(key) || 0) + 1);
  }
  const duplicateEmails = [...emails.entries()].filter(([, count]) => count > 1)
    .map(([email, count]) => ({ email, count })).sort((a, b) => a.email.localeCompare(b.email));
  return {
    format: "clinicqueue.firebase-auth-inventory", formatVersion: 1, projectId,
    exportedAt: exportedAt || new Date().toISOString(),
    compatibility: { migratorInput: false, credentialsIncluded: false, customClaimsIncluded: false },
    pageCount, userCount: identities.length, duplicateEmails, identities
  };
}
async function saveNewFile(filePath, contents) {
  const absolute = path.resolve(filePath), relative = path.relative(process.cwd(), absolute);
  if (relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))) throw new Error("OUTPUT_MUST_BE_OUTSIDE_REPOSITORY");
  const temporary = absolute + ".tmp-" + process.pid, handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(contents, "utf8"); await handle.sync(); }
  catch (error) { await handle.close(); await unlink(temporary).catch(() => {}); throw error; }
  await handle.close();
  try { await link(temporary, absolute); }
  catch (error) { await unlink(temporary).catch(() => {}); if (error.code === "EEXIST") throw new Error("OUTPUT_ALREADY_EXISTS"); throw error; }
  await unlink(temporary);
}
async function main(args = process.argv.slice(2), env = process.env) {
  const index = args.indexOf("--output");
  if (index < 0 || !args[index + 1]) throw new Error("USAGE: --output ABSOLUTE_PATH_OUTSIDE_REPOSITORY");
  if (!env.CLINIC_PROJECT_ID || !env.FIREBASE_AUTH_ACCESS_TOKEN) throw new Error("CLINIC_PROJECT_ID_AND_FIREBASE_AUTH_ACCESS_TOKEN_REQUIRED");
  const inventory = await collectAuthInventory({
    projectId: env.CLINIC_PROJECT_ID,
    readPage: createAuthReader({ projectId: env.CLINIC_PROJECT_ID, accessToken: env.FIREBASE_AUTH_ACCESS_TOKEN })
  });
  await saveNewFile(args[index + 1], JSON.stringify(inventory, null, 2) + "\n");
  process.stdout.write("Firebase Auth inventory saved. " + inventory.userCount + " identities inventoried; credentials and custom claims excluded.\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { process.stderr.write("Auth export stopped: " + error.message + "\n"); process.exitCode = 1; });
}
