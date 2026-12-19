import {randomUUID} from 'node:crypto';
import {SNSClient,PublishCommand} from '@aws-sdk/client-sns';
import {PutCommand,QueryCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {loadEnvironment,type Environment} from './config/env';
import {createDynamoDBDocumentClient} from './config/dynamodb';
import {outboxSchema,type EmergencyOutbox} from './models/emergency';
import {outboxItem} from './repositories/emergency-repository';

export type EmergencyPublisher=(message:{event:'EMERGENCY_OPENED';emergencyId:string;createdAt:string},deduplicationId:string,groupId:string)=>Promise<string>;
export function createSNSPublisher(config:Environment):EmergencyPublisher{
  const sns=new SNSClient({region:config.AWS_REGION,maxAttempts:1});
  return async(message,deduplicationId,groupId)=>{
    if(!config.EMERGENCY_NOTIFICATIONS_ENABLED)throw new Error('EMERGENCY_NOTIFICATIONS_DISABLED');
    const result=await sns.send(new PublishCommand({TopicArn:config.EMERGENCY_SNS_TOPIC_ARN,
      Message:JSON.stringify({event:message.event,emergencyId:message.emergencyId,createdAt:message.createdAt}),MessageDeduplicationId:deduplicationId,MessageGroupId:groupId}));
    if(!result.MessageId)throw new Error('SNS_ACCEPTANCE_UNCONFIRMED');return result.MessageId;
  };
}
/** At-least-once outbox delivery, with an exclusive lease and stable FIFO deduplication ID. */
export async function dispatchEmergencyOutbox(config:Environment,client:DynamoDBDocumentClient,publish:EmergencyPublisher,clock=()=>new Date()){
  const counts={claimed:0,accepted:0,retrying:0,failed:0,disabled:!config.EMERGENCY_NOTIFICATIONS_ENABLED};
  if(!config.EMERGENCY_NOTIFICATIONS_ENABLED)return counts;
  const now=clock().toISOString();
  const page=await client.send(new QueryCommand({TableName:config.DYNAMODB_TABLE_NAME,IndexName:'GSI2',Limit:20,
    KeyConditionExpression:'GSI2PK = :pk AND GSI2SK <= :now',ExpressionAttributeValues:{':pk':'EMERGENCY_OUTBOX#PENDING',':now':now+'#~'}}));
  for(const raw of page.Items??[]){
    const{PK,SK,GSI2PK,GSI2SK,...data}=raw;const parsed=outboxSchema.safeParse(data);if(!parsed.success)continue;
    const before=parsed.data;if(!['PENDING','RETRYING','PROCESSING'].includes(before.status)||before.nextAttemptAt>now)continue;
    const owner=randomUUID(),leaseUntil=new Date(clock().getTime()+90000).toISOString();
    const claimed:EmergencyOutbox={...before,status:'PROCESSING',leaseOwner:owner,leaseUntil,nextAttemptAt:leaseUntil,updatedAt:now};
    try{await client.send(new PutCommand({TableName:config.DYNAMODB_TABLE_NAME,Item:outboxItem(claimed),
      ConditionExpression:'#s = :status AND attempts = :attempts AND updatedAt = :updated',ExpressionAttributeNames:{'#s':'status'},
      ExpressionAttributeValues:{':status':before.status,':attempts':before.attempts,':updated':before.updatedAt}}))}
    catch(error){if(error instanceof Error&&error.name==='ConditionalCheckFailedException')continue;throw error}
    counts.claimed++;
    let next:EmergencyOutbox;
    try{
      // Explicit allowlist: no descriptions, requester data or shelter coordinates.
      const messageId=await publish({event:'EMERGENCY_OPENED',emergencyId:claimed.emergencyId,createdAt:claimed.createdAt},claimed.id,claimed.organizationId);
      if(!messageId)throw new Error('SNS_ACCEPTANCE_UNCONFIRMED');
      next={...claimed,status:'SNS_ACCEPTED',attempts:before.attempts+1,snsMessageId:messageId,leaseOwner:null,leaseUntil:null,updatedAt:clock().toISOString()};
    }catch{
      const attempts=before.attempts+1,failed=attempts>=10;
      next={...claimed,status:failed?'FAILED':'RETRYING',attempts,leaseOwner:null,leaseUntil:null,
        nextAttemptAt:new Date(clock().getTime()+Math.min(3600000,5000*2**Math.min(attempts-1,10))).toISOString(),updatedAt:clock().toISOString()};
    }
    // An expired worker may never overwrite a newer worker's claim or acceptance.
    try{await client.send(new PutCommand({TableName:config.DYNAMODB_TABLE_NAME,Item:outboxItem(next),ConditionExpression:'#s = :processing AND leaseOwner = :owner',
      ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':processing':'PROCESSING',':owner':owner}}))}
    catch(error){if(error instanceof Error&&error.name==='ConditionalCheckFailedException')continue;throw error}
    if(next.status==='SNS_ACCEPTED')counts.accepted++;else if(next.status==='FAILED')counts.failed++;else counts.retrying++;
  }return counts;
}
export async function handler(){
  const config=loadEnvironment();
  if(!config.EMERGENCY_NOTIFICATIONS_ENABLED)return{disabled:true,claimed:0,accepted:0,retrying:0,failed:0};
  const client=createDynamoDBDocumentClient(config);
  try{return await dispatchEmergencyOutbox(config,client,createSNSPublisher(config))}finally{client.destroy()}
}
