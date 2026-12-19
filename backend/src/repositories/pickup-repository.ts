import {GetCommand,QueryCommand,TransactWriteCommand,type DynamoDBDocumentClient,type TransactWriteCommandInput} from '@aws-sdk/lib-dynamodb';
import type {AuthContext} from '../auth/types';
import type {Pickup} from '../models/pickup';
import {EntityRepository} from './entity-repository';
import {entityKey} from './keys';
import {DonationRepository,type DonationChange} from './donation-repository';
export const pickupKey=(org:string,type:string,id:string)=>({PK:'ORG#'+org+'#TYPE#'+type,SK:id});
export const volunteerWorkKey=(org:string,user:string)=>pickupKey(org,'VolunteerAssignment',user);
const holdsPickup=(p:Pickup)=>!!p.volunteerUserId&&['VOLUNTEER_ASSIGNED','ON_THE_WAY','COLLECTED','HANDOFF_PENDING'].includes(p.status);
export class PickupConflict extends Error {}
export class PickupRepository {
 constructor(readonly client:DynamoDBDocumentClient,readonly table:string,readonly org:string){}
 repo<K extends import('../models/entities').EntityType>(type:K){return new EntityRepository(this.client,this.table,this.org,type)}
 async item(type:string,id:string){return(await this.client.send(new GetCommand({TableName:this.table,Key:pickupKey(this.org,type,id),ConsistentRead:true}))).Item}
 async get(id:string){const raw=await this.item('Pickup',id);if(!raw)return undefined;const{PK,SK,...r}=raw;return r as unknown as Pickup}
 async all(){const items:Pickup[]=[];let cursor:Record<string,unknown>|undefined;do{const r=await this.client.send(new QueryCommand({TableName:this.table,KeyConditionExpression:'PK = :pk',ExpressionAttributeValues:{':pk':pickupKey(this.org,'Pickup','').PK},ConsistentRead:true,Limit:100,...(cursor?{ExclusiveStartKey:cursor}:{})}));items.push(...(r.Items??[]).map(({PK,SK,...p})=>p as unknown as Pickup));cursor=r.LastEvaluatedKey;if(items.length>10000)throw Error('Pickup directory exceeds supported local scope')}while(cursor);return items.sort((a,b)=>b.createdAt.localeCompare(a.createdAt))}
 async replay(id:string){return await this.item('PickupIdempotency',id) as unknown as {pickupId:string;fingerprint:string}|undefined}
 async available(userId:string){const [work,community]=await Promise.all([this.item('VolunteerAssignment',userId),this.item('CitizenAssignment',userId)]);return !work?.activeDeliveryId&&!work?.activePickupId&&(!community||Number(community.expiresAtEpoch)<=Date.now()/1000)}
 async commit(actor:AuthContext,record:Pickup,before:Pickup|undefined,operation:string,fingerprint:string,receipts:DonationChange[]=[],volunteerVersion?:number){
  if(actor.organizationId!==this.org||record.organizationId!==this.org||receipts.some(r=>r.donation.organizationId!==this.org||r.donation.collectionCentreId!==record.collectionCentreId))throw Error('Organization mismatch');
  const actions:NonNullable<TransactWriteCommandInput['TransactItems']>=[{Put:{TableName:this.table,Item:{...record,...pickupKey(this.org,'Pickup',record.id)},ConditionExpression:before?'#v = :v AND #s = :s':'attribute_not_exists(PK)',...(before?{ExpressionAttributeNames:{'#v':'version','#s':'status'},ExpressionAttributeValues:{':v':before.version,':s':before.status}}:{})}},
   {Put:{TableName:this.table,Item:{...pickupKey(this.org,'PickupIdempotency',operation),pickupId:record.id,fingerprint},ConditionExpression:'attribute_not_exists(PK)'}},
  ];
  if(receipts.length){const shared=new DonationRepository(this.client,this.table,this.org),seen=new Set<string>();for(const receipt of receipts)for(const action of shared.operations(receipt)){if(action.ConditionCheck){const identity=JSON.stringify(action.ConditionCheck.Key);if(seen.has(identity))continue;seen.add(identity)}actions.push(action)}}
  else{
   const legacy={NGO_ADMIN:'NGO Admin',DONOR:'Donor',VOLUNTEER:'Volunteer',SHELTER_MANAGER:'Shelter Manager'}[actor.role];
   actions.push({ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'Organization',this.org),ConditionExpression:'#s = :active AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':active':'ACTIVE'}}},
    {ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'User',actor.userId),ConditionExpression:'#s = :active AND #r IN (:role,:legacy) AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status','#r':'role'},ExpressionAttributeValues:{':active':'ACTIVE',':role':actor.role,':legacy':legacy}}});
   if(record.collectionCentreId&&!['CANCELLED','REJECTED'].includes(record.status))actions.push({ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'CollectionCentre',record.collectionCentreId),ConditionExpression:'#s = :active AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':active':'ACTIVE'}}});
  }
  const releasing=before&&holdsPickup(before)&&(!holdsPickup(record)||before.volunteerUserId!==record.volunteerUserId);
  if(releasing)actions.push({Update:{TableName:this.table,Key:volunteerWorkKey(this.org,before.volunteerUserId!),UpdateExpression:'REMOVE activePickupId, volunteerId ADD revision :one',ConditionExpression:'activePickupId = :pickup',ExpressionAttributeValues:{':pickup':before.id,':one':1}}});
  if(holdsPickup(record)&&(!before||!holdsPickup(before)||before.volunteerUserId!==record.volunteerUserId)){
   actions.push({Update:{TableName:this.table,Key:volunteerWorkKey(this.org,record.volunteerUserId!),UpdateExpression:'SET activePickupId = :pickup, volunteerId = :vol ADD revision :one',ConditionExpression:'attribute_not_exists(activePickupId) AND attribute_not_exists(activeDeliveryId)',ExpressionAttributeValues:{':pickup':record.id,':vol':record.volunteerId,':one':1}}},
    {ConditionCheck:{TableName:this.table,Key:pickupKey(this.org,'CitizenAssignment',record.volunteerUserId!),ConditionExpression:'attribute_not_exists(PK) OR expiresAtEpoch <= :now',ExpressionAttributeValues:{':now':Math.floor(Date.now()/1000)}}},
    {ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'Volunteer',record.volunteerId!),ConditionExpression:'#v = :v AND #s = :available AND userId = :user AND attribute_not_exists(activeDeliveryId) AND attribute_not_exists(custodyDeliveryId) AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#v':'version','#s':'status'},ExpressionAttributeValues:{':v':volunteerVersion,':available':'AVAILABLE',':user':record.volunteerUserId}}});
   if(actor.userId!==record.volunteerUserId)actions.push({ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'User',record.volunteerUserId!),ConditionExpression:'#s = :active AND #r IN (:role,:legacy) AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status','#r':'role'},ExpressionAttributeValues:{':active':'ACTIVE',':role':'VOLUNTEER',':legacy':'Volunteer'}}});
  }else if(actor.role==='VOLUNTEER'&&record.volunteerId)actions.push({ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'Volunteer',record.volunteerId),ConditionExpression:'userId = :user AND #s <> :inactive AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':user':actor.userId,':inactive':'INACTIVE'}}});
  try{await this.client.send(new TransactWriteCommand({TransactItems:actions}))}catch(e){if(e instanceof Error&&['TransactionCanceledException','TransactionConflictException','ConditionalCheckFailedException'].includes(e.name))throw new PickupConflict();throw e}
 }
}
