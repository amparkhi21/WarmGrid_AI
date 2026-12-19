import {GetCommand,QueryCommand,TransactWriteCommand,type DynamoDBDocumentClient,type TransactWriteCommandInput} from '@aws-sdk/lib-dynamodb';
import type {AuthContext} from '../auth/types';
import {type AuditLog,type EntityType,type Shelter} from '../models/entities';
import {emergencySchema,emergencyHistorySchema,outboxSchema,type Emergency,type EmergencyHistory,type EmergencyOutbox} from '../models/emergency';
import {EntityRepository} from './entity-repository';
import {entityKey,toItem} from './keys';
import type {ReadRepository} from './management-repository';

export const emergencyKey=(org:string,type:string,id:string)=>({PK:'ORG#'+org+'#TYPE#'+type,SK:id});
export const emergencyGuardKey=(record:Emergency)=>emergencyKey(record.organizationId,'EmergencyGuard',record.shelterId+'#'+record.emergencyType);
export const outboxItem=(outbox:EmergencyOutbox)=>({...outbox,...emergencyKey(outbox.organizationId,'EmergencyOutbox',outbox.id),
  ...(['PENDING','PROCESSING','RETRYING'].includes(outbox.status)?{GSI2PK:'EMERGENCY_OUTBOX#PENDING',GSI2SK:outbox.nextAttemptAt+'#'+outbox.id}:{})});
export interface EmergencyReplay {fingerprint:string;record:Emergency;status:number}
export interface EmergencyChange {actor:AuthContext;record:Emergency;before?:Emergency;shelter:Shelter;
  history:EmergencyHistory;audit:AuditLog;operationId:string;fingerprint:string;httpStatus:number;outbox?:EmergencyOutbox}
export class EmergencyConflict extends Error {}
export interface EmergencyStore {
  repo<K extends EntityType>(type:K):ReadRepository<K>;
  get(id:string):Promise<Emergency|undefined>;all():Promise<Emergency[]>;
  history(id:string):Promise<EmergencyHistory[]>;outbox(id:string):Promise<EmergencyOutbox|undefined>;
  replay(id:string):Promise<EmergencyReplay|undefined>;guard(record:Emergency):Promise<string|undefined>;
  commit(change:EmergencyChange):Promise<void>;
}
export class EmergencyRepository implements EmergencyStore {
  constructor(private readonly client:DynamoDBDocumentClient,private readonly table:string,private readonly org:string){}
  repo<K extends EntityType>(type:K):ReadRepository<K>{return new EntityRepository(this.client,this.table,this.org,type)}
  private async item(type:string,id:string){return (await this.client.send(new GetCommand({TableName:this.table,Key:emergencyKey(this.org,type,id),ConsistentRead:true}))).Item}
  private async partition(type:string){
    const items:Record<string,unknown>[]=[];let cursor:Record<string,unknown>|undefined;
    do{const page=await this.client.send(new QueryCommand({TableName:this.table,ConsistentRead:true,KeyConditionExpression:'PK = :pk',ExpressionAttributeValues:{':pk':emergencyKey(this.org,type,'').PK},Limit:100,...(cursor?{ExclusiveStartKey:cursor}:{})}));
      items.push(...page.Items??[]);cursor=page.LastEvaluatedKey;if(items.length>10000)throw new Error('Emergency directory exceeds supported local scope');
    }while(cursor);return items;
  }
  async get(id:string){const item=await this.item('Emergency',id);return item?emergencySchema.parse(this.strip(item)):undefined}
  async all(){return (await this.partition('Emergency')).map(item=>emergencySchema.parse(this.strip(item)))}
  async history(id:string){return (await this.partition('EmergencyHistory#'+id)).map(item=>emergencyHistorySchema.parse(this.strip(item)))}
  async outbox(id:string){const item=await this.item('EmergencyOutbox',id);return item?outboxSchema.parse(this.strip(item)):undefined}
  async replay(id:string){const item=await this.item('EmergencyIdempotency',id);if(!item)return undefined;return{fingerprint:String(item.fingerprint),record:emergencySchema.parse(item.record),status:Number(item.httpStatus)}}
  async guard(record:Emergency){const item=(await this.client.send(new GetCommand({TableName:this.table,Key:emergencyGuardKey(record),ConsistentRead:true}))).Item;return item?.emergencyId as string|undefined}
  private strip(item:Record<string,unknown>){const{PK,SK,GSI1PK,GSI1SK,GSI2PK,GSI2SK,...record}=item;return record}
  async commit(c:EmergencyChange){
    if(c.record.organizationId!==this.org||c.actor.organizationId!==this.org||c.shelter.organizationId!==this.org)throw new Error('Organization mismatch');
    const manager=c.actor.role==='SHELTER_MANAGER';
    const actions:NonNullable<TransactWriteCommandInput['TransactItems']>=[{Put:{TableName:this.table,Item:{...c.record,...emergencyKey(this.org,'Emergency',c.record.id)},
      ConditionExpression:c.before?'#v = :v AND #s = :s':'attribute_not_exists(PK)',...(c.before?{ExpressionAttributeNames:{'#v':'version','#s':'status'},ExpressionAttributeValues:{':v':c.before.version,':s':c.before.status}}:{})}},
      {ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'Shelter',c.shelter.id),ConditionExpression:'#v = :v AND attribute_not_exists(deletedAt)'+(!c.before?' AND #s = :active':'')+(manager?' AND assignedManagerId = :manager':''),
        ExpressionAttributeNames:{'#v':'version',...(!c.before?{'#s':'status'}:{})},ExpressionAttributeValues:{':v':c.shelter.version,...(!c.before?{':active':'ACTIVE'}:{}),...(manager?{':manager':c.actor.userId}:{})}}},
      {ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'User',c.actor.userId),ConditionExpression:'#s = :active AND #r IN (:role,:legacy) AND organizationId = :org AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status','#r':'role'},ExpressionAttributeValues:{':active':'ACTIVE',':role':c.actor.role,':legacy':manager?'Shelter Manager':'NGO Admin',':org':this.org}}},
      {ConditionCheck:{TableName:this.table,Key:entityKey(this.org,'Organization',this.org),ConditionExpression:'#s = :active AND attribute_not_exists(deletedAt)',ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':active':'ACTIVE'}}},
      {Put:{TableName:this.table,Item:{...c.history,...emergencyKey(this.org,'EmergencyHistory#'+c.record.id,c.history.timestamp+'#'+c.history.id)},ConditionExpression:'attribute_not_exists(PK)'}},
      {Put:{TableName:this.table,Item:toItem('AuditLog',c.audit),ConditionExpression:'attribute_not_exists(PK)'}},
      {Put:{TableName:this.table,Item:{...emergencyKey(this.org,'EmergencyIdempotency',c.operationId),fingerprint:c.fingerprint,record:c.record,httpStatus:c.httpStatus,createdAt:c.history.timestamp},ConditionExpression:'attribute_not_exists(PK)'}},
    ];
    if(!c.before)actions.push({Put:{TableName:this.table,Item:{...emergencyGuardKey(c.record),emergencyId:c.record.id},ConditionExpression:'attribute_not_exists(PK)'}});
    else if(['RESOLVED','CANCELLED'].includes(c.record.status)&&!['RESOLVED','CANCELLED'].includes(c.before.status))actions.push({Delete:{TableName:this.table,Key:emergencyGuardKey(c.record),ConditionExpression:'emergencyId = :id',ExpressionAttributeValues:{':id':c.record.id}}});
    if(c.outbox)actions.push({Put:{TableName:this.table,Item:outboxItem(c.outbox),ConditionExpression:'attribute_not_exists(PK)'}});
    try{await this.client.send(new TransactWriteCommand({TransactItems:actions}))}
    catch(error){if(error instanceof Error&&['TransactionCanceledException','TransactionConflictException','ConditionalCheckFailedException'].includes(error.name))throw new EmergencyConflict();throw error}
  }
}
