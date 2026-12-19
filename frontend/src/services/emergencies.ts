import type {ApiClient} from '../api/client';
import {entityId,reader,type ReadOptions,type MutationOptions} from './shared';
import type {Emergency,EmergencyHistory,EmergencyPage,EmergencyReview,EmergencyType} from '../emergency/types';
export function createEmergencyService(client:ApiClient){
  const get=reader(client),path=(id:string)=>'/emergencies/'+entityId(id);
  return{
    list:(params:{status?:string;shelterId?:string;cursor?:string;limit?:number}={},options?:ReadOptions)=>get<EmergencyPage>('/emergencies',params,options),
    get:(id:string,options?:ReadOptions)=>client.get<Emergency>(path(id),options),
    history:(id:string,options?:ReadOptions)=>client.get<{items:EmergencyHistory[]}>(path(id)+'/history',options),
    create:(body:{shelterId:string;emergencyType:EmergencyType;peopleAffected:number;additionalBlanketsRequested:number;description:string;confirmed:true},options:MutationOptions)=>client.post<Emergency>('/emergencies',body,options),
    transition:(id:string,action:'acknowledge'|'in-progress'|'resolve'|'cancel',body:{version:number;reason?:string},options:MutationOptions)=>client.patch<Emergency>(path(id)+'/'+action,body,options),
    review:(id:string,options?:ReadOptions)=>client.get<EmergencyReview>(path(id)+'/allocation-review',options),
    reconcile:(id:string,body:{version:number;requirementVersion:number;decision:'REPRESENTED_IN_REQUIREMENTS'|'EXCLUDED_PENDING_UPDATE';note:string},options:MutationOptions)=>client.patch<Emergency>(path(id)+'/reconcile-demand',body,options),
    link:(id:string,body:{version:number;allocationId:string},options:MutationOptions)=>client.patch<Emergency>(path(id)+'/link-allocation',body,options),
  };
}
