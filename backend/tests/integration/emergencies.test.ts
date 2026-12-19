import {randomUUID} from 'node:crypto';
import request from 'supertest';
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {createApp} from '../../src/app';
import {AuthService} from '../../src/auth/service';
import {createDynamoDBDocumentClient} from '../../src/config/dynamodb';
import {setupTable} from '../../src/database/table';
import {seedDemoData} from '../../src/database/seed';
import {seedAuthDemoUsers} from '../../src/database/auth-demo';
import {seedDemoManagerAssignment} from '../../src/database/management-demo';
import {createRepositories} from '../../src/repositories';
import {EmergencyRepository} from '../../src/repositories/emergency-repository';
import {EmergencyService} from '../../src/services/emergency-service';
import {AIService} from '../../src/services/ai-service';
import {dispatchEmergencyOutbox} from '../../src/emergency-worker';
import {demoConfig} from '../helpers/auth';
import type {Emergency} from '../../src/models/emergency';
import {AppError} from '../../src/utils/app-error';
import {PutCommand} from '@aws-sdk/lib-dynamodb';
import {outboxItem} from '../../src/repositories/emergency-repository';
import type {AuthContext} from '../../src/auth/types';

const table='warmgrid-test-emergencies-'+randomUUID(),org='NGO-DEMO-001';
const config=demoConfig({DYNAMODB_TABLE_NAME:table,AUTH_RATE_LIMIT_PER_MINUTE:'6000',DEMO_LOGIN_RATE_LIMIT_PER_MINUTE:'100',
  EMERGENCY_RATE_LIMIT_PER_MINUTE:'120',EMERGENCY_NOTIFICATIONS_ENABLED:'true',EMERGENCY_SNS_TOPIC_ARN:'arn:aws:sns:ap-south-1:000000000000:offline-emergency.fifo',AI_ENGINE_ENABLED:'false'});
const client=createDynamoDBDocumentClient(config),repos=createRepositories(client,table,org),store=new EmergencyRepository(client,table,org);
const ai=new AIService(config),allocation=vi.spyOn(ai,'allocation').mockRejectedValue(new AppError(503,'AI_UNAVAILABLE','Offline AI fixture'));
const service=new EmergencyService(config,ai,tenant=>new EmergencyRepository(client,table,tenant)),auth=new AuthService(config);
const app=createApp(config,undefined,auth,undefined,undefined,undefined,undefined,undefined,undefined,service);
const tokens:Record<string,string>={};let admin:AuthContext;
const base='/api/v1/emergencies';
const bearer=(role='ngo-admin')=>'Bearer '+tokens[role];
const get=(url:string,role='ngo-admin')=>request(app).get(base+url).set('Authorization',bearer(role));
const post=(body:object,key=randomUUID(),role='shelter-manager')=>request(app).post(base).set('Authorization',bearer(role)).set('Idempotency-Key',key).send(body);
const patch=(id:string,action:string,body:object,key=randomUUID(),role='ngo-admin')=>request(app).patch(base+'/'+id+'/'+action).set('Authorization',bearer(role)).set('Idempotency-Key',key).send(body);
async function shelter(){const source=(await repos.shelters.get('SH-105'))!,now=new Date().toISOString();return repos.shelters.create({...source,id:'SH-'+randomUUID(),version:1,requirementVersion:1,createdAt:now,updatedAt:now})}
const body=(shelterId:string)=>({shelterId,emergencyType:'BLANKET_SHORTAGE',peopleAffected:25,additionalBlanketsRequested:15,description:'Fictional urgent blanket shortage for isolated verification.',confirmed:true});
async function open(){const s=await shelter(),result=await post(body(s.id));expect(result.status).toBe(201);return{s,record:result.body.data as Emergency}}
async function eventually<T>(load:()=>Promise<T>,check:(value:T)=>boolean){for(let i=0;i<40;i++){const value=await load();if(check(value))return value;await new Promise(r=>setTimeout(r,50))}throw Error('Isolated fixture did not reach expected state')}
beforeAll(async()=>{
  console.info('Emergency integration table retained: '+table);
  await setupTable(client,table);await seedDemoData(client,table);await seedAuthDemoUsers(client,table);await seedDemoManagerAssignment(client,config);
  for(const role of ['ngo-admin','shelter-manager','donor','volunteer']){const response=await request(app).post('/api/v1/auth/demo-login').send({identityId:role});expect(response.status).toBe(200);tokens[role]=response.body.data.accessToken}
  admin=await auth.authenticate(tokens['ngo-admin']!);
});
afterAll(()=>client.destroy());

describe('isolated DynamoDB emergency coordination',()=>{
  it('saves trusted manager identity, location, audit/history and durable outbox without AI or inventory mutation',async()=>{
    const s=await shelter(),inventoryBefore=await repos.inventory.all(),allocationsBefore=await repos.allocations.all();
    const calls=allocation.mock.calls.length,response=await post(body(s.id));expect(response.status).toBe(201);
    const e=response.body.data as Emergency;
    expect(e).toMatchObject({status:'OPEN',requesterId:'USR-MANAGER',organizationId:org,shelterId:s.id,shelterName:s.name,location:{lat:s.lat,lng:s.lng},version:1});
    expect((await get('/'+e.id)).body.data.externalNotification.status).toBe('PENDING');
    expect((await get('/'+e.id+'/history')).body.data.items).toHaveLength(1);
    expect((await repos.auditLogs.all()).some(a=>a.targetId===e.id)).toBe(true);
    expect(await repos.inventory.all()).toEqual(inventoryBefore);expect(await repos.allocations.all()).toEqual(allocationsBefore);
    expect(await repos.shelters.get(s.id)).toEqual(s);expect(allocation.mock.calls.length).toBe(calls);
  });
  it('protects submission with confirmation, validation and assigned-shelter authorization',async()=>{
    const s=await shelter();
    for(const changes of [{confirmed:false},{peopleAffected:0},{peopleAffected:1.5},{additionalBlanketsRequested:-1},{description:'short'},{emergencyType:'INVALID'},
      {organizationId:'OTHER'},{requesterId:'USR-ADMIN'},{location:{lat:0,lng:0}},{timestamp:new Date().toISOString()}])expect((await post({...body(s.id),...changes})).status).toBe(400);
    expect((await post(body('SH-101'))).status).toBe(404);
    expect((await post(body(s.id),randomUUID(),'ngo-admin')).status).toBe(403);
    const missing=await request(app).post(base).set('Authorization',bearer('shelter-manager')).send(body(s.id));expect(missing.status).toBe(400);
  });
  it('replays a persistent idempotency key after service restart and rejects changed payloads',async()=>{
    const s=await shelter(),key=randomUUID(),first=await post(body(s.id),key);expect(first.status).toBe(201);
    const manager=await auth.authenticate(tokens['shelter-manager']!),fresh=new EmergencyService(config,undefined,tenant=>new EmergencyRepository(client,table,tenant));
    const replay=await fresh.create(manager,body(s.id) as Parameters<EmergencyService['create']>[1],key);
    expect(replay.record.id).toBe(first.body.data.id);expect(replay.replayed).toBe(true);
    expect((await post({...body(s.id),peopleAffected:26},key)).status).toBe(409);
    expect((await post(body(s.id),randomUUID())).body.error.code).toBe('DUPLICATE_ACTIVE_EMERGENCY');
    expect((await store.history(first.body.data.id)).length).toBe(1);
  });
  it('serializes rapid duplicate submissions without duplicate SOS records',async()=>{
    const s=await shelter(),key=randomUUID(),responses=await Promise.all(Array.from({length:4},()=>post(body(s.id),key)));
    expect(responses.every(r=>r.status===201)).toBe(true);
    expect(new Set(responses.map(r=>r.body.data.id)).size).toBe(1);
    expect((await store.all()).filter(r=>r.shelterId===s.id)).toHaveLength(1);
  });
  it('isolates tenants and rejects donor, volunteer and unassigned manager reads',async()=>{
    const{record}=await open();
    for(const role of ['donor','volunteer'])for(const path of ['','/'+record.id,'/'+record.id+'/history','/'+record.id+'/allocation-review'])expect((await get(path,role)).status).toBe(403);
    expect((await request(app).get(base)).status).toBe(401);
    const foreign={...admin,organizationId:'OTHER-ORG',profile:{...admin.profile,organization:{id:'OTHER-ORG',name:'Isolated other NGO'}}};
    await expect(service.get(foreign,record.id)).rejects.toMatchObject({statusCode:404});
    expect((await service.list(foreign,{limit:25})).items).toHaveLength(0);
    const original=(await repos.shelters.get(record.shelterId))!;
    await repos.shelters.replace({...original,assignedManagerId:null},original.version);
    expect((await get('/'+record.id,'shelter-manager')).status).toBe(404);
    expect((await get('','shelter-manager')).body.data.items.some((e:Emergency)=>e.id===record.id)).toBe(false);
  });
  it('acknowledges, progresses, resolves and tracks changes for the manager with optimistic locking',async()=>{
    const{record}=await open();
    expect((await patch(record.id,'resolve',{version:1,reason:'Resources have been coordinated.'})).status).toBe(409);
    expect((await patch(record.id,'acknowledge',{version:1},randomUUID(),'shelter-manager')).status).toBe(403);
    const ack=await patch(record.id,'acknowledge',{version:1});expect(ack.status).toBe(200);expect(ack.body.data.assignedAdministratorId).toBe('USR-ADMIN');
    expect((await get('/'+record.id,'shelter-manager')).body.data.status).toBe('ACKNOWLEDGED');
    expect((await patch(record.id,'in-progress',{version:1})).status).toBe(409);
    expect((await patch(record.id,'in-progress',{version:2})).body.data.status).toBe('IN_PROGRESS');
    expect((await patch(record.id,'resolve',{version:3,reason:'short'})).status).toBe(400);
    expect((await patch(record.id,'resolve',{version:3,reason:'Fictional relief coordination is complete.'})).body.data.status).toBe('RESOLVED');
    expect((await get('/'+record.id+'/history','shelter-manager')).body.data.items.map((e:{toStatus:string})=>e.toStatus)).toEqual(['OPEN','ACKNOWLEDGED','IN_PROGRESS','RESOLVED']);
    expect((await patch(record.id,'acknowledge',{version:4})).status).toBe(409);
    expect((await post(body(record.shelterId))).status).toBe(201);
  });
  it('allows a manager to cancel only an open authorized request',async()=>{
    const{record}=await open();
    expect((await patch(record.id,'cancel',{version:1,reason:'The fictional request is no longer needed.'},randomUUID(),'shelter-manager')).body.data.status).toBe('CANCELLED');
    expect((await get('/'+record.id+'/history')).body.data.items).toHaveLength(2);
  });
  it('allows an administrator to close an existing SOS after a shelter becomes inactive',async()=>{
    const{s,record}=await open();await repos.shelters.replace({...s,status:'INACTIVE'},s.version);
    expect((await patch(record.id,'acknowledge',{version:1})).status).toBe(200);
    expect((await patch(record.id,'resolve',{version:2,reason:'The shelter has been evacuated and is inactive.'})).body.data.status).toBe('RESOLVED');
    expect((await post(body(s.id))).status).toBe(409);
  });
  it('serializes competing administrator decisions and records only the winning transition',async()=>{
    const{record}=await open();
    const results=await Promise.all([patch(record.id,'acknowledge',{version:1}),patch(record.id,'acknowledge',{version:1})]);
    expect(results.map(r=>r.status).sort()).toEqual([200,409]);expect(await store.history(record.id)).toHaveLength(2);
  });
  it('provides current operational allocation data during AI outage without double-counting SOS quantities',async()=>{
    const{s,record}=await open(),before=await repos.shelters.get(s.id),response=await get('/'+record.id+'/allocation-review');
    expect(response.status).toBe(200);expect(response.body.data).toMatchObject({requestedAdditionalBlankets:15,sosDemandAdded:0,recommendedQuantity:null,reconciled:false});
    expect(response.body.data.availableTotal).toBeGreaterThan(0);expect(response.body.data.warnings.join(' ')).toContain('unavailable');
    expect(response.body.data.remainingUnmetNeed).toBe(response.body.data.currentShortage);expect(await repos.shelters.get(s.id)).toEqual(before);
    const reconciliation=await patch(record.id,'reconcile-demand',{version:1,requirementVersion:s.requirementVersion??s.version,decision:'REPRESENTED_IN_REQUIREMENTS',note:'NGO checked that the current requirement includes this request.'});
    expect(reconciliation.status).toBe(200);expect((await get('/'+record.id+'/allocation-review')).body.data.reconciled).toBe(true);
    expect(await repos.shelters.get(s.id)).toEqual(before);
  });
  it('links only same-shelter allocations and shows their current delivery status without approval side effects',async()=>{
    const{s,record}=await open(),now=new Date().toISOString(),id='AL-'+randomUUID();
    await repos.allocations.create({id,organizationId:org,shelterId:s.id,collectionCentreId:'CC-1',inventoryId:'CC-1_BLANKET',resourceType:'BLANKET',quantity:5,status:'PROPOSED',version:1,isDemo:true,createdAt:now,updatedAt:now});
    const stocks=await repos.inventory.all();
    expect((await patch(record.id,'link-allocation',{version:1,allocationId:id})).status).toBe(200);
    expect((await repos.allocations.get(id))!.status).toBe('PROPOSED');expect(await repos.inventory.all()).toEqual(stocks);
    expect((await get('/'+record.id,'shelter-manager')).body.data.linkedAllocationIds).toContain(id);
    const other=await open();expect((await patch(other.record.id,'link-allocation',{version:1,allocationId:id})).status).toBe(404);
  });
  it('durably retries SNS failures, deduplicates workers and publishes only an allowlisted message',async()=>{
    // Drain all fixture jobs with a fake publisher; no AWS calls are made.
    const failed=vi.fn(async()=>{throw Error('Offline SNS failure')});
    await eventually(()=>dispatchEmergencyOutbox(config,client,failed),r=>r.claimed>0);
    expect((await store.all()).length).toBeGreaterThan(0);
    const jobs=await Promise.all((await store.all()).map(e=>store.outbox(e.outboxId)));
    expect(jobs.some(j=>j?.status==='RETRYING')).toBe(true);
    const publish=vi.fn(async()=> 'offline-sns-acceptance-'+randomUUID()),future=()=>new Date(Date.now()+120000);
    const batches=await Promise.all([dispatchEmergencyOutbox(config,client,publish,future),dispatchEmergencyOutbox(config,client,publish,future)]);
    expect(batches.reduce((n,b)=>n+b.accepted,0)).toBe(publish.mock.calls.length);
    for(const call of publish.mock.calls as unknown as [Record<string,unknown>,string,string][]){expect(Object.keys(call[0]).sort()).toEqual(['createdAt','emergencyId','event']);expect(call[1]).toMatch(/^[a-f0-9-]+$/)}
    const before=publish.mock.calls.length;await dispatchEmergencyOutbox(config,client,publish,future);expect(publish.mock.calls.length).toBe(before);
    const rows=await Promise.all((await store.all()).map(e=>store.outbox(e.outboxId)));expect(rows.some(j=>j?.status==='SNS_ACCEPTED')).toBe(true);
  });
  it('does not call a notification provider when notifications are disabled',async()=>{
    const publisher=vi.fn(async()=> 'never');const disabled={...config,EMERGENCY_NOTIFICATIONS_ENABLED:false};
    expect((await dispatchEmergencyOutbox(disabled,client,publisher)).disabled).toBe(true);expect(publisher).not.toHaveBeenCalled();
  });
  it('recovers an expired worker lease and retains the SOS after external retry exhaustion',async()=>{
    const{record}=await open(),outbox=(await store.outbox(record.outboxId))!,past=new Date(Date.now()-120000).toISOString();
    await client.send(new PutCommand({TableName:table,Item:outboxItem({...outbox,status:'PROCESSING',leaseOwner:'expired-test-worker',leaseUntil:past,nextAttemptAt:past,attempts:9})}));
    const publish=vi.fn(async()=>{throw Error('SNS remains offline')});
    await eventually(async()=>{await dispatchEmergencyOutbox(config,client,publish);return store.outbox(outbox.id)},job=>job?.status==='FAILED');
    expect((await store.outbox(outbox.id))?.attempts).toBe(10);expect(await store.get(record.id)).toBeDefined();
    const calls=publish.mock.calls.length;await dispatchEmergencyOutbox(config,client,publish);expect(publish.mock.calls.length).toBe(calls);
  });
});
