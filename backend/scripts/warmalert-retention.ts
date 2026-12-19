// Explicit local maintenance; only expired WarmAlert report records are eligible.
import {DeleteCommand,QueryCommand} from '@aws-sdk/lib-dynamodb';
import {createDynamoDBDocumentClient} from '../src/config/dynamodb';
import {localConfiguration} from '../src/database/local';
async function main(){
 const args=process.argv.slice(2);if(args.some(a=>!['--apply','--dry-run'].includes(a))||args.includes('--apply')&&args.includes('--dry-run'))throw Error('Use --dry-run or --apply');
 const config=localConfiguration(),client=createDynamoDBDocumentClient(config);let examined=0,expired=0,removed=0,cursor:Record<string,unknown>|undefined;
 try{do{const page=await client.send(new QueryCommand({TableName:config.DYNAMODB_TABLE_NAME,KeyConditionExpression:'PK = :pk',ExpressionAttributeValues:{':pk':'WARMALERT#REPORTS'},ConsistentRead:true,ProjectionExpression:'PK, SK, expiresAtEpoch',Limit:100,...(cursor?{ExclusiveStartKey:cursor}:{})}));
  for(const item of page.Items??[]){examined++;if(Number(item.expiresAtEpoch)>Date.now()/1000)continue;expired++;if(args.includes('--apply')){await client.send(new DeleteCommand({TableName:config.DYNAMODB_TABLE_NAME,Key:{PK:item.PK,SK:item.SK},ConditionExpression:'expiresAtEpoch <= :now',ExpressionAttributeValues:{':now':Math.floor(Date.now()/1000)}}));removed++}}
  cursor=page.LastEvaluatedKey;
 }while(cursor);console.log(JSON.stringify({mode:args.includes('--apply')?'APPLY':'DRY_RUN',examined,expired,removed,table:config.DYNAMODB_TABLE_NAME}))}finally{client.destroy()}
}
void main().catch(()=>{console.error('WarmAlert retention maintenance failed. No other entity types are targeted.');process.exitCode=1});
