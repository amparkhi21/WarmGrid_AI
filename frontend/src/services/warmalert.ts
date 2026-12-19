import type {ApiClient} from '../api/client';
import type {ReadOptions,MutationOptions} from './shared';
import type {CitizenSubmission,CitizenReceipt,PublicProgress,CitizenPage,CitizenReport,CitizenAction,ServiceArea,ApproximateLocation} from '../warmalert/types';
export function createWarmAlertService(client:ApiClient){return{
 submit:(body:CitizenSubmission,options:MutationOptions)=>client.post<CitizenReceipt>('/public/warmalert/reports',body,options),
 track:(body:{reference:string;trackingCode:string},options?:ReadOptions)=>client.post<PublicProgress>('/public/warmalert/track',body,options),
 list:(options?:ReadOptions)=>client.get<CitizenPage>('/warmalert/reports',options),
 get:(reference:string,options?:ReadOptions)=>client.get<CitizenReport>('/warmalert/reports/'+encodeURIComponent(reference),options),
 act:(reference:string,action:CitizenAction,body:{version:number;confirmed:true;note:string;volunteerId?:string},options:MutationOptions)=>client.patch<CitizenReport>('/warmalert/reports/'+encodeURIComponent(reference)+'/'+action,body,options),
 coverage:(options?:ReadOptions)=>client.get<ServiceArea|null>('/warmalert/service-area',options),
 configure:(body:{city:string;areas:string[];location:ApproximateLocation|null;radiusKm:number;enabled:boolean;confirmed:true},options:MutationOptions)=>client.put<{area:ServiceArea;routed:number}>('/warmalert/service-area',body,options),
 volunteers:(options?:ReadOptions)=>client.get<{items:{id:string;name:string;userId:string}[]}>('/warmalert/volunteers',options),
}}
