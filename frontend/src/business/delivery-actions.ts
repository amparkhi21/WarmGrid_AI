import type {Delivery} from '../types/contracts';
export type DeliveryAction={action:'claim'|'unclaim'|'pickup'|'start-transit'|'complete'|'fail'|'return';label:string;confirm?:boolean};
export function deliveryActions(record:Delivery,role:string,volunteerId?:string,availability?:string):DeliveryAction[]{
 if(role==='VOLUNTEER'){
  if(record.status==='PENDING')return availability==='AVAILABLE'&&!record.reviewRequired&&('eligible'in record?record.eligible:true)?[{action:'claim',label:'Claim delivery'}]:[];
  if(!('volunteerId'in record)||record.volunteerId!==volunteerId)return [];
  if(record.status==='CLAIMED')return [{action:'unclaim',label:'Withdraw claim'},...(!record.pickupRequestedAt?[{action:'pickup' as const,label:'Request pickup'}]:[])];
  if(record.status==='PICKED_UP')return [{action:'start-transit',label:'Start transit'},{action:'fail',label:'Report failure'}];
  if(record.status==='IN_TRANSIT')return [...(!record.completionRequestedAt?[{action:'complete' as const,label:'Request receipt'}]:[]),{action:'fail',label:'Report failure'}];
  if(record.status==='FAILED'&&!record.returnRequestedAt)return [{action:'return',label:'Request physical return'}];
 }
 if(!('pickupRequestedAt'in record))return [];
 if(role==='NGO_ADMIN'&&record.status==='CLAIMED'&&record.pickupRequestedAt)return [{action:'pickup',label:'Confirm pickup',confirm:true}];
 if(['NGO_ADMIN','SHELTER_MANAGER'].includes(role)&&record.status==='IN_TRANSIT'&&record.completionRequestedAt)return [{action:'complete',label:'Confirm delivery receipt',confirm:true}];
 if(role==='NGO_ADMIN'&&record.status==='FAILED'&&record.returnRequestedAt)return [{action:'return',label:'Confirm physical return',confirm:true}];
 return [];
}
