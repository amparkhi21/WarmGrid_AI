import type {ApiClient} from '../api/client';
import type {ReadOptions,MutationOptions} from './shared';
import type {Pickup,PickupPage,PickupItem,PickupAction,PickupActionBody} from '../pickup/types';
export function createPickupService(client:ApiClient){return{
 list:(options?:ReadOptions)=>client.get<PickupPage>('/pickups',options),
 get:(id:string,options?:ReadOptions)=>client.get<Pickup>('/pickups/'+encodeURIComponent(id),options),
 create:(body:{donorName:string;contactNumber:string;address:string;city:string;landmark:string;preferredAt:string;items:PickupItem[];instructions:string;confirmed:true},options:MutationOptions)=>client.post<Pickup>('/pickups',body,options),
 act:(id:string,action:PickupAction,body:PickupActionBody,options:MutationOptions)=>client.patch<Pickup>('/pickups/'+encodeURIComponent(id)+'/'+action,body,options),
 directories:(options?:ReadOptions)=>client.get<{centres:{id:string;name:string;area:string}[];volunteers:{id:string;name:string}[]}>('/pickups/directories',options),
}}
