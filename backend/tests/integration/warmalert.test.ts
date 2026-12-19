import {randomBytes,randomUUID} from 'node:crypto';
import request from 'supertest';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {GetCommand,PutCommand,ScanCommand} from '@aws-sdk/lib-dynamodb';
import {createApp} from '../../src/app';
import {AuthService} from '../../src/auth/service';
import {createDynamoDBDocumentClient} from '../../src/config/dynamodb';
import {setupTable} from '../../src/database/table';
import {buildDemoData,DEMO_ORGANIZATION_ID} from '../../src/database/demo-data';
import {seedAuthDemoUsers} from '../../src/database/auth-demo';
import {createRepositories} from '../../src/repositories';
import {EntityRepository} from '../../src/repositories/entity-repository';
import {citizenSubmission} from '../../src/models/warmalert';
import {WarmAlertRepository,reportKey} from '../../src/repositories/warmalert-repository';
import {WarmAlertService} from '../../src/services/warmalert-service';
import {demoConfig} from '../helpers/auth';
import type {CitizenReport} from '../../src/models/warmalert';

const org=DEMO_ORGANIZATION_ID,table='warmgrid-test-warmalert-'+randomUUID(),secret=randomBytes(32).toString('base64url');
const config=demoConfig({DYNAMODB_TABLE_NAME:table,AUTH_RATE_LIMIT_PER_MINUTE:'6000',DEMO_LOGIN_RATE_LIMIT_PER_MINUTE:'100',EMERGENCY_RATE_LIMIT_PER_MINUTE:'120',EMERGENCY_READ_RATE_LIMIT_PER_MINUTE:'6000',
 WARMALERT_ENABLED:'true',WARMALERT_TRACKING_SECRET:secret,WARMALERT_SUBMIT_RATE_PER_HOUR:'1000',WARMALERT_TRACK_RATE_PER_MINUTE:'300',AI_ENGINE_ENABLED:'false'});
const client=createDynamoDBDocumentClient(config),repos=createRepositories(client,table,org),store=new WarmAlertRepository(client,table),service=new WarmAlertService(config,store),auth=new AuthService(config),app=createApp(config,undefined,auth);
const tokens:Record<string,string>={},publicBase='/api/v1/public/warmalert',privateBase='/api/v1/warmalert';
const body=(changes:object={})=>({city:'Delhi',area:'North Delhi',landmark:'Fictional public landmark '+randomUUID(),peopleAffected:3,assistance:['BLANKET','SHELTER'],urgency:'URGENT',description:'Fictional isolated report; no personal details.',privacyAcknowledged:true,...changes});
const submit=(data=body(),key=randomUUID())=>request(app).post(publicBase+'/reports').set('Idempotency-Key',key).send(data);
const track=(reference:string,trackingCode:string)=>request(app).post(publicBase+'/track').send({reference,trackingCode});
const get=(path:string,role='ngo-admin')=>request(app).get(privateBase+path).set('Authorization','Bearer '+tokens[role]);
const action=(reference:string,name:string,version:number,note='Fictional verification and coordination note.',role='ngo-admin',extra:object={},key=randomUUID())=>request(app).patch(privateBase+'/reports/'+reference+'/'+name).set('Authorization','Bearer '+tokens[role]).set('Idempotency-Key',key).send({version,confirmed:true,note,...extra});
const coverage=(city='Delhi')=>request(app).put(privateBase+'/service-area').set('Authorization','Bearer '+tokens['ngo-admin']).send({city,areas:[],location:{lat:28.67,lng:77.24},radiusKm:35,enabled:true,confirmed:true});
async function until<T>(load:()=>Promise<T>,check:(value:T)=>boolean){for(let i=0;i<40;i++){const r=await load();if(check(r))return r;await new Promise(resolve=>setTimeout(resolve,50))}throw Error('Fixture update not visible')}
async function immutable(){return JSON.stringify({inventory:await repos.inventory.all(),donations:await repos.donations.all(),allocations:await repos.allocations.all(),deliveries:await repos.deliveries.all(),shelters:await repos.shelters.all(),volunteers:await repos.volunteers.all()})}
beforeAll(async()=>{
 console.info('WarmAlert isolated table retained: '+table);await setupTable(client,table);const demo=buildDemoData();
 for(const record of demo)if(record.type==='Organization'||record.type==='User')await new EntityRepository(client,table,org,record.type).create(record.entity);
 await seedAuthDemoUsers(client,table);const now=new Date().toISOString();await repos.volunteers.create({id:'VOL-WARMALERT',organizationId:org,userId:'USR-V1',name:'Fictional available community volunteer',status:'AVAILABLE',version:1,isDemo:true,createdAt:now,updatedAt:now});
 const centre=demo.find(r=>r.type==='CollectionCentre')!;if(centre.type==='CollectionCentre')await repos.collectionCentres.create(centre.entity);
 await repos.inventory.create({id:'CC-1_BLANKET',organizationId:org,collectionCentreId:'CC-1',resourceType:'BLANKET',status:'ACTIVE',receivedQuantity:100,availableQuantity:100,reservedQuantity:0,inTransitQuantity:0,distributedQuantity:0,version:1,isDemo:true,createdAt:now,updatedAt:now});
 for(const role of ['ngo-admin','volunteer','shelter-manager','donor']){const r=await request(app).post('/api/v1/auth/demo-login').send({identityId:role});expect(r.status).toBe(200);tokens[role]=r.body.data.accessToken}
 expect((await coverage()).status).toBe(200);
});
afterAll(()=>client.destroy());
describe('WarmAlert public reports and isolated authorized coordination',()=>{
 it('submits anonymously, stores no plaintext tracking code anywhere, and returns only safe tracking fields',async()=>{
  const before=await immutable(),r=await submit();expect(r.status).toBe(201);expect(r.body.data.reference).toMatch(/^WA-\d{8}-[A-F0-9]{12}$/);expect(r.body.data.trackingCode).toHaveLength(43);
  expect(r.headers['cache-control']).toBe('no-store');expect(r.body.data.message).toContain('not yet accepted');
  const rows=await client.send(new ScanCommand({TableName:table}));expect(JSON.stringify(rows.Items)).not.toContain(r.body.data.trackingCode);
  const safe=await track(r.body.data.reference,r.body.data.trackingCode);expect(safe.status).toBe(200);
  for(const field of ['city','area','landmark','location','description','history','trackingHash','trackingNonce','assignedVolunteerName','organizationId'])expect(safe.body.data).not.toHaveProperty(field);
  expect(await immutable()).toBe(before);
 });
 it('persists idempotency across service instances, rejects changed payloads and detects concurrent duplicates',async()=>{
  const data=body(),key=randomUUID(),r=await submit(data,key);expect(r.status).toBe(201);
  const replay=await submit(data,key);expect(replay.status).toBe(201);expect(replay.body.data).toEqual(r.body.data);
  const fresh=new WarmAlertService(config,store);expect((await fresh.submit(citizenSubmission.parse(data),key)).trackingCode).toBe(r.body.data.trackingCode);
  expect((await submit({...data,peopleAffected:4},key)).status).toBe(409);
  const duplicate=await submit(data);expect(duplicate.status).toBe(409);expect(duplicate.body.error.code).toBe('SIMILAR_REPORT');expect(JSON.stringify(duplicate.body)).not.toContain(r.body.data.reference);
  const simultaneous=body(),requests=await Promise.all(Array.from({length:4},()=>submit(simultaneous)));expect(requests.filter(r=>r.status===201)).toHaveLength(1);expect(requests.filter(r=>r.status===409)).toHaveLength(3);
 });
 it('rounds reviewed coordinates, rejects client tenant/assignment fields, and requires an idempotency key',async()=>{
  const r=await submit(body({location:{lat:28.67423,lng:77.24465},locationReviewed:true}));expect(r.status).toBe(201);expect((await store.get(r.body.data.reference))?.location).toEqual({lat:28.67,lng:77.24});
  for(const patch of [{organizationId:'FOREIGN'},{assignedVolunteerId:'VOL-WARMALERT'},{trackingHash:'injected'},{location:{lat:28.6,lng:77.2}},{privacyAcknowledged:false},{peopleAffected:0},{assistance:[]}])expect((await submit(body(patch))).status).toBe(400);
  expect((await request(app).post(publicBase+'/reports').send(body())).status).toBe(400);
 });
 it('returns identical failure envelopes for incorrect and nonexistent tracking details; no tracking GET endpoint exists',async()=>{
  const r=await submit(),bad=await track(r.body.data.reference,'wrong'),missing=await track('WA-20000101-000000000000','wrong');
  expect(bad.status).toBe(404);expect(missing.status).toBe(404);expect(bad.body.message).toBe(missing.body.message);expect(bad.body.error.code).toBe(missing.body.error.code);
  expect((await request(app).get(publicBase+'/track')).status).toBe(404);
 });
 it('retains unmatched and geographically unsuitable reports honestly, then routes pending requests only after coverage confirmation',async()=>{
  const r=await submit(body({city:'Fictional Unserved City'}));expect(r.status).toBe(201);expect(r.body.data.message).toContain('Pending an eligible NGO');expect((await store.get(r.body.data.reference))?.organizationId).toBeNull();expect((await get('/reports/'+r.body.data.reference)).status).toBe(404);
  const outside=await submit(body({location:{lat:19.07,lng:72.87},locationReviewed:true}));expect((await store.get(outside.body.data.reference))?.organizationId).toBeNull();
  await until(async()=>store.list('GSI1','WARMALERT#UNMATCHED#fictional unserved city'),page=>page.items.some(item=>item.reference===r.body.data.reference));
  const c=await coverage('Fictional Unserved City');expect(c.status).toBe(200);await until(()=>store.get(r.body.data.reference),x=>x?.organizationId===org);expect((await track(r.body.data.reference,r.body.data.trackingCode)).body.data.status).toBe('SUBMITTED');await coverage();
 });
 it('enforces tenant and role isolation and does not disclose reports to unassigned volunteers',async()=>{
  const r=await submit(),ref=r.body.data.reference;expect((await request(app).get(privateBase+'/reports')).status).toBe(401);
  for(const role of ['donor','shelter-manager'])expect((await get('/reports',role)).status).toBe(403);
  expect((await get('/reports/'+ref,'volunteer')).status).toBe(404);const admin=await auth.authenticate(tokens['ngo-admin']!);
  const foreign={...admin,organizationId:'FOREIGN-ORG'};await expect(service.get(foreign,ref)).rejects.toMatchObject({statusCode:404});expect((await service.list(foreign)).items).toHaveLength(0);
  expect((await action(ref,'accept',1,'', 'volunteer')).status).toBe(404);
 });
 it('completes the citizen → admin → assigned volunteer → verification → coordination → resolution workflow without moving stock',async()=>{
  const before=await immutable(),submitted=await submit(),ref=submitted.body.data.reference,code=submitted.body.data.trackingCode;
  let record=(await get('/reports/'+ref)).body.data;const act=async(name:string,role='ngo-admin',extra:object={})=>{const result=await action(ref,name,record.version,'Fictional verified coordination notes.',role,extra);expect(result.status,JSON.stringify(result.body)).toBe(200);record=result.body.data};
  await until(async()=>(await get('/reports')).body.data.items as CitizenReport[],items=>items.some(r=>r.reference===ref));
  expect((await action(ref,'resolve',1)).status).toBe(409);await act('accept');await act('assign','ngo-admin',{volunteerId:'VOL-WARMALERT'});
  expect((await get('/reports/'+ref,'volunteer')).status).toBe(200);expect((await action(ref,'start-verification',record.version,'','volunteer')).status).toBe(409);
  await act('accept-assignment','volunteer');await act('start-verification','volunteer');await act('confirm-need','volunteer');
  expect((await action(ref,'coordinate',record.version)).status).toBe(409);await act('review-verification');await act('coordinate');
  expect((await action(ref,'resolve',record.version)).status).toBe(409);expect((await action(ref,'assistance-provided',record.version)).status).toBe(403);
  await act('assistance-provided','volunteer');await act('resolve');expect(record.status).toBe('RESOLVED');
  const tracked=await track(ref,code);expect(tracked.status).toBe(200);expect(tracked.body.data.timeline.every((s:{at:string|null})=>s.at)).toBe(true);expect(JSON.stringify(tracked.body.data)).not.toContain('Fictional verified');expect(await immutable()).toBe(before);
 });
 it('prevents double assignment, supports inability-to-locate review and releases the volunteer on invalidation',async()=>{
  const one=await submit(),two=await submit();let a=(await action(one.body.data.reference,'accept',1)).body.data,b=(await action(two.body.data.reference,'accept',1)).body.data;
  a=(await action(a.reference,'assign',a.version,'','ngo-admin',{volunteerId:'VOL-WARMALERT'})).body.data;
  expect((await action(b.reference,'assign',b.version,'','ngo-admin',{volunteerId:'VOL-WARMALERT'})).status).toBe(409);
  for(const name of ['accept-assignment','start-verification','unable-to-locate']){const result=await action(a.reference,name,a.version,'Unable to locate in this isolated fictional test.','volunteer');expect(result.status).toBe(200);a=result.body.data}
  expect((await track(a.reference,one.body.data.trackingCode)).body.data.status).toBe('VERIFICATION');
  a=(await action(a.reference,'review-verification',a.version)).body.data;const closed=await action(a.reference,'invalid',a.version);expect(closed.status).toBe(200);
  expect((await action(b.reference,'assign',b.version,'','ngo-admin',{volunteerId:'VOL-WARMALERT'})).status).toBe(200);
  const current=await store.get(b.reference);expect((await action(b.reference,'duplicate',current!.version)).status).toBe(200);
 });
 it('replays authorized actions, rejects stale versions and refuses expired private records',async()=>{
  const r=await submit(),key=randomUUID(),ref=r.body.data.reference,first=await action(ref,'accept',1,'','ngo-admin',{},key);expect(first.status).toBe(200);
  expect((await action(ref,'accept',1,'','ngo-admin',{},key)).body.data.version).toBe(2);expect((await action(ref,'accept',1)).status).toBe(409);
  const raw=(await client.send(new GetCommand({TableName:table,Key:reportKey(ref)}))).Item!;await client.send(new PutCommand({TableName:table,Item:{...raw,expiresAtEpoch:Math.floor(Date.now()/1000)-1}}));
  expect((await track(ref,r.body.data.trackingCode)).status).toBe(404);expect((await get('/reports/'+ref)).status).toBe(404);expect((await client.send(new GetCommand({TableName:table,Key:reportKey(ref)}))).Item).toBeUndefined();
 });
 it('rate limits public submissions and tracking attempts independently',async()=>{
  const limited=createApp({...config,WARMALERT_SUBMIT_RATE_PER_HOUR:1,WARMALERT_TRACK_RATE_PER_MINUTE:1});
  expect((await request(limited).post(publicBase+'/reports').set('Idempotency-Key',randomUUID()).send(body())).status).toBe(201);
  expect((await request(limited).post(publicBase+'/reports').set('Idempotency-Key',randomUUID()).send(body())).status).toBe(429);
  await request(limited).post(publicBase+'/track').send({reference:'INVALID',trackingCode:'INVALID'});const r=await request(limited).post(publicBase+'/track').send({reference:'INVALID',trackingCode:'INVALID'});expect(r.status).toBe(429);expect(r.headers['retry-after']).toBeDefined();
 });
 it('chooses the nearest eligible registered NGO and never exposes that tenant report to another NGO',async()=>{
  const source=(await repos.organizations.get(org))!,user=(await repos.users.get('USR-ADMIN'))!,other='NGO-OTHER-WARMALERT';
  await new EntityRepository(client,table,other,'Organization').create({...source,id:other,organizationId:other,version:1});
  await new EntityRepository(client,table,other,'User').create({...user,organizationId:other,version:1});
  const actor={...await auth.authenticate(tokens['ngo-admin']!),organizationId:other};
  await service.configureCoverage(actor,{city:'Delhi',areas:[],location:{lat:28.69,lng:77.26},radiusKm:35,enabled:true});
  const r=await submit(body({location:{lat:28.69,lng:77.26},locationReviewed:true}));expect(r.status).toBe(201);expect((await store.get(r.body.data.reference))?.organizationId).toBe(other);
  expect((await get('/reports/'+r.body.data.reference)).status).toBe(404);expect((await service.get(actor,r.body.data.reference)).reference).toBe(r.body.data.reference);
  await service.configureCoverage(actor,{city:'Delhi',areas:[],location:null,radiusKm:35,enabled:false});
 });
 it('revokes a former volunteer immediately on reassignment',async()=>{
  const now=new Date().toISOString();await repos.volunteers.create({id:'VOL-WARMALERT-OTHER',organizationId:org,userId:'USR-V2',name:'Fictional second community volunteer',status:'AVAILABLE',version:1,isDemo:true,createdAt:now,updatedAt:now});
  const r=await submit();let record=(await action(r.body.data.reference,'accept',1)).body.data;
  record=(await action(record.reference,'assign',record.version,'','ngo-admin',{volunteerId:'VOL-WARMALERT'})).body.data;
  expect((await get('/reports/'+record.reference,'volunteer')).status).toBe(200);
  record=(await action(record.reference,'assign',record.version,'','ngo-admin',{volunteerId:'VOL-WARMALERT-OTHER'})).body.data;
  expect((await get('/reports/'+record.reference,'volunteer')).status).toBe(404);
  const other={...await auth.authenticate(tokens.volunteer!),userId:'USR-V2'};expect((await service.get(other,record.reference)).reference).toBe(record.reference);
  const profile=(await repos.volunteers.get('VOL-WARMALERT-OTHER'))!;await repos.volunteers.replace({...profile,status:'INACTIVE'},profile.version);
  await expect(service.get(other,record.reference)).rejects.toMatchObject({statusCode:404});expect((await service.list(other)).items).toHaveLength(0);
  expect((await action(record.reference,'duplicate',record.version)).status).toBe(200);
 });
 it('keeps an original tracking code valid after configuration rotation and never returns a replacement that cannot verify',async()=>{
  const data=body(),key=randomUUID(),r=await submit(data,key),changed=new WarmAlertService({...config,WARMALERT_TRACKING_SECRET:randomBytes(32).toString('base64url')},store);
  expect((await changed.track(r.body.data.reference,r.body.data.trackingCode)).reference).toBe(r.body.data.reference);
  await expect(changed.submit(citizenSubmission.parse(data),key)).rejects.toMatchObject({code:'TRACKING_CODE_UNAVAILABLE'});
 });
});
