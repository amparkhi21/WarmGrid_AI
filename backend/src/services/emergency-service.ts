import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {AuthContext} from '../auth/types';
import type {Environment} from '../config/env';
import {createDynamoDBDocumentClient} from '../config/dynamodb';
import {auditLogSchema,type Shelter} from '../models/entities';
import {activeEmergencyStatuses,emergencySchema,type Emergency,type EmergencyHistory,type EmergencyOutbox} from '../models/emergency';
import {EmergencyRepository,EmergencyConflict,type EmergencyStore,type EmergencyChange} from '../repositories/emergency-repository';
import {AppError} from '../utils/app-error';
import {requestFingerprint} from './donation-service';
import {calculateShortages,safeQuantitySum} from './management-calculations';
import type {AIService} from './ai-service';
import type {CreateEmergencyInput,EmergencyQuery,EmergencyActionInput,EmergencyLinkInput,EmergencyReconcileInput} from '../validators/emergencies';

const unavailable=()=>new AppError(404,'RESOURCE_UNAVAILABLE','Emergency or shelter is unavailable');
const conflict=()=>new AppError(409,'EMERGENCY_CONFLICT','Emergency or shelter changed; refresh before retrying');
const active=(status:string)=>activeEmergencyStatuses.some(s=>s===status);
export class EmergencyService {
  private factory:((org:string)=>EmergencyStore)|undefined;
  constructor(private readonly config:Environment,private readonly ai?:AIService,storeFor?:(org:string)=>EmergencyStore){this.factory=storeFor}
  private store(actor:AuthContext){if(!this.factory){const client=createDynamoDBDocumentClient(this.config);this.factory=org=>new EmergencyRepository(client,this.config.DYNAMODB_TABLE_NAME,org)}return this.factory(actor.organizationId)}
  private role(actor:AuthContext,admin=false){if(actor.role!=='NGO_ADMIN'&&(admin||actor.role!=='SHELTER_MANAGER'))throw new AppError(403,'FORBIDDEN','Access denied')}
  private async shelter(store:EmergencyStore,actor:AuthContext,id:string){
    const shelter=await store.repo('Shelter').get(id);
    if(!shelter||(actor.role==='SHELTER_MANAGER'&&shelter.assignedManagerId!==actor.userId))throw unavailable();return shelter;
  }
  private async owned(store:EmergencyStore,actor:AuthContext,id:string){const record=await store.get(id);if(!record)throw unavailable();const shelter=await this.shelter(store,actor,record.shelterId);return{record,shelter}}
  private async operation(actor:AuthContext,action:string,key:string|undefined,payload:unknown,
    prepare:(store:EmergencyStore)=>Promise<{record:Emergency;shelter:Shelter;before?:Emergency;note:string;outbox?:EmergencyOutbox}>){
    if(!key)throw new AppError(400,'IDEMPOTENCY_KEY_REQUIRED','An idempotency key is required');
    const store=this.store(actor),operationId=actor.userId+'#'+action+'#'+key,fingerprint=requestFingerprint(payload);
    const replay=async()=>{const prior=await store.replay(operationId);if(prior&&prior.fingerprint!==fingerprint)throw new AppError(409,'IDEMPOTENCY_MISMATCH','The operation key was used with another request');return prior};
    for(let attempt=0;attempt<6;attempt++){
      const prior=await replay();if(prior)return{record:prior.record,status:prior.status,replayed:true};
      try{
        const c=await prepare(store),now=c.record.updatedAt;
        const history:EmergencyHistory={id:randomUUID(),organizationId:actor.organizationId,emergencyId:c.record.id,actorId:actor.userId,
          action,fromStatus:c.before?.status??null,toStatus:c.record.status,timestamp:now,note:c.note,version:c.record.version};
        const audit=auditLogSchema.parse({id:randomUUID(),organizationId:actor.organizationId,actorUserId:actor.userId,action:'EMERGENCY_'+action.toUpperCase().replaceAll('-','_'),
          targetType:'Emergency',targetId:c.record.id,status:'RECORDED',createdAt:now,updatedAt:now,version:1,isDemo:actor.profile.isDemo});
        const change:EmergencyChange={actor,record:emergencySchema.parse(c.record),shelter:c.shelter,history,audit,operationId,fingerprint,httpStatus:c.before?200:201,
          ...(c.before?{before:c.before}:{}),...(c.outbox?{outbox:c.outbox}:{})};
        await store.commit(change);return{record:change.record,status:change.httpStatus,replayed:false};
      }catch(error){
        const won=await replay();if(won)return{record:won.record,status:won.status,replayed:true};
        if(!(error instanceof EmergencyConflict))throw error;
        if(attempt===5)throw conflict();await delay(15*(attempt+1));
      }
    }throw conflict();
  }
  async create(actor:AuthContext,input:CreateEmergencyInput,key:string|undefined){
    this.role(actor);if(actor.role!=='SHELTER_MANAGER')throw new AppError(403,'FORBIDDEN','Only assigned shelter managers can submit SOS requests');
    // Authorize again even for a replay; reassignment must not expose an old response.
    await this.shelter(this.store(actor),actor,input.shelterId);
    return this.operation(actor,'create',key,input,async store=>{
      const shelter=await this.shelter(store,actor,input.shelterId);if(shelter.status!=='ACTIVE')throw new AppError(409,'INACTIVE_SHELTER','SOS requires an active assigned shelter');
      const now=new Date().toISOString(),id='SOS-'+randomUUID(),outboxId=randomUUID();
      const record:Emergency={id,organizationId:actor.organizationId,shelterId:shelter.id,requesterId:actor.userId,shelterName:shelter.name,
        location:{area:shelter.area,address:shelter.address??null,city:shelter.city??null,state:shelter.state??null,lat:shelter.lat,lng:shelter.lng},
        emergencyType:input.emergencyType,peopleAffected:input.peopleAffected,additionalBlanketsRequested:input.additionalBlanketsRequested,description:input.description,
        status:'OPEN',version:1,createdAt:now,updatedAt:now,acknowledgedAt:null,resolvedAt:null,cancelledAt:null,assignedAdministratorId:null,resolutionDetails:null,
        linkedAllocationIds:[],linkedDeliveryIds:[],reconciliation:null,outboxId,isDemo:actor.profile.isDemo};
      if(await store.guard(record))throw new AppError(409,'DUPLICATE_ACTIVE_EMERGENCY','An active SOS of this type already exists for this shelter; track the existing request');
      const outbox:EmergencyOutbox={id:outboxId,organizationId:actor.organizationId,emergencyId:id,event:'EMERGENCY_OPENED',status:this.config.EMERGENCY_NOTIFICATIONS_ENABLED?'PENDING':'DISABLED',
        attempts:0,createdAt:now,updatedAt:now,nextAttemptAt:now,leaseOwner:null,leaseUntil:null,snsMessageId:null};
      return{record,shelter,note:'SOS saved. NGO in-app notification is available. This does not contact emergency services.',outbox};
    });
  }
  async list(actor:AuthContext,query:EmergencyQuery){
    this.role(actor);const store=this.store(actor);
    const assigned=actor.role==='SHELTER_MANAGER'?new Set((await store.repo('Shelter').all()).filter(s=>s.assignedManagerId===actor.userId).map(s=>s.id)):null;
    const all=(await store.all()).filter(e=>!assigned||assigned.has(e.shelterId));
    const filtered=all.filter(e=>(!query.status||e.status===query.status)&&(!query.shelterId||e.shelterId===query.shelterId)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
    const scope=requestFingerprint([actor.organizationId,actor.userId,actor.role,query.status,query.shelterId,query.limit]);let offset=0;
    if(query.cursor)try{const cursor=JSON.parse(Buffer.from(query.cursor,'base64url').toString());if(cursor.scope!==scope||!Number.isSafeInteger(cursor.offset)||cursor.offset<0)throw Error();offset=cursor.offset}catch{throw new AppError(400,'INVALID_CURSOR','Invalid emergency pagination cursor')}
    const items=filtered.slice(offset,offset+query.limit),next=offset+items.length;
    return{items,totalCount:filtered.length,activeCount:all.filter(e=>active(e.status)).length,
      shelters:[...new Map(all.map(e=>[e.shelterId,{id:e.shelterId,name:e.shelterName}])).values()],
      nextCursor:next<filtered.length?Buffer.from(JSON.stringify({scope,offset:next})).toString('base64url'):null,
      generatedAt:new Date().toISOString(),inAppNotifications:'AVAILABLE' as const,externalNotificationsEnabled:this.config.EMERGENCY_NOTIFICATIONS_ENABLED};
  }
  async get(actor:AuthContext,id:string){
    this.role(actor);const store=this.store(actor),{record}=await this.owned(store,actor,id);
    const [outbox,deliveries]=await Promise.all([store.outbox(record.outboxId),store.repo('Delivery').all()]);
    return{...record,externalNotification:{status:outbox?.status??'DISABLED',attempts:outbox?.attempts??0,updatedAt:outbox?.updatedAt??record.createdAt,
      message:({DISABLED:'External notifications are disabled. NGO in-app alerts are available.',PENDING:'External notification is queued; no delivery has been confirmed.',PROCESSING:'An external notification attempt is in progress; delivery is not confirmed.',RETRYING:'The external notification attempt failed. A durable retry is scheduled; the SOS remains saved.',FAILED:'Automatic external notification retries are exhausted. Administrator review is required; the SOS remains saved.',SNS_ACCEPTED:'SNS accepted the notification; recipient delivery is not confirmed.'} as const)[outbox?.status??'DISABLED']},
      linkedDeliveries:deliveries.filter(d=>d.shelterId===record.shelterId&&record.linkedAllocationIds.includes(d.allocationId)).map(d=>({id:d.id,allocationId:d.allocationId,status:d.status,quantity:d.quantity,updatedAt:d.updatedAt}))};
  }
  async history(actor:AuthContext,id:string){this.role(actor);const store=this.store(actor);await this.owned(store,actor,id);return{items:(await store.history(id)).sort((a,b)=>a.version-b.version)}}
  async transition(actor:AuthContext,id:string,action:'acknowledge'|'in-progress'|'resolve'|'cancel',input:EmergencyActionInput,key:string|undefined){
    this.role(actor,action!=='cancel');const store=this.store(actor);await this.owned(store,actor,id);
    return this.operation(actor,action,key,{id,...input},async store=>{
      const{record:before,shelter}=await this.owned(store,actor,id);
      if(before.version!==input.version)throw conflict();
      const allowed={acknowledge:['OPEN'],'in-progress':['ACKNOWLEDGED'],resolve:['ACKNOWLEDGED','IN_PROGRESS'],cancel:['OPEN','ACKNOWLEDGED','IN_PROGRESS']}[action];
      if(!allowed.includes(before.status)||(actor.role==='SHELTER_MANAGER'&&(action!=='cancel'||before.status!=='OPEN')))throw new AppError(409,'INVALID_EMERGENCY_TRANSITION','This emergency action is not allowed in its current state');
      if((action==='resolve'||action==='cancel')&&input.reason.length<10)throw new AppError(400,'RESOLUTION_DETAILS_REQUIRED','Provide at least ten characters explaining the decision');
      const now=new Date().toISOString(),status=({acknowledge:'ACKNOWLEDGED','in-progress':'IN_PROGRESS',resolve:'RESOLVED',cancel:'CANCELLED'} as const)[action];
      const record:Emergency={...before,status,version:before.version+1,updatedAt:now,
        ...(action==='acknowledge'?{acknowledgedAt:now,assignedAdministratorId:actor.userId}:{}),
        ...(action==='resolve'?{resolvedAt:now,resolutionDetails:input.reason}:{}),...(action==='cancel'?{cancelledAt:now,resolutionDetails:input.reason}:{})};
      return{record,before,shelter,note:input.reason||'NGO administrator '+action.replaceAll('-',' ')};
    });
  }
  async reconcile(actor:AuthContext,id:string,input:EmergencyReconcileInput,key:string|undefined){
    this.role(actor,true);await this.owned(this.store(actor),actor,id);
    return this.operation(actor,'reconcile-demand',key,{id,...input},async store=>{
      const{record:before,shelter}=await this.owned(store,actor,id);
      if(before.version!==input.version||input.requirementVersion!==(shelter.requirementVersion??shelter.version))throw conflict();
      if(!active(before.status))throw new AppError(409,'EMERGENCY_CLOSED','Closed emergencies cannot be reconciled');
      const now=new Date().toISOString();
      return{before,shelter,record:{...before,version:before.version+1,updatedAt:now,reconciliation:{decision:input.decision,requirementVersion:input.requirementVersion,actorId:actor.userId,timestamp:now,note:input.note}},note:input.note};
    });
  }
  async link(actor:AuthContext,id:string,input:EmergencyLinkInput,key:string|undefined){
    this.role(actor,true);await this.owned(this.store(actor),actor,id);
    return this.operation(actor,'link-allocation',key,{id,...input},async store=>{
      const{record:before,shelter}=await this.owned(store,actor,id);if(before.version!==input.version)throw conflict();
      if(!active(before.status))throw new AppError(409,'EMERGENCY_CLOSED','Closed emergencies cannot be linked');
      const allocation=await store.repo('Allocation').get(input.allocationId);
      if(!allocation||allocation.shelterId!==shelter.id||['REJECTED','CANCELLED'].includes(allocation.status))throw unavailable();
      const deliveries=(await store.repo('Delivery').all()).filter(d=>d.allocationId===allocation.id&&d.shelterId===shelter.id);
      return{before,shelter,record:{...before,version:before.version+1,updatedAt:new Date().toISOString(),linkedAllocationIds:[...new Set([...before.linkedAllocationIds,allocation.id])],linkedDeliveryIds:[...new Set([...before.linkedDeliveryIds,...deliveries.map(d=>d.id)])]},note:'Linked allocation '+allocation.id+'. No resource movement was performed.'};
    });
  }
  async allocationReview(actor:AuthContext,id:string,requestId:string,signal?:AbortSignal){
    this.role(actor,true);const store=this.store(actor),{record,shelter}=await this.owned(store,actor,id);
    const[allocations,deliveries,inventory,centres]=await Promise.all([store.repo('Allocation').all(),store.repo('Delivery').all(),store.repo('Inventory').all(),store.repo('CollectionCentre').all()]);
    const shortage=calculateShortages(shelter,allocations,deliveries).find(r=>r.resourceType==='BLANKET')!;
    const stock=inventory.filter(i=>i.resourceType==='BLANKET'&&i.status==='ACTIVE'&&centres.some(c=>c.id===i.collectionCentreId&&c.status==='ACTIVE')).map(i=>({inventoryId:i.id,collectionCentreId:i.collectionCentreId,centreName:centres.find(c=>c.id===i.collectionCentreId)!.name,availableQuantity:i.availableQuantity,version:i.version,updatedAt:i.updatedAt}));
    const warnings=['SOS quantities are excluded from demand calculations until an administrator reconciles recorded shelter requirements. Recommendations never approve, reserve or dispatch resources.'];
    let recommendation:Awaited<ReturnType<AIService['allocation']>>|null=null;
    if(this.ai)try{recommendation=await this.ai.allocation(actor,{resourceTypes:['BLANKET'],demandMode:'CURRENT',forecastHours:24},{requestId,...(signal?{signal}:{})})}catch{warnings.push('AI recommendations are unavailable. The SOS remains saved; recorded inventory and shortages can still be reviewed.')}
    else warnings.push('AI recommendations are unavailable. SOS and recorded operational data remain available.');
    const lines=recommendation?.result.recommendations.filter(r=>r.shelterId===shelter.id&&r.resourceType==='BLANKET')??[];
    const proposed=recommendation?safeQuantitySum(lines.map(r=>r.quantity)):null;
    const reconciled=record.reconciliation?.decision==='REPRESENTED_IN_REQUIREMENTS'&&record.reconciliation.requirementVersion===(shelter.requirementVersion??shelter.version);
    if(record.reconciliation&&!reconciled)warnings.push('Reconciliation is pending or shelter requirements have changed. Review the current requirements again.');
    return{emergencyId:record.id,shelterId:shelter.id,requestedAdditionalBlankets:record.additionalBlanketsRequested,physicalShortage:shortage.physicalShortage,
      confirmedIncomingQuantity:shortage.confirmedIncomingQuantity,currentShortage:shortage.netUnmetDemand,availableStock:stock,availableTotal:safeQuantitySum(stock.map(s=>s.availableQuantity)),
      recommendedQuantity:proposed,remainingUnmetNeed:proposed===null?shortage.netUnmetDemand:Math.max(0,shortage.netUnmetDemand-proposed),
      recommendations:lines,aiMetadata:recommendation?.snapshot??null,requirementVersion:shelter.requirementVersion??shelter.version,reconciled,
      sosDemandAdded:0,generatedAt:new Date().toISOString(),warnings,
      eligibleAllocations:allocations.filter(a=>a.shelterId===shelter.id&&!['REJECTED','CANCELLED','DELIVERED'].includes(a.status)).map(a=>({id:a.id,status:a.status,quantity:a.quantity,resourceType:a.resourceType}))};
  }
}
