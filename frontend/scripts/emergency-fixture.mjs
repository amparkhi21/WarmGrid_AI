// Every write is confined to a newly named DynamoDB Local verification table.
import {createRequire} from 'node:module';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../backend');
const require=createRequire(path.join(backend,'package.json'));
const{loadEnvironment}=require('./dist/config/env.js'),{createDynamoDBDocumentClient}=require('./dist/config/dynamodb.js');
const{setupTable}=require('./dist/database/table.js'),{seedDemoData}=require('./dist/database/seed.js'),{seedAuthDemoUsers}=require('./dist/database/auth-demo.js');
const{seedDemoManagerAssignment}=require('./dist/database/management-demo.js'),{createRepositories}=require('./dist/repositories/index.js');
const{EmergencyRepository}=require('./dist/repositories/emergency-repository.js'),{createApp}=require('./dist/app.js');
const{requestFingerprint}=require('./dist/services/donation-service.js');
export async function startEmergencyFixture(){
  const table='warmgrid-test-browser-emergencies-'+randomUUID();assert.ok(table.startsWith('warmgrid-test-browser-emergencies-'));
  const config=loadEnvironment({NODE_ENV:'development',AUTH_MODE:'demo',LOCAL_DEMO_AUTH_ENABLED:'true',DEMO_TOKEN_SIGNING_KEY:randomBytes(32).toString('base64'),DEMO_TOKEN_TTL_SECONDS:'900',
    LOG_LEVEL:'silent',AUTH_RATE_LIMIT_PER_MINUTE:'6000',DEMO_LOGIN_RATE_LIMIT_PER_MINUTE:'100',EMERGENCY_RATE_LIMIT_PER_MINUTE:'120',EMERGENCY_READ_RATE_LIMIT_PER_MINUTE:'6000',
    DYNAMODB_ENDPOINT:'http://127.0.0.1:8001',DYNAMODB_TABLE_NAME:table,AI_ENGINE_ENABLED:'false',EMERGENCY_NOTIFICATIONS_ENABLED:'false',CORS_ORIGINS:'http://127.0.0.1:15177'});
  const client=createDynamoDBDocumentClient(config),repos=createRepositories(client,table,'NGO-DEMO-001'),emergencies=new EmergencyRepository(client,table,'NGO-DEMO-001');let server;
  try{
    await setupTable(client,table);await seedDemoData(client,table);await seedAuthDemoUsers(client,table);await seedDemoManagerAssignment(client,config);
    server=createApp(config).listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port,tokens=new Map();
    const immutable=async()=>requestFingerprint({shelters:await repos.shelters.all(),inventory:await repos.inventory.all(),donations:await repos.donations.all(),allocations:await repos.allocations.all(),deliveries:await repos.deliveries.all()});
    const api=async(role,url,method='GET',body)=>{
      if(!tokens.has(role)){const response=await fetch(origin+'/api/v1/auth/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identityId:role})});assert.equal(response.status,200);tokens.set(role,(await response.json()).data.accessToken)}
      const response=await fetch(origin+'/api/v1'+url,{method,headers:{Authorization:'Bearer '+tokens.get(role),...(body?{'Content-Type':'application/json','Idempotency-Key':randomUUID()}:{})},...(body?{body:JSON.stringify(body)}:{})});
      return{status:response.status,body:await response.json()};
    };
    return{table,origin,config,repos,emergencies,api,immutable,async close(){tokens.clear();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));client.destroy()}};
  }catch(error){server?.close();client.destroy();throw error}
}
