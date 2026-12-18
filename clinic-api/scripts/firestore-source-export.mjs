import { open, link, unlink } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SENSITIVE_COLLECTION_IDS = new Set(["patientTokens"]);

export function createReader({ projectId, databaseId, accessToken, fetchImpl = fetch }) {
  const root = "https://firestore.googleapis.com/v1/projects/" +
    encodeURIComponent(projectId) + "/databases/" + encodeURIComponent(databaseId) + "/documents/";
  const headers = { Authorization: "Bearer " + accessToken };
  const readPage = async pathName => {
    const response = await fetchImpl(root + pathName, { method: "GET", headers });
    if (!response.ok) throw new Error("FIRESTORE_READ_FAILED:" + response.status);
    return response.json();
  };
  readPage.listCollectionIds = async (documentPath, pageToken = "") => {
    const parent = documentPath ? root + documentPath : root.replace(/\/$/, "");
    const body = { pageSize: 1000 };
    if (pageToken) body.pageToken = pageToken;
    const response = await fetchImpl(parent + ":listCollectionIds", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error("FIRESTORE_COLLECTION_DISCOVERY_FAILED:" + response.status);
    return response.json();
  };
  return readPage;
}

async function allDocs(readPage, collectionPath) {
  const docs = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({ pageSize: "1000" });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await readPage(collectionPath + "?" + params.toString());
    for (const doc of page.documents || []) {
      const id = doc.name?.split("/").pop();
      if (!id) throw new Error("FIRESTORE_DOCUMENT_NAME_MISSING");
      docs.push({
        id, sourcePath: doc.name, createTime: doc.createTime ?? null,
        updateTime: doc.updateTime ?? null, fields: doc.fields || {}
      });
    }
    pageToken = page.nextPageToken || "";
  } while (pageToken);
  return docs;
}

async function allCollectionIds(readPage, documentPath) {
  if (typeof readPage.listCollectionIds !== "function") {
    throw new Error("FIRESTORE_COLLECTION_DISCOVERY_REQUIRED");
  }
  const ids = [];
  let pageToken = "";
  do {
    const page = await readPage.listCollectionIds(documentPath, pageToken);
    ids.push(...(page.collectionIds || []));
    pageToken = page.nextPageToken || "";
  } while (pageToken);
  return ids.sort();
}

async function collectDocumentSubcollections(readPage, docs) {
  for (const doc of docs) {
    const documentPath = doc.sourcePath.split("/documents/")[1];
    if (!documentPath) throw new Error("FIRESTORE_DOCUMENT_PATH_INVALID");
    const childCollections = await collectCollections(readPage, documentPath);
    doc.collections = childCollections.collections;
    doc.collectionInventory = childCollections.inventory;
  }
}

async function collectCollections(readPage, parentPath) {
  const collections = {};
  const inventory = {};
  const ids = await allCollectionIds(readPage, parentPath);
  for (const collectionId of ids) {
    if (SENSITIVE_COLLECTION_IDS.has(collectionId)) {
      collections[collectionId] = null;
      inventory[collectionId] = { documentCount: null, status: "excluded_sensitive" };
      continue;
    }
    const collectionPath = parentPath ? parentPath + "/" + collectionId : collectionId;
    const docs = await allDocs(readPage, collectionPath);
    await collectDocumentSubcollections(readPage, docs);
    collections[collectionId] = docs;
    inventory[collectionId] = { documentCount: docs.length, status: "read" };
  }
  return { collections, inventory };
}

export async function collectSnapshot({ projectId, databaseId, readPage, exportedAt }) {
  if (!projectId || !databaseId || typeof readPage !== "function" ||
      typeof readPage.listCollectionIds !== "function") throw new Error("EXPORT_CONFIG_REQUIRED");
  const discovered = await collectCollections(readPage, "");
  return {
    format: "clinicqueue.firestore-source-snapshot", formatVersion: 2,
    projectId, databaseId, exportedAt: exportedAt || new Date().toISOString(),
    compatibility: {
      migratorInput: false, firebaseAuthUsersIncluded: false,
      collectionDiscovery: "recursive", patientTokensIncluded: false
    },
    collectionInventory: discovered.inventory,
    collections: discovered.collections,
    // Preserve the established top-level accessors for known application collections.
    platformAdmins: discovered.collections.platformAdmins ?? [],
    clinics: discovered.collections.clinics ?? []
  };
}

async function saveNewFile(filePath, contents) {
  const absolute = path.resolve(filePath);
  const relative = path.relative(process.cwd(), absolute);
  if (relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))) {
    throw new Error("OUTPUT_MUST_BE_OUTSIDE_REPOSITORY");
  }
  const temporary = absolute + ".tmp-" + process.pid;
  const handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(contents, "utf8"); await handle.sync(); }
  catch (error) { await handle.close(); await unlink(temporary).catch(() => {}); throw error; }
  await handle.close();
  try { await link(temporary, absolute); }
  catch (error) {
    await unlink(temporary).catch(() => {});
    if (error.code === "EEXIST") throw new Error("OUTPUT_ALREADY_EXISTS");
    throw error;
  }
  await unlink(temporary);
}

async function main(args = process.argv.slice(2), env = process.env) {
  const index = args.indexOf("--output");
  if (index < 0 || !args[index + 1]) throw new Error("USAGE: --output ABSOLUTE_PATH_OUTSIDE_REPOSITORY");
  if (!env.CLINIC_PROJECT_ID || !env.FIRESTORE_ACCESS_TOKEN) {
    throw new Error("CLINIC_PROJECT_ID_AND_FIRESTORE_ACCESS_TOKEN_REQUIRED");
  }
  const databaseId = env.FIRESTORE_DATABASE_ID || "(default)";
  const readPage = createReader({
    projectId: env.CLINIC_PROJECT_ID, databaseId, accessToken: env.FIRESTORE_ACCESS_TOKEN
  });
  const snapshot = await collectSnapshot({ projectId: env.CLINIC_PROJECT_ID, databaseId, readPage });
  await saveNewFile(args[index + 1], JSON.stringify(snapshot, null, 2) + "\n");
  process.stdout.write("Snapshot saved. Recursive collection inventory complete; patientTokens excluded; Firebase Auth users not included.\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { process.stderr.write("Export stopped: " + error.message + "\n"); process.exitCode = 1; });
}
