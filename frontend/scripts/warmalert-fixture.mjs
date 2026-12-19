// All writes use a new isolated DynamoDB Local table; existing demo records are read-only.
import {createRequire} from 'node:module';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../backend'),'package.json'));
const{loadEnvironment}=require('./dist/config/env.js'),{createDynamoDBDocumentClient}=require('./dist/config/dynamodb.js');
const{setupTable}=require('./dist/database/table.js'),{buildDemoData}=require('./dist/database/demo-data.js');
const{seedAuthDemoUsers}=require('./dist/database/auth-demo.js'),{createRepositories}=require('./dist/repositories/index.js');
const{createApp}=require('./dist/app.js'),{WarmAlertRepository}=require('./dist/repositories/warmalert-repository.js');
const{PickupRepository}=require('./dist/repositories/pickup-repository.js');
const{requestFingerprint}=require('./dist/services/donation-service.js');
export async function startWarmAlertFixture(){
 const table='warmgrid-test-browser-warmalert-'+randomUUID(),org='NGO-DEMO-001';
 const config=loadEnvironment({NODE_ENV:'development',AUTH_MODE:'demo',LOCAL_DEMO_AUTH_ENABLED:'true',DEMO_TOKEN_SIGNING_KEY:randomBytes(32).toString('base64'),LOG_LEVEL:'silent',
  DEMO_TOKEN_TTL_SECONDS:'900',AUTH_RATE_LIMIT_PER_MINUTE:'6000',DEMO_LOGIN_RATE_LIMIT_PER_MINUTE:'100',EMERGENCY_READ_RATE_LIMIT_PER_MINUTE:'6000',EMERGENCY_RATE_LIMIT_PER_MINUTE:'120',
  WARMALERT_ENABLED:'true',WARMALERT_TRACKING_SECRET:randomBytes(32).toString('base64url'),WARMALERT_SUBMIT_RATE_PER_HOUR:'1000',WARMALERT_TRACK_RATE_PER_MINUTE:'300',
  AI_ENGINE_ENABLED:'false',EMERGENCY_NOTIFICATIONS_ENABLED:'false',DYNAMODB_ENDPOINT:'http://127.0.0.1:8001',DYNAMODB_TABLE_NAME:table,CORS_ORIGINS:'http://127.0.0.1:15178'});
 const client=createDynamoDBDocumentClient(config),repos=createRepositories(client,table,org),reports=new WarmAlertRepository(client,table);let server;
 try{await setupTable(client,table);for(const record of buildDemoData())if(record.type==='Organization'||record.type==='User')await repos[record.type==='Organization'?'organizations':'users'].create(record.entity);
  await seedAuthDemoUsers(client,table);const now=new Date().toISOString();await repos.volunteers.create({id:'VOL-WARMALERT',organizationId:org,userId:'USR-V1',name:'Fictional Community Volunteer',status:'AVAILABLE',version:1,isDemo:true,createdAt:now,updatedAt:now});
  await repos.collectionCentres.create({id:'CC-WARMALERT',organizationId:org,name:'Fictional WarmAlert Centre',area:'North Delhi',lat:28.67,lng:77.24,status:'ACTIVE',version:1,isDemo:true,createdAt:now,updatedAt:now});
  await repos.inventory.create({id:'CC-WARMALERT_BLANKET',organizationId:org,collectionCentreId:'CC-WARMALERT',resourceType:'BLANKET',receivedQuantity:100,availableQuantity:100,reservedQuantity:0,inTransitQuantity:0,distributedQuantity:0,status:'ACTIVE',version:1,isDemo:true,createdAt:now,updatedAt:now});
  server=createApp(config).listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
  const immutable=async()=>requestFingerprint({inventory:await repos.inventory.all(),shelters:await repos.shelters.all(),allocations:await repos.allocations.all(),donations:await repos.donations.all(),deliveries:await repos.deliveries.all(),volunteers:await repos.volunteers.all()});
  return{table,origin,reports,repos,pickups:new PickupRepository(client,table,org),immutable,async close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));client.destroy()}};
 }catch(error){server?.close();client.destroy();throw error}
}
