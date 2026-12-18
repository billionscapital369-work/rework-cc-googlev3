import { readFile, open, link, unlink } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

function decodeValue(value) {
  if (!value || typeof value !== "object") return value ?? null;
  for (const key of ["stringValue","booleanValue","integerValue","doubleValue","timestampValue","referenceValue"]) {
    if (Object.hasOwn(value,key)) return value[key];
  }
  if (Object.hasOwn(value,"nullValue")) return null;
  if (Array.isArray(value.arrayValue?.values)) return value.arrayValue.values.map(decodeValue);
  if (value.mapValue?.fields) return Object.fromEntries(Object.entries(value.mapValue.fields).map(([k,v])=>[k,decodeValue(v)]));
  return null;
}
function field(document, name) {
  return name ? decodeValue(document.fields?.[name]) : null;
}
function isValidTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  return Number.isFinite(Date.parse(value));
}
function matchesPattern(collectionPath, pattern) {
  const actual=collectionPath.split("/"), expected=pattern.split("/");
  return actual.length===expected.length && expected.every((part,i)=>part.startsWith("{")&&part.endsWith("}") ? Boolean(actual[i]) : actual[i]===part);
}
function collectDocuments(collections, prefix="", output=[]) {
  for (const [collectionId, docs] of Object.entries(collections || {})) {
    if (!Array.isArray(docs)) continue;
    const collectionPath=prefix ? prefix+"/"+collectionId : collectionId;
    for (const doc of docs) {
      output.push({doc,collectionPath});
      const childPrefix=doc.sourcePath?.split("/documents/")[1];
      if (childPrefix && doc.collections) collectDocuments(doc.collections,childPrefix,output);
    }
  }
  return output;
}
export function buildReconciliationReport({authInventory,firestoreSnapshot,profileCollectionPaths,uidField,roleField,statusField,createdAtField,updatedAtField,validStatuses=["active","inactive","disabled","pending"],generatedAt}) {
  if (authInventory?.format!=="clinicqueue.firebase-auth-inventory" || firestoreSnapshot?.format!=="clinicqueue.firestore-source-snapshot") throw new Error("SOURCE_SNAPSHOT_FORMAT_INVALID");
  if (authInventory.projectId!==firestoreSnapshot.projectId) throw new Error("SOURCE_PROJECT_MISMATCH");
  if (!Array.isArray(profileCollectionPaths)||!profileCollectionPaths.length||profileCollectionPaths.some(p=>typeof p!=="string"||!p.trim())) throw new Error("PROFILE_COLLECTION_PATHS_REQUIRED");
  if (!uidField || !roleField || !statusField || !createdAtField || !updatedAtField) throw new Error("PROFILE_FIELD_MAPPING_REQUIRED");
  const authByUid=new Map(authInventory.identities.map(identity=>[identity.uid,identity]));
  const all=collectDocuments(firestoreSnapshot.collections);
  const profiles=all.filter(({collectionPath})=>profileCollectionPaths.some(pattern=>matchesPattern(collectionPath,pattern)));
  const profilesByUid=new Map(), findings=[];
  for (const {doc,collectionPath} of profiles) {
    const uid=field(doc,uidField);
    if (typeof uid!=="string"||!uid.trim()) {
      findings.push({type:"PROFILE_UID_MISSING",sourcePath:doc.sourcePath||null});
      continue;
    }
    const entry={uid,sourcePath:doc.sourcePath||null,role:field(doc,roleField),status:field(doc,statusField),createdAt:field(doc,createdAtField),updatedAt:field(doc,updatedAtField),email:field(doc,"email")};
    const list=profilesByUid.get(uid)||[]; list.push(entry); profilesByUid.set(uid,list);
    if (!authByUid.has(uid)) findings.push({type:"PROFILE_WITHOUT_AUTH_IDENTITY",uid,sourcePath:entry.sourcePath});
    if (typeof entry.role!=="string"||!entry.role.trim()) findings.push({type:"PROFILE_ROLE_MISSING",uid,sourcePath:entry.sourcePath});
    if (typeof entry.status!=="string"||!validStatuses.includes(entry.status)) findings.push({type:"PROFILE_STATUS_INVALID",uid,sourcePath:entry.sourcePath});
    if (!isValidTimestamp(entry.createdAt)) findings.push({type:"PROFILE_CREATED_AT_MISSING_OR_INVALID",uid,sourcePath:entry.sourcePath});
    if (!isValidTimestamp(entry.updatedAt)) findings.push({type:"PROFILE_UPDATED_AT_MISSING_OR_INVALID",uid,sourcePath:entry.sourcePath});
  }
  for (const identity of authInventory.identities) {
    if (!profilesByUid.has(identity.uid)) findings.push({type:"AUTH_IDENTITY_WITHOUT_PROFILE",uid:identity.uid});
    if (identity.disabled===true) findings.push({type:"AUTH_IDENTITY_DISABLED",uid:identity.uid});
  }
  for (const [uid,entries] of profilesByUid) {
    if (entries.length>1) findings.push({type:"MULTIPLE_PROFILES_FOR_UID",uid,sourcePaths:entries.map(e=>e.sourcePath)});
    const roles=[...new Set(entries.map(e=>e.role).filter(v=>typeof v==="string"&&v.trim()))].sort();
    if (roles.length>1) findings.push({type:"CONFLICTING_PROFILE_ROLES",uid,roles});
    const statuses=[...new Set(entries.map(e=>e.status).filter(v=>typeof v==="string"&&v.trim()))].sort();
    if (statuses.length>1) findings.push({type:"CONFLICTING_PROFILE_STATUSES",uid,statuses});
  }
  const emailOwners=new Map();
  for (const identity of authInventory.identities) if (identity.email) {
    const key=identity.email.trim().toLowerCase(), owners=emailOwners.get(key)||[];
    owners.push(identity.uid); emailOwners.set(key,owners);
  }
  for (const [email,uids] of emailOwners) if (uids.length>1) findings.push({type:"DUPLICATE_AUTH_EMAIL",uids:[...uids].sort()});
  const firestoreEmailOwners=new Map();
  for (const [uid,entries] of profilesByUid) for (const entry of entries) if (typeof entry.email==="string"&&entry.email.trim()) {
    const key=entry.email.trim().toLowerCase(), owners=firestoreEmailOwners.get(key)||new Set(); owners.add(uid); firestoreEmailOwners.set(key,owners);
  }
  for (const owners of firestoreEmailOwners.values()) if (owners.size>1) findings.push({type:"DUPLICATE_PROFILE_EMAIL",uids:[...owners].sort()});
  findings.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const counts={}; for (const item of findings) counts[item.type]=(counts[item.type]||0)+1;
  return {
    format:"clinicqueue.auth-firestore-reconciliation-report",formatVersion:1,
    projectId:authInventory.projectId,generatedAt:generatedAt||new Date().toISOString(),
    mode:"read-only-report",matching:"exact-uid-only",emailMergeAllowed:false,
    inputCounts:{authIdentities:authInventory.identities.length,firestoreDocuments:all.length,matchedUids:[...profilesByUid.keys()].filter(uid=>authByUid.has(uid)).length,profileDocuments:profiles.length},
    findingCounts:counts,findings
  };
}
async function saveNewFile(filePath,contents) {
  const absolute=path.resolve(filePath),relative=path.relative(process.cwd(),absolute);
  if(relative===""||(!path.isAbsolute(relative)&&relative!==".."&&!relative.startsWith(".."+path.sep))) throw new Error("OUTPUT_MUST_BE_OUTSIDE_REPOSITORY");
  const temporary=absolute+".tmp-"+process.pid,handle=await open(temporary,"wx",0o600);
  try { await handle.writeFile(contents,"utf8"); await handle.sync(); } catch(error) { await handle.close(); await unlink(temporary).catch(()=>{}); throw error; }
  await handle.close();
  try { await link(temporary,absolute); } catch(error) { await unlink(temporary).catch(()=>{}); if(error.code==="EEXIST") throw new Error("OUTPUT_ALREADY_EXISTS"); throw error; }
  await unlink(temporary);
}
async function main(args=process.argv.slice(2)) {
  const value=name=>{const i=args.indexOf("--"+name);return i<0?null:args[i+1]||null;};
  const authPath=value("auth"),firestorePath=value("firestore"),mappingPath=value("mapping"),output=value("output");
  if(!authPath||!firestorePath||!mappingPath||!output) throw new Error("USAGE: --auth AUTH_JSON --firestore FIRESTORE_JSON --mapping MAPPING_JSON --output REPORT_JSON");
  const [authInventory,firestoreSnapshot,mapping]=await Promise.all([authPath,firestorePath,mappingPath].map(file=>readFile(file,"utf8").then(JSON.parse)));
  const report=buildReconciliationReport({authInventory,firestoreSnapshot,...mapping});
  await saveNewFile(output,JSON.stringify(report,null,2)+"\n");
  process.stdout.write("Read-only reconciliation report saved. "+Object.values(report.findingCounts).reduce((a,b)=>a+b,0)+" findings; no source data changed.\n");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) main().catch(error=>{process.stderr.write("Reconciliation stopped: "+error.message+"\n");process.exitCode=1;});
