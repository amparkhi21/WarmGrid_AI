// Existing compiled backend, read-only imports. Every write targets a new local test table.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const backend=process.env.WARMGRID_BACKEND_REFERENCE??path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../backend');
const require=createRequire(backend+'/package.json');
const {loadEnvironment}=require('./dist/config/env.js');
const {createDynamoDBDocumentClient}=require('./dist/config/dynamodb.js');
const {setupTable}=require('./dist/database/table.js');
const {buildDemoData,DEMO_ORGANIZATION_ID}=require('./dist/database/demo-data.js');
const {seedAuthDemoUsers}=require('./dist/database/auth-demo.js');
const {createRepositories}=require('./dist/repositories/index.js');
const {createApp}=require('./dist/app.js');
export async function startFixture(){
 const table='warmgrid-test-frontend-11-4-'+randomUUID();
 assert.ok(table.startsWith('warmgrid-test-frontend-11-4-'));
 const config=loadEnvironment({NODE_ENV:'development',AUTH_MODE:'demo',LOCAL_DEMO_AUTH_ENABLED:'true',DEMO_TOKEN_SIGNING_KEY:randomBytes(32).toString('base64'),AUTH_REQUIRED_SCOPES:'',LOG_LEVEL:'silent',AUTH_RATE_LIMIT_PER_MINUTE:'6000',DEMO_LOGIN_RATE_LIMIT_PER_MINUTE:'100',DASHBOARD_RATE_LIMIT_PER_MINUTE:'600',DYNAMODB_ENDPOINT:'http://127.0.0.1:8001',DYNAMODB_TABLE_NAME:table,AI_ENGINE_ENABLED:'false',CORS_ORIGINS:'http://localhost:5174,http://localhost:5173'});
 const client=createDynamoDBDocumentClient(config),repos=createRepositories(client,table,DEMO_ORGANIZATION_ID);let server;
 try{
  await setupTable(client,table);const records=buildDemoData();await repos.organizations.create(records.find(r=>r.type==='Organization').entity);
  for(const id of ['USR-ADMIN','USR-V1'])await repos.users.create(records.find(r=>r.type==='User'&&r.entity.id===id).entity);
  await seedAuthDemoUsers(client,table);const now=new Date().toISOString();await repos.volunteers.create({id:'VOL-114',organizationId:DEMO_ORGANIZATION_ID,userId:'USR-V1',name:'Fictional Phase 11.4 Volunteer',status:'AVAILABLE',completedDeliveryCount:0,version:1,isDemo:true,createdAt:now,updatedAt:now});
  server=createApp(config).listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;const tokens=new Map();
  const api=async(role,path,method='GET',body)=>{if(!tokens.has(role)){const response=await fetch(origin+'/api/v1/auth/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:role})});const json=await response.json();assert.equal(response.status,200,'Fixture login');tokens.set(role,json.data.accessToken)}const response=await fetch(origin+'/api/v1'+path,{method,headers:{Authorization:'Bearer '+tokens.get(role),...(body?{'Content-Type':'application/json','Idempotency-Key':randomUUID()}:{})},body:body?JSON.stringify(body):undefined});const result=await response.json();assert.ok(response.ok,method+' '+path+' '+(result.error?.code??response.status));return result.data};
  return {origin,table,api,async close(){tokens.clear();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));client.destroy()}};
 }catch(error){if(server)server.close();client.destroy();throw error}
}
