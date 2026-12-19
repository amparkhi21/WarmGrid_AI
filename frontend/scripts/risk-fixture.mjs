// Verification only. Backend imports are read-only; writes use a fresh local table.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
const require=createRequire(path.join(process.env.WARMGRID_BACKEND_REFERENCE??path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../backend'),'package.json'));
const {loadEnvironment}=require('./dist/config/env.js'),{createDynamoDBDocumentClient}=require('./dist/config/dynamodb.js');
const {setupTable}=require('./dist/database/table.js'),{seedDemoData}=require('./dist/database/seed.js'),{seedAuthDemoUsers}=require('./dist/database/auth-demo.js');
const {seedDemoManagerAssignment}=require('./dist/database/management-demo.js'),{enrichDemoRisk}=require('./dist/database/demo-risk.js');
const {createRepositories}=require('./dist/repositories/index.js'),{createApp}=require('./dist/app.js'),{requestFingerprint}=require('./dist/services/donation-service.js');
const {ScanCommand}=require('@aws-sdk/lib-dynamodb');
function config(table){return loadEnvironment({NODE_ENV:'development',LOG_LEVEL:'silent',AUTH_MODE:'demo',LOCAL_DEMO_AUTH_ENABLED:'true',DEMO_TOKEN_SIGNING_KEY:randomBytes(32).toString('base64'),AI_RECOMMENDATION_SIGNING_KEY:randomBytes(32).toString('base64'),AUTH_RATE_LIMIT_PER_MINUTE:'6000',DEMO_LOGIN_RATE_LIMIT_PER_MINUTE:'100',AI_RATE_LIMIT_PER_MINUTE:'300',DASHBOARD_RATE_LIMIT_PER_MINUTE:'600',AI_ENGINE_ENABLED:'true',AI_ENGINE_URL:'http://127.0.0.1:8002',AI_ENGINE_TIMEOUT_MS:'60000',DYNAMODB_ENDPOINT:'http://127.0.0.1:8001',DYNAMODB_TABLE_NAME:table,CORS_ORIGINS:'http://localhost:5174'})}
export async function originalFingerprint(){
 const client=createDynamoDBDocumentClient(config('warmgrid-local'));try{const rows=[];let cursor;do{const result=await client.send(new ScanCommand({TableName:'warmgrid-local',ConsistentRead:true,...(cursor?{ExclusiveStartKey:cursor}:{})}));rows.push(...result.Items??[]);cursor=result.LastEvaluatedKey}while(cursor);rows.sort((a,b)=>(a.PK+':'+a.SK).localeCompare(b.PK+':'+b.SK));return {count:rows.length,fingerprint:requestFingerprint(rows)}}finally{client.destroy()}
}
export async function startRiskFixture(){
 const table='warmgrid-test-frontend-115c-'+randomUUID(),settings=config(table),client=createDynamoDBDocumentClient(settings);
 if(!table.startsWith('warmgrid-test-frontend-115c-'))throw Error('Only a new isolated fixture table is allowed');
 let server;try{
 await setupTable(client,table);await seedDemoData(client,table);await seedAuthDemoUsers(client,table);await seedDemoManagerAssignment(client,settings);
 await enrichDemoRisk(client,settings,true);
 const repos=createRepositories(client,table,'NGO-DEMO-001');
 server=createApp(settings).listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port,tokens=new Map();
 async function api(path,method='GET',body){if(!tokens.has('admin')){const login=await fetch(origin+'/api/v1/auth/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:'ngo-admin'})}).then(r=>r.json());tokens.set('admin',login.data.accessToken)}
 const response=await fetch(origin+'/api/v1'+path,{method,headers:{Authorization:'Bearer '+tokens.get('admin'),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw Error(path+': '+response.status+' '+JSON.stringify(result));return result.data}
 async function immutable(){return requestFingerprint({inventory:await repos.inventory.all(),donations:await repos.donations.all(),allocations:await repos.allocations.all(),deliveries:await repos.deliveries.all(),users:await repos.users.all(),volunteers:await repos.volunteers.all(),shelters:(await repos.shelters.all()).filter(s=>/^SH-10[1-5]$/.test(s.id))})}
 return {table,origin,api,immutable,async close(){tokens.clear();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));client.destroy()}};
 }catch(error){if(server)server.close();client.destroy();throw error}
}
