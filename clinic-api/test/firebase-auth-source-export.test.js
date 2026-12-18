import test from "node:test";
import assert from "node:assert/strict";
import { collectAuthInventory, createAuthReader } from "../scripts/firebase-auth-source-export.mjs";
test("paginates and exports only approved identity fields", async () => {
  const calls = [], pages = [
    { users: [{ localId:"uid-1",email:"one@example.com",emailVerified:true,displayName:"One",disabled:false,createdAt:"1700000000000",lastLoginAt:"1700000001000",providerUserInfo:[{providerId:"google.com",rawId:"google-uid-1",email:"one@example.com"}],passwordHash:"secret",passwordSalt:"secret",customAttributes:"role",mfaInfo:[{secret:"x"}],refreshToken:"secret",validSince:"secret" }], nextPageToken:"page-2" },
    { users: [{ localId:"uid-2",email:"two@example.com",emailVerified:false,disabled:true,createdAt:"1700000002000" }] }
  ];
  const inventory = await collectAuthInventory({ projectId:"test-project",exportedAt:"2026-01-01T00:00:00.000Z",readPage:async token=>{calls.push(token);return pages[calls.length-1];} });
  assert.deepEqual(calls,["","page-2"]); assert.equal(inventory.userCount,2); assert.equal(inventory.pageCount,2);
  assert.equal(inventory.identities[0].uid,"uid-1"); assert.equal(inventory.identities[0].createdAt,"1700000000000");
  assert.deepEqual(inventory.identities[0].providerData,[{providerId:"google.com",providerUid:"google-uid-1"}]);
  assert.equal(inventory.identities[1].disabled,true); assert.equal(inventory.compatibility.migratorInput,false);
  const serialized=JSON.stringify(inventory);
  for(const key of ["passwordHash","passwordSalt","customAttributes","mfaInfo","refreshToken","validSince"]) assert.equal(serialized.includes(key),false);
});
test("reports duplicate normalized emails without merging identities",async()=>{
  const result=await collectAuthInventory({projectId:"p",readPage:async()=>({users:[{localId:"a",email:"Same@example.com"},{localId:"b",email:"same@EXAMPLE.com"}]})});
  assert.equal(result.identities.length,2); assert.deepEqual(result.duplicateEmails,[{email:"same@example.com",count:2}]);
});
test("supports an empty directory",async()=>{
  const result=await collectAuthInventory({projectId:"p",readPage:async()=>({users:[]})});
  assert.equal(result.userCount,0); assert.deepEqual(result.identities,[]);
});
test("rejects duplicate UIDs and malformed records",async()=>{
  await assert.rejects(()=>collectAuthInventory({projectId:"p",readPage:async()=>({users:[{localId:"same"},{localId:"same"}]})}),/FIREBASE_AUTH_DUPLICATE_UID/);
  await assert.rejects(()=>collectAuthInventory({projectId:"p",readPage:async()=>({users:[{email:"x"}]})}),/FIREBASE_AUTH_UID_MISSING/);
});
test("uses read-only GET endpoint with documented pagination parameters",async()=>{
  let request; const reader=createAuthReader({projectId:"test project",accessToken:"token",fetchImpl:async(url,options)=>{request={url:String(url),options};return{ok:true,json:async()=>({users:[],nextPageToken:"next"})};}});
  const page=await reader("cursor value"), url=new URL(request.url);
  assert.equal(request.options.method,"GET"); assert.equal(request.options.headers.Authorization,"Bearer token");
  assert.equal(url.pathname,"/v1/projects/test%20project/accounts:batchGet"); assert.equal(url.searchParams.get("maxResults"),"1000");
  assert.equal(url.searchParams.get("nextPageToken"),"cursor value"); assert.deepEqual(page.users,[]);
});
test("does not expose response bodies in API errors",async()=>{
  const reader=createAuthReader({projectId:"p",accessToken:"token",fetchImpl:async()=>({ok:false,status:403})});
  await assert.rejects(()=>reader(""),error=>error.message==="FIREBASE_AUTH_READ_FAILED:403");
});
test("rejects malformed page payloads",async()=>{
  await assert.rejects(()=>collectAuthInventory({projectId:"p",readPage:async()=>({users:"bad"})}),/FIREBASE_AUTH_RESPONSE_INVALID/);
});
