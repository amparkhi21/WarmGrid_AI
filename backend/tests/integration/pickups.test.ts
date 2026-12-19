import {randomUUID} from 'node:crypto';
import request from 'supertest';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {createApp} from '../../src/app';
import {AuthService} from '../../src/auth/service';
import {createDynamoDBDocumentClient} from '../../src/config/dynamodb';
import {setupTable} from '../../src/database/table';
import {buildDemoData,DEMO_ORGANIZATION_ID} from '../../src/database/demo-data';
import {seedAuthDemoUsers} from '../../src/database/auth-demo';
import {createRepositories} from '../../src/repositories';
import {PickupRepository} from '../../src/repositories/pickup-repository';
import {PickupService} from '../../src/services/pickup-service';
import {DeliveryWorkflowRepository} from '../../src/repositories/delivery-workflow-repository';
import {DeliveryService} from '../../src/services/delivery-service';
import {demoConfig} from '../helpers/auth';
import type {Pickup} from '../../src/models/pickup';
const org=DEMO_ORGANIZATION_ID,table='warmgrid-test-pickups-'+randomUUID(),config=demoConfig({DYNAMODB_TABLE_NAME:table,AUTH_RATE_LIMIT_PER_MINUTE:'6000',DEMO_LOGIN_RATE_LIMIT_PER_MINUTE:'100',EMERGENCY_READ_RATE_LIMIT_PER_MINUTE:'6000',EMERGENCY_RATE_LIMIT_PER_MINUTE:'120',AI_ENGINE_ENABLED:'false'});
const client=createDynamoDBDocumentClient(config),repos=createRepositories(client,table,org),store=new PickupRepository(client,table,org),service=new PickupService(config,tenant=>new PickupRepository(client,table,tenant)),auth=new AuthService(config),app=createApp(config,undefined,auth),base='/api/v1/pickups',tokens:Record<string,string>={};
const body=(patch:object={})=>({donorName:'Fictional Pickup Contact',contactNumber:'+91 98765 43210',address:'12 Fictional Private Street, Door 3',city:'Delhi',landmark:'Fictional public library',preferredAt:new Date(Date.now()+86400000).toISOString(),items:[{resourceType:'SWEATER',quantity:10,condition:'GOOD'},{resourceType:'BLANKET',quantity:4,condition:'NEW'}],instructions:'Fictional isolated test; no real address or telephone.',confirmed:true,...patch});
const get=(path='',role='ngo-admin')=>request(app).get(base+path).set('Authorization','Bearer '+tokens[role]);
const create=(data=body(),key=randomUUID(),role='donor')=>request(app).post(base).set('Authorization','Bearer '+tokens[role]).set('Idempotency-Key',key).send(data);
const act=(p:Pick<Pickup,'id'|'version'>,name:string,extra:object={},role='ngo-admin',key=randomUUID())=>request(app).patch(base+'/'+p.id+'/'+name).set('Authorization','Bearer '+tokens[role]).set('Idempotency-Key',key).send({version:p.version,confirmed:true,note:'Fictional isolated pickup coordination note.',...extra});
async function step(p:Pickup,name:string,extra:object={},role='ngo-admin'){const r=await act(p,name,extra,role);expect(r.status,JSON.stringify(r.body)).toBe(200);return r.body.data as Pickup}
async function open(){const r=await create();expect(r.status).toBe(201);return r.body.data as Pickup}
async function handoff(){let p=await open();p=await step(p,'accept',{collectionCentreId:'CC-PICKUP'});p=await step(p,'assign',{volunteerId:'VOL-PICKUP'});p=await step(p,'accept-assignment',{},'volunteer');p=await step(p,'on-the-way',{},'volunteer');p=await step(p,'collect',{collected:[{resourceType:'SWEATER',quantity:10},{resourceType:'BLANKET',quantity:4}]},'volunteer');p=await step(p,'handoff',{},'volunteer');return step(p,'receive')}
const inspection=[{resourceType:'SWEATER',collectedQuantity:10,acceptedQuantity:8,rejectedQuantity:2,rejectionReason:'Damaged fabric at inspection'},{resourceType:'BLANKET',collectedQuantity:4,acceptedQuantity:3,rejectedQuantity:1,rejectionReason:'Damaged lining'}];
beforeAll(async()=>{console.info('Pickup integration isolated table retained: '+table);await setupTable(client,table);for(const r of buildDemoData())if(r.type==='Organization'||r.type==='User')await repos[r.type==='Organization'?'organizations':'users'].create(r.entity as never);await seedAuthDemoUsers(client,table);const now=new Date().toISOString();await repos.collectionCentres.create({id:'CC-PICKUP',organizationId:org,name:'Fictional Pickup Centre',area:'North Delhi',address:'1 Fictional Centre Road',city:'Delhi',lat:28.67,lng:77.24,status:'ACTIVE',version:1,isDemo:true,createdAt:now,updatedAt:now});await repos.volunteers.create({id:'VOL-PICKUP',organizationId:org,userId:'USR-V1',name:'Fictional Pickup Volunteer',status:'AVAILABLE',version:1,isDemo:true,createdAt:now,updatedAt:now});await repos.inventory.create({id:'CC-PICKUP_SWEATER',organizationId:org,collectionCentreId:'CC-PICKUP',resourceType:'SWEATER',receivedQuantity:100,availableQuantity:100,reservedQuantity:0,inTransitQuantity:0,distributedQuantity:0,status:'ACTIVE',version:1,isDemo:true,createdAt:now,updatedAt:now});for(const role of ['donor','ngo-admin','volunteer','shelter-manager']){const r=await request(app).post('/api/v1/auth/demo-login').send({identityId:role});expect(r.status).toBe(200);tokens[role]=r.body.data.accessToken}});
afterAll(()=>client.destroy());
describe('WarmPickup isolated authenticated workflow',()=>{
 it('requires donor authentication, valid future times and bounded unique resource lines',async()=>{
  expect((await request(app).post(base).send(body())).status).toBe(401);
  for(const role of ['ngo-admin','volunteer','shelter-manager'])expect((await create(body(),randomUUID(),role)).status).toBe(403);
  for(const patch of [{preferredAt:new Date(Date.now()-60000).toISOString()},{preferredAt:new Date(Date.now()+300*86400000).toISOString()},{contactNumber:'123'},{organizationId:'OTHER'},{donorId:'OTHER'},{volunteerId:'VOL-PICKUP'},{items:[{resourceType:'SWEATER',quantity:0,condition:'GOOD'}]},{items:[{resourceType:'SWEATER',quantity:1,condition:'GOOD'},{resourceType:'SWEATER',quantity:2,condition:'GOOD'}]}])expect((await create(body(patch))).status).toBe(400);
 });
 it('persists requests idempotently without creating donations or changing stock',async()=>{
  const data=body(),key=randomUUID(),before=await repos.inventory.all(),donations=await repos.donations.all(),first=await create(data,key),again=await create(data,key);expect(first.status).toBe(201);expect(again.body.data.id).toBe(first.body.data.id);expect(again.body.data.version).toBe(1);expect((await create({...data,city:'Mumbai'},key)).status).toBe(409);expect(await repos.inventory.all()).toEqual(before);expect(await repos.donations.all()).toEqual(donations);
 });
 it('keeps donor contact details out of opportunities and denies unassigned and tenant-mismatched private access',async()=>{
  let p=await open();p=await step(p,'accept',{collectionCentreId:'CC-PICKUP'});const opportunities=(await get('','volunteer')).body.data.opportunities;const minimal=opportunities.find((x:{id:string})=>x.id===p.id);expect(minimal).toBeDefined();for(const key of ['donorName','contactNumber','address','landmark','instructions','history','donorId'])expect(minimal).not.toHaveProperty(key);
  expect((await get('/'+p.id,'volunteer')).status).toBe(404);expect((await get('','shelter-manager')).status).toBe(403);
  const admin=await auth.authenticate(tokens['ngo-admin']!),donor=await auth.authenticate(tokens.donor!);await expect(service.get({...admin,organizationId:'FOREIGN'},p.id)).rejects.toMatchObject({statusCode:404});await expect(service.get({...donor,userId:'OTHER-DONOR'},p.id)).rejects.toMatchObject({statusCode:404});expect((await service.list({...admin,organizationId:'FOREIGN'})).items).toHaveLength(0);
  expect((await act(p,'cancel',{},'donor')).status).toBe(200);
 });
 it('prevents concurrent duplicate claims and reserves the existing volunteer work guard',async()=>{
  let p=await open();p=await step(p,'accept',{collectionCentreId:'CC-PICKUP'});const results=await Promise.all(Array.from({length:4},()=>act(p,'claim',{},'volunteer')));expect(results.filter(r=>r.status===200)).toHaveLength(1);expect(results.filter(r=>r.status===409)).toHaveLength(3);p=results.find(r=>r.status===200)!.body.data;
  expect((await new DeliveryWorkflowRepository(client,table,org).assignment('USR-V1'))).toBe(p.id);const profile=(await repos.volunteers.get('VOL-PICKUP'))!,actor=await auth.authenticate(tokens.volunteer!);
  await expect(new DeliveryService(config).availability(actor,{version:profile.version,availability:'OFFLINE'},randomUUID(),'pickup-test')).rejects.toMatchObject({statusCode:409});
  let second=await open();second=await step(second,'accept',{collectionCentreId:'CC-PICKUP'});expect((await act(second,'claim',{},'volunteer')).status).toBe(409);
  const own=(await get('/'+p.id,'volunteer')).body.data;expect(own.address).toBe(p.address);expect(own.contactNumber).toBe(p.contactNumber);
  expect((await act(p,'cancel',{},'donor')).status).toBe(200);expect((await new DeliveryWorkflowRepository(client,table,org).assignment('USR-V1'))).toBeUndefined();expect((await get('/'+p.id,'volunteer')).body.data.contactNumber).toBeNull();await act(second,'cancel',{},'donor');
 });
 it('supports rejection and safe cancellation without crediting inventory',async()=>{
  const before=await repos.inventory.all(),p=await open();expect((await act(p,'reject',{note:'No collection capacity is available.'})).status).toBe(200);expect((await act(p,'accept',{collectionCentreId:'CC-PICKUP'})).status).toBe(409);expect((await get('/'+p.id,'donor')).body.data.status).toBe('REJECTED');const q=await open();expect((await act(q,'cancel',{note:'My preferred pickup plan has changed.'},'donor')).status).toBe(200);expect(await repos.inventory.all()).toEqual(before);
 });
 it('completes collection, staff receipt and partial inspection with accepted stock credited once across multiple resources',async()=>{
  const before=await repos.inventory.all();let p=await open();p=await step(p,'accept',{collectionCentreId:'CC-PICKUP'});p=await step(p,'assign',{volunteerId:'VOL-PICKUP'});expect((await act(p,'on-the-way',{},'volunteer')).status).toBe(409);p=await step(p,'accept-assignment',{},'volunteer');p=await step(p,'on-the-way',{},'volunteer');expect((await act(p,'cancel',{},'donor')).status).toBe(409);p=await step(p,'collect',{collected:[{resourceType:'SWEATER',quantity:10},{resourceType:'BLANKET',quantity:4}]},'volunteer');p=await step(p,'handoff',{},'volunteer');expect(await repos.inventory.all()).toEqual(before);
  expect((await act(p,'inspect',{inspection})).status).toBe(409);p=await step(p,'receive');expect(await repos.inventory.all()).toEqual(before);expect((await act(p,'inspect',{inspection},'donor')).status).toBe(403);
  const key=randomUUID(),results=await Promise.all(Array.from({length:4},()=>act(p,'inspect',{inspection},'ngo-admin',key)));expect(results.every(r=>r.status===200)).toBe(true);expect(new Set(results.map(r=>r.body.data.version)).size).toBe(1);const completed=results[0]!.body.data as Pickup;expect(completed.status).toBe('COMPLETED');expect(completed.donationIds).toHaveLength(2);
  expect((await repos.inventory.get('CC-PICKUP_SWEATER'))?.availableQuantity).toBe(before.find(i=>i.resourceType==='SWEATER')!.availableQuantity+8);expect((await repos.inventory.get('CC-PICKUP_BLANKET'))?.availableQuantity).toBe((before.find(i=>i.resourceType==='BLANKET')?.availableQuantity??0)+3);
  for(const id of completed.donationIds){const d=await repos.donations.get(id);expect(d?.status).toBe('RECEIVED');expect(d?.donorId).toBe((await auth.authenticate(tokens.donor!)).userId)}
  expect((await get('/'+p.id,'donor')).body.data.inspection[0]).toMatchObject({collectedQuantity:10,acceptedQuantity:8,rejectedQuantity:2});expect((await get('/'+p.id,'volunteer')).body.data.address).toBeNull();expect((await act(p,'inspect',{inspection})).status).toBe(409);
 });
 it('rejects unbalanced or unexplained inspections atomically and permits a fully rejected pickup without new stock',async()=>{
  const p=await handoff(),before=await repos.inventory.all(),donations=await repos.donations.all();for(const lines of [[{...inspection[0]!,acceptedQuantity:9},inspection[1]!],[{...inspection[0]!,rejectionReason:''},inspection[1]!],[inspection[0]!,inspection[0]!]])expect((await act(p,'inspect',{inspection:lines})).status).toBe(400);
  expect(await repos.inventory.all()).toEqual(before);expect(await repos.donations.all()).toEqual(donations);const rejected=await step(p,'inspect',{inspection:inspection.map(line=>({...line,acceptedQuantity:0,rejectedQuantity:line.collectedQuantity,rejectionReason:'Items were unusable after inspection'}))});expect(rejected.status).toBe('COMPLETED');expect(rejected.donationIds).toHaveLength(0);expect(await repos.inventory.all()).toEqual(before);
 });
 it('rejects inactive volunteers and cross-tenant centres before any assignment or stock operation',async()=>{
  const p=await open();expect((await act(p,'accept',{collectionCentreId:'FOREIGN-CENTRE'})).status).toBe(400);const accepted=await step(p,'accept',{collectionCentreId:'CC-PICKUP'}),v=(await repos.volunteers.get('VOL-PICKUP'))!;await repos.volunteers.replace({...v,status:'INACTIVE'},v.version);expect((await act(accepted,'assign',{volunteerId:'VOL-PICKUP'})).status).toBe(409);const now=(await repos.volunteers.get('VOL-PICKUP'))!;await repos.volunteers.replace({...now,status:'AVAILABLE'},now.version);await act(accepted,'cancel',{},'donor');
 });
});
