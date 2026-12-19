import {GetCommand,QueryCommand,TransactWriteCommand,DeleteCommand,type DynamoDBDocumentClient,type TransactWriteCommandInput} from '@aws-sdk/lib-dynamodb';
import type {AuthContext} from '../auth/types';
import type {CitizenReport,CitizenServiceArea} from '../models/warmalert';
import {normalizePlace,terminalCitizenStatus} from '../models/warmalert';
import {EntityRepository} from './entity-repository';
import {entityKey} from './keys';

export const reportKey=(reference:string)=>({PK:'WARMALERT#REPORTS',SK:reference});
export const coverageKey=(org:string)=>({PK:'WARMALERT#SERVICE_AREAS',SK:org});
export const replayKey=(id:string)=>({PK:'WARMALERT#IDEMPOTENCY',SK:id});
export const duplicateKey=(id:string)=>({PK:'WARMALERT#DUPLICATES',SK:id});
export const citizenAssignmentKey=(org:string,id:string)=>({PK:'ORG#'+org+'#TYPE#CitizenAssignment',SK:id});
export const citizenItem=(r:CitizenReport)=>({...r,...reportKey(r.reference),
  GSI1PK:r.organizationId?'ORG#'+r.organizationId+'#TYPE#CitizenReport':'WARMALERT#UNMATCHED#'+normalizePlace(r.city),GSI1SK:r.createdAt+'#'+r.reference,
  ...(r.assignedVolunteerUserId&&r.organizationId?{GSI2PK:'ORG#'+r.organizationId+'#CITIZEN_VOLUNTEER#'+r.assignedVolunteerUserId,GSI2SK:r.createdAt+'#'+r.reference}:{})});
export class CitizenConflict extends Error {}
export class WarmAlertRepository {
  constructor(readonly client:DynamoDBDocumentClient,readonly table:string){}
  repo<K extends import('../models/entities').EntityType>(org:string,type:K){return new EntityRepository(this.client,this.table,org,type)}
  private async getItem(Key:{PK:string;SK:string}){return(await this.client.send(new GetCommand({TableName:this.table,Key,ConsistentRead:true}))).Item}
  async get(reference:string):Promise<CitizenReport|undefined>{
    const item=await this.getItem(reportKey(reference));if(!item)return undefined;
    if(Number(item.expiresAtEpoch)<=Date.now()/1000){await this.client.send(new DeleteCommand({TableName:this.table,Key:reportKey(reference),ConditionExpression:'expiresAtEpoch <= :now',ExpressionAttributeValues:{':now':Math.floor(Date.now()/1000)}})).catch(()=>{});return undefined}
    const{PK,SK,GSI1PK,GSI1SK,GSI2PK,GSI2SK,...record}=item;return record as unknown as CitizenReport;
  }
  async replay(id:string){const item=await this.getItem(replayKey(id));return item&&Number(item.expiresAtEpoch)>Date.now()/1000?item as unknown as {reference:string;fingerprint:string}:undefined}
  async duplicate(id:string){const item=await this.getItem(duplicateKey(id));return item&&Number(item.expiresAtEpoch)>Date.now()/1000}
  async assignmentAvailable(org:string,id:string){const[item,work]=await Promise.all([this.getItem(citizenAssignmentKey(org,id)),this.getItem({PK:'ORG#'+org+'#TYPE#VolunteerAssignment',SK:id})]);return(!item||Number(item.expiresAtEpoch)<=Date.now()/1000)&&!work?.activeDeliveryId&&!work?.activePickupId}
  async coverage(org:string){return(await this.getItem(coverageKey(org))) as unknown as CitizenServiceArea|undefined}
  async coverages(){const result=await this.client.send(new QueryCommand({TableName:this.table,KeyConditionExpression:'PK = :pk',ExpressionAttributeValues:{':pk':'WARMALERT#SERVICE_AREAS'},ConsistentRead:true,Limit:500}));if(result.LastEvaluatedKey)throw Error('Service area registry exceeds supported scope');return(result.Items??[]) as unknown as CitizenServiceArea[]}
  async list(index:'GSI1'|'GSI2',partition:string){
    const refs:string[]=[];let cursor:Record<string,unknown>|undefined;
    do{const result=await this.client.send(new QueryCommand({TableName:this.table,IndexName:index,KeyConditionExpression:index+'PK = :pk',ExpressionAttributeValues:{':pk':partition},ProjectionExpression:'#reference',ExpressionAttributeNames:{'#reference':'reference'},ScanIndexForward:false,Limit:100,...(cursor?{ExclusiveStartKey:cursor}:{})}));refs.push(...(result.Items??[]).map(i=>String(i.reference)));cursor=result.LastEvaluatedKey}while(cursor&&refs.length<200);
    const records=await Promise.all(refs.map(id=>this.get(id)));return{items:records.filter((r):r is CitizenReport=>!!r),hasMore:!!cursor};
  }
  private actorChecks(actor:AuthContext):NonNullable<TransactWriteCommandInput['TransactItems']>{return[
    {ConditionCheck:{TableName:this.table,Key:entityKey(actor.organizationId,'Organization',actor.organizationId),ConditionExpression:'#s = :active AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':active':'ACTIVE'}}},
    {ConditionCheck:{TableName:this.table,Key:entityKey(actor.organizationId,'User',actor.userId),ConditionExpression:'#s = :active AND #r IN (:role,:legacy) AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status','#r':'role'},ExpressionAttributeValues:{':active':'ACTIVE',':role':actor.role,':legacy':actor.role==='NGO_ADMIN'?'NGO Admin':'Volunteer'}}},
  ]}
  private routingChecks(r:CitizenReport):NonNullable<TransactWriteCommandInput['TransactItems']>{return !r.organizationId?[]:[
    {ConditionCheck:{TableName:this.table,Key:coverageKey(r.organizationId),ConditionExpression:'#v = :v AND enabled = :yes',ExpressionAttributeNames:{'#v':'version'},ExpressionAttributeValues:{':v':r.routingVersion,':yes':true}}},
    {ConditionCheck:{TableName:this.table,Key:entityKey(r.organizationId,'Organization',r.organizationId),ConditionExpression:'#s = :active AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':active':'ACTIVE'}}},
  ]}
  async saveCoverage(actor:AuthContext,area:CitizenServiceArea,before?:CitizenServiceArea){
    await this.transaction([{Put:{TableName:this.table,Item:{...area,...coverageKey(actor.organizationId)},ConditionExpression:before?'#v = :v':'attribute_not_exists(PK)',...(before?{ExpressionAttributeNames:{'#v':'version'},ExpressionAttributeValues:{':v':before.version}}:{})}},...this.actorChecks(actor)]);
  }
  async create(record:CitizenReport,operation:string,fingerprint:string,duplicate:string,duplicateSeconds:number){
    await this.transaction([
      {Put:{TableName:this.table,Item:citizenItem(record),ConditionExpression:'attribute_not_exists(PK)'}},
      {Put:{TableName:this.table,Item:{...replayKey(operation),reference:record.reference,fingerprint,expiresAtEpoch:Math.min(record.expiresAtEpoch,Math.floor(Date.now()/1000)+86400)},ConditionExpression:'attribute_not_exists(PK) OR expiresAtEpoch <= :now',ExpressionAttributeValues:{':now':Math.floor(Date.now()/1000)}}},
      {Put:{TableName:this.table,Item:{...duplicateKey(duplicate),expiresAtEpoch:Math.floor(Date.now()/1000)+duplicateSeconds},ConditionExpression:'attribute_not_exists(PK) OR expiresAtEpoch <= :now',ExpressionAttributeValues:{':now':Math.floor(Date.now()/1000)}}},
      ...this.routingChecks(record),
    ]);
  }
  async update(before:CitizenReport,after:CitizenReport,actor?:AuthContext,operation?:string,fingerprint?:string,volunteerVersion?:number){
    const actions:NonNullable<TransactWriteCommandInput['TransactItems']>=[{Put:{TableName:this.table,Item:citizenItem(after),ConditionExpression:'#v = :v AND expiresAtEpoch > :now',ExpressionAttributeNames:{'#v':'version'},ExpressionAttributeValues:{':v':before.version,':now':Math.floor(Date.now()/1000)}}}];
    if(actor)actions.push(...this.actorChecks(actor));
    if(actor?.role==='VOLUNTEER'&&after.assignedVolunteerId)actions.push({ConditionCheck:{TableName:this.table,Key:entityKey(actor.organizationId,'Volunteer',after.assignedVolunteerId),ConditionExpression:'userId = :user AND #s <> :inactive AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':user':actor.userId,':inactive':'INACTIVE'}}});
    if(!before.organizationId&&after.organizationId)actions.push(...this.routingChecks(after));
    if(operation)actions.push({Put:{TableName:this.table,Item:{...replayKey(operation),reference:after.reference,fingerprint,expiresAtEpoch:after.expiresAtEpoch},ConditionExpression:'attribute_not_exists(PK)'}});
    if(volunteerVersion!==undefined&&after.assignedVolunteerId&&after.organizationId)actions.push({ConditionCheck:{TableName:this.table,Key:entityKey(after.organizationId,'Volunteer',after.assignedVolunteerId),ConditionExpression:'#v = :v AND #s = :available AND attribute_not_exists(activeDeliveryId) AND attribute_not_exists(custodyDeliveryId) AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#v':'version','#s':'status'},ExpressionAttributeValues:{':v':volunteerVersion,':available':'AVAILABLE'}}});
    if(volunteerVersion!==undefined&&after.assignedVolunteerUserId&&after.organizationId)actions.push({ConditionCheck:{TableName:this.table,Key:entityKey(after.organizationId,'User',after.assignedVolunteerUserId),ConditionExpression:'#s = :active AND #r IN (:role,:legacy) AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status','#r':'role'},ExpressionAttributeValues:{':active':'ACTIVE',':role':'VOLUNTEER',':legacy':'Volunteer'}}});
    if(volunteerVersion!==undefined&&after.assignedVolunteerUserId&&after.organizationId)actions.push({ConditionCheck:{TableName:this.table,Key:{PK:'ORG#'+after.organizationId+'#TYPE#VolunteerAssignment',SK:after.assignedVolunteerUserId},ConditionExpression:'attribute_not_exists(activePickupId) AND attribute_not_exists(activeDeliveryId)'}});
    const release=before.assignedVolunteerUserId&&before.organizationId&&(before.assignedVolunteerUserId!==after.assignedVolunteerUserId||terminalCitizenStatus(after.status));
    if(release)actions.push({Delete:{TableName:this.table,Key:citizenAssignmentKey(before.organizationId!,before.assignedVolunteerUserId!),ConditionExpression:'#ref = :ref',ExpressionAttributeNames:{'#ref':'reference'},ExpressionAttributeValues:{':ref':before.reference}}});
    if(after.assignedVolunteerUserId&&after.organizationId&&!terminalCitizenStatus(after.status)&&before.assignedVolunteerUserId!==after.assignedVolunteerUserId)actions.push({Put:{TableName:this.table,Item:{...citizenAssignmentKey(after.organizationId,after.assignedVolunteerUserId),reference:after.reference,expiresAtEpoch:after.expiresAtEpoch},ConditionExpression:'attribute_not_exists(PK) OR expiresAtEpoch <= :now',ExpressionAttributeValues:{':now':Math.floor(Date.now()/1000)}}});
    await this.transaction(actions);
  }
  private async transaction(TransactItems:NonNullable<TransactWriteCommandInput['TransactItems']>){try{await this.client.send(new TransactWriteCommand({TransactItems}))}catch(e){if(e instanceof Error&&['TransactionCanceledException','TransactionConflictException','ConditionalCheckFailedException'].includes(e.name))throw new CitizenConflict();throw e}}
}
