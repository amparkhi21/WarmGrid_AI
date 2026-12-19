import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {AuthContext} from '../auth/types';
import type {Environment} from '../config/env';
import {createDynamoDBDocumentClient} from '../config/dynamodb';
import {PickupRepository,PickupConflict} from '../repositories/pickup-repository';
import {type Pickup,type CreatePickupInput,type PickupAction,type PickupActionInput,closedPickup} from '../models/pickup';
import {auditLogSchema,donationSchema,inventoryId,type Volunteer} from '../models/entities';
import type {DonationChange} from '../repositories/donation-repository';
import {requestFingerprint} from './donation-service';
import {receivedInventory} from './donation-receipt';
import {AppError} from '../utils/app-error';
const missing=()=>new AppError(404,'RESOURCE_UNAVAILABLE','Pickup unavailable');
const conflict=()=>new AppError(409,'PICKUP_CONFLICT','Pickup or related availability changed. Refresh and review it.');
export function pickupOpportunity(r:Pickup){return{id:r.id,reference:r.reference,city:r.city,preferredAt:r.preferredAt,items:r.items,status:r.status,version:r.version,collectionCentreName:r.collectionCentreName,createdAt:r.createdAt}}
export function pickupDTO(r:Pickup,actor:AuthContext){
 const privateDetails=actor.role!=='VOLUNTEER'||!closedPickup(r.status);const{contactNumber,address,landmark,instructions,donorName,volunteerUserId,...safe}=r;
 return{...safe,donorName:privateDetails?donorName:null,contactNumber:privateDetails?contactNumber:null,address:privateDetails?address:null,landmark:privateDetails?landmark:null,instructions:privateDetails?instructions:null,history:privateDetails?r.history:r.history.map(h=>({...h,note:''}))};
}
export class PickupService {
 private factory:((org:string)=>PickupRepository)|undefined;
 constructor(private readonly config:Environment,factory?:(org:string)=>PickupRepository){this.factory=factory}
 private store(actor:AuthContext){if(!this.factory){const client=createDynamoDBDocumentClient(this.config);this.factory=org=>new PickupRepository(client,this.config.DYNAMODB_TABLE_NAME,org)}return this.factory(actor.organizationId)}
 private role(actor:AuthContext){if(!['NGO_ADMIN','DONOR','VOLUNTEER'].includes(actor.role))throw new AppError(403,'FORBIDDEN','Access denied')}
 private async owned(actor:AuthContext,id:string){this.role(actor);const store=this.store(actor),r=await store.get(id);if(!r||r.organizationId!==actor.organizationId||actor.role==='DONOR'&&r.donorId!==actor.userId||actor.role==='VOLUNTEER'&&r.volunteerUserId!==actor.userId)throw missing();if(actor.role==='VOLUNTEER'){const p=r.volunteerId?await store.repo('Volunteer').get(r.volunteerId):undefined;if(!p||p.userId!==actor.userId||p.status==='INACTIVE')throw missing()}return r}
 private operation(actor:AuthContext,name:string,key:string|undefined){if(!key||!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key))throw new AppError(400,'IDEMPOTENCY_REQUIRED','A unique operation key is required');return requestFingerprint([actor.organizationId,actor.userId,name,key])}
 async create(actor:AuthContext,input:CreatePickupInput,key:string|undefined){
  this.role(actor);if(actor.role!=='DONOR')throw new AppError(403,'FORBIDDEN','Schedule pickups from a donor account');const store=this.store(actor),operation=this.operation(actor,'create',key),fingerprint=requestFingerprint(input);
  for(let attempt=0;attempt<6;attempt++){
   const replay=await store.replay(operation);if(replay){if(replay.fingerprint!==fingerprint)throw new AppError(409,'IDEMPOTENCY_MISMATCH','The operation key was already used');return this.get(actor,replay.pickupId)}
   const time=Date.parse(input.preferredAt);if(time<Date.now()+300000||time>Date.now()+180*86400000)throw new AppError(400,'INVALID_PICKUP_TIME','Choose a preferred time at least five minutes ahead and within 180 days');
   const now=new Date().toISOString(),id='PU-'+randomUUID();const r:Pickup={...input,id,reference:'WP-'+now.slice(0,10).replaceAll('-','')+'-'+id.slice(-8).toUpperCase(),organizationId:actor.organizationId,donorId:actor.userId,status:'REQUESTED',version:1,createdAt:now,updatedAt:now,isDemo:actor.profile.isDemo,collectionCentreId:null,collectionCentreName:null,volunteerId:null,volunteerUserId:null,volunteerName:null,assignmentAcceptedAt:null,collected:[],inspection:[],donationIds:[],history:[{action:'REQUESTED',status:'REQUESTED',at:now,actorId:actor.userId,note:'Donor requested a preferred pickup time; not yet accepted.'}]};
   // Confirmation is a request contract, never an authority or stored identity.
   delete (r as unknown as Record<string,unknown>).confirmed;
   try{await store.commit(actor,r,undefined,operation,fingerprint);return pickupDTO(r,actor)}catch(e){if(!(e instanceof PickupConflict))throw e;await delay(20*(attempt+1))}
  }throw conflict();
 }
 async get(actor:AuthContext,id:string){const r=await this.owned(actor,id),centre=r.collectionCentreId?await this.store(actor).repo('CollectionCentre').get(r.collectionCentreId):undefined;return{...pickupDTO(r,actor),collectionCentre:centre?{id:centre.id,name:centre.name,address:centre.address??null,city:centre.city??null,area:centre.area}:null}}
 private async eligible(actor:AuthContext){const s=this.store(actor),[profiles,users,deliveries]=await Promise.all([s.repo('Volunteer').all(),s.repo('User').all(),s.repo('Delivery').all()]);const eligible:Volunteer[]=[];
  for(const p of profiles)if(p.status==='AVAILABLE'&&!p.activeDeliveryId&&!p.custodyDeliveryId&&profiles.filter(v=>v.userId===p.userId).length===1&&users.some(u=>u.id===p.userId&&u.status==='ACTIVE'&&['VOLUNTEER','Volunteer'].includes(u.role))&&!deliveries.some(d=>d.volunteerId===p.id&&!['DELIVERED','Delivered','RETURNED','CANCELLED'].includes(d.status))&&await s.available(p.userId))eligible.push(p);return eligible;
 }
 async list(actor:AuthContext){this.role(actor);const s=this.store(actor),rows=await s.all(),profiles=actor.role==='VOLUNTEER'?await s.repo('Volunteer').all():[];
  const items=rows.filter(r=>actor.role==='NGO_ADMIN'||actor.role==='DONOR'&&r.donorId===actor.userId||actor.role==='VOLUNTEER'&&r.volunteerUserId===actor.userId&&profiles.some(p=>p.id===r.volunteerId&&p.userId===actor.userId&&p.status!=='INACTIVE'));
  const canClaim=actor.role==='VOLUNTEER'&&(await this.eligible(actor)).some(v=>v.userId===actor.userId);
  const centres=canClaim?await s.repo('CollectionCentre').all():[];
  return{items:items.map(r=>pickupDTO(r,actor)),opportunities:canClaim?rows.filter(r=>r.status==='ACCEPTED'&&!r.volunteerId&&centres.some(c=>c.id===r.collectionCentreId&&c.status==='ACTIVE')).map(pickupOpportunity):[],pendingCount:items.filter(r=>r.status==='REQUESTED').length,activeCount:items.filter(r=>!closedPickup(r.status)).length,generatedAt:new Date().toISOString(),externalNotificationsEnabled:false};
 }
 async directories(actor:AuthContext){this.role(actor);if(actor.role!=='NGO_ADMIN')throw new AppError(403,'FORBIDDEN','Administrator access required');const s=this.store(actor);return{centres:(await s.repo('CollectionCentre').all()).filter(c=>c.status==='ACTIVE').map(c=>({id:c.id,name:c.name,area:c.area})),volunteers:(await this.eligible(actor)).map(v=>({id:v.id,name:v.name}))}}
 async act(actor:AuthContext,id:string,action:PickupAction,input:PickupActionInput,key:string|undefined){
  this.role(actor);const s=this.store(actor),operation=this.operation(actor,id+':'+action,key),fingerprint=requestFingerprint(input);
  for(let attempt=0;attempt<8;attempt++){
   let before:Pickup;if(action==='claim'&&actor.role==='VOLUNTEER'){const r=await s.get(id);if(!r||r.organizationId!==actor.organizationId)throw missing();before=r}else before=await this.owned(actor,id);
   const replay=await s.replay(operation);if(replay){if(replay.fingerprint!==fingerprint)throw new AppError(409,'IDEMPOTENCY_MISMATCH','The operation key was already used');return this.get(actor,id)}
   if(before.version!==input.version||closedPickup(before.status)||before.history.length>=100)throw conflict();
   const r:Pickup={...before,version:before.version+1,updatedAt:new Date().toISOString(),history:[...before.history]},receipts:DonationChange[]=[];let volunteerVersion:number|undefined;
   const state=(...allowed:Pickup['status'][])=>{if(!allowed.includes(before.status))throw conflict()};
   const assign=async(volunteerId:string|undefined)=>{const v=(await this.eligible(actor)).find(v=>v.id===volunteerId);if(!v)throw new AppError(409,'VOLUNTEER_UNAVAILABLE','Select an eligible available volunteer');r.volunteerId=v.id;r.volunteerUserId=v.userId;r.volunteerName=v.name;r.status='VOLUNTEER_ASSIGNED';r.assignmentAcceptedAt=action==='claim'?r.updatedAt:null;volunteerVersion=v.version};
   if(actor.role==='NGO_ADMIN')switch(action){
    case 'accept':{state('REQUESTED');const c=input.collectionCentreId?await s.repo('CollectionCentre').get(input.collectionCentreId):undefined;if(!c||c.status!=='ACTIVE')throw new AppError(400,'CENTRE_REQUIRED','Select an active collection centre in your organization');r.collectionCentreId=c.id;r.collectionCentreName=c.name;r.status='ACCEPTED';break}
    case 'reject':state('REQUESTED');if(input.note.length<10)throw new AppError(400,'REASON_REQUIRED','Record a rejection reason');r.status='REJECTED';break;
    case 'assign':state('ACCEPTED','VOLUNTEER_ASSIGNED');await assign(input.volunteerId);break;
    case 'receive':state('HANDOFF_PENDING');r.status='RECEIVED_AT_CENTRE';break;
    case 'inspect':{
     state('RECEIVED_AT_CENTRE');const lines=input.inspection;if(!lines||lines.length!==r.items.length||new Set(lines.map(l=>l.resourceType)).size!==lines.length)throw new AppError(400,'INVALID_INSPECTION','Inspect each resource category exactly once');
     for(const line of lines){const collected=r.collected.find(c=>c.resourceType===line.resourceType);if(!collected||line.collectedQuantity>collected.quantity||line.acceptedQuantity+line.rejectedQuantity!==line.collectedQuantity||((line.rejectedQuantity>0||line.collectedQuantity!==collected.quantity)&&line.rejectionReason.length<5))throw new AppError(400,'INVALID_INSPECTION','Balance collected, accepted and rejected quantities; explain rejected or missing items');
      if(line.acceptedQuantity===0)continue;const donation=donationSchema.parse({id:r.id+'_'+line.resourceType,organizationId:r.organizationId,donorId:r.donorId,donor:r.donorName,collectionCentreId:r.collectionCentreId,resourceType:line.resourceType,quantity:line.acceptedQuantity,status:'RECEIVED',receivedAt:r.updatedAt,receivedBy:actor.userId,notes:'Accepted after WarmPickup inspection '+r.reference+'. No distribution destination is inferred.',createdAt:r.updatedAt,updatedAt:r.updatedAt,version:1,isDemo:r.isDemo});
      const stock=await s.repo('Inventory').get(inventoryId(donation.collectionCentreId,donation.resourceType)),inventory=receivedInventory(actor.organizationId,donation,stock,r.updatedAt);
      const audits=['DONATION_RECEIVED','INVENTORY_INCREASED'].map((event,index)=>auditLogSchema.parse({id:randomUUID(),organizationId:r.organizationId,actorUserId:actor.userId,action:event,targetType:index?'Inventory':'Donation',targetId:index?inventory.id:donation.id,createdAt:r.updatedAt,updatedAt:r.updatedAt,status:'RECORDED',version:1,isDemo:r.isDemo}));
      receipts.push({actor,donation,inventory,centreRequired:true,...(stock?{inventoryVersion:stock.version}:{}),audits,movement:{movementId:donation.id,organizationId:r.organizationId,centreId:donation.collectionCentreId,resourceType:donation.resourceType,movementType:'DONATION_RECEIVED',quantity:donation.quantity,donationId:donation.id,actorId:actor.userId,timestamp:r.updatedAt,correlationId:r.id}});
     }
     r.inspection=lines;r.donationIds=receipts.map(c=>c.donation.id);r.history.push({action:'INSPECTED',status:'INSPECTED',at:r.updatedAt,actorId:actor.userId,note:'Staff recorded quality inspection; only accepted quantities were receipted.'});r.status='COMPLETED';break;
    }
    case 'cancel':state('REQUESTED','ACCEPTED','VOLUNTEER_ASSIGNED','ON_THE_WAY');if(input.note.length<10)throw new AppError(400,'REASON_REQUIRED','Record a cancellation reason');r.status='CANCELLED';break;
    default:throw new AppError(403,'FORBIDDEN','This action belongs to the assigned volunteer');
   }else if(actor.role==='DONOR'){
    if(action!=='cancel')throw new AppError(403,'FORBIDDEN','Administrator or assigned volunteer action required');state('REQUESTED','ACCEPTED','VOLUNTEER_ASSIGNED');if(input.note.length<10)throw new AppError(400,'REASON_REQUIRED','Record a cancellation reason');r.status='CANCELLED';
   }else switch(action){
    case 'claim':state('ACCEPTED');if(before.volunteerId)throw conflict();await assign((await this.eligible(actor)).find(v=>v.userId===actor.userId)?.id);break;
    case 'accept-assignment':state('VOLUNTEER_ASSIGNED');if(before.assignmentAcceptedAt)throw conflict();r.assignmentAcceptedAt=r.updatedAt;break;
    case 'on-the-way':state('VOLUNTEER_ASSIGNED');if(!before.assignmentAcceptedAt)throw conflict();r.status='ON_THE_WAY';break;
    case 'collect':{state('ON_THE_WAY');const lines=input.collected;if(!lines||lines.length!==r.items.length||new Set(lines.map(l=>l.resourceType)).size!==lines.length||!lines.some(l=>l.quantity>0)||lines.some(l=>!r.items.some(i=>i.resourceType===l.resourceType&&l.quantity<=i.quantity)))throw new AppError(400,'INVALID_COLLECTION','Record the actual quantity for every requested resource');r.collected=lines;r.status='COLLECTED';break}
    case 'handoff':state('COLLECTED');r.status='HANDOFF_PENDING';break;
    default:throw new AppError(403,'FORBIDDEN','NGO staff review required');
   }
   r.history.push({action:action==='inspect'?'COMPLETED':action.toUpperCase().replaceAll('-','_'),status:r.status,at:r.updatedAt,actorId:actor.userId,note:input.note});
   try{await s.commit(actor,r,before,operation,fingerprint,receipts,volunteerVersion);return pickupDTO(r,actor)}catch(e){if(!(e instanceof PickupConflict))throw e;await delay(20*(attempt+1))}
  }throw conflict();
 }
}
