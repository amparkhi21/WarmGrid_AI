import type { AppConfig } from '../config/env';
import type { AuthContext, DemoIdentityId } from '../types/contracts';
import { createApiClient } from '../api/client';
import { createServices } from '../services';
import { ApiError, isRecord } from '../api/errors';
export interface Session { user: AuthContext['profile'] | null; permissions: string[]; loading: boolean; error: string }
export function demoAllowed(dev:boolean, enabled:unknown, config:AppConfig, host:string) {
 return dev && enabled==='true' && config.mode==='api' && ['localhost','127.0.0.1','[::1]'].includes(host) && ['localhost','127.0.0.1','[::1]'].includes(new URL(config.apiBaseUrl).hostname);
}
export function createAuthStore(config:AppConfig, allowed:boolean, dependencies:{fetch?:typeof fetch;schedule?:typeof setTimeout;cancel?:typeof clearTimeout}={}) {
 let token:string|undefined, generation=0, controller=new AbortController(), timer:ReturnType<typeof setTimeout>|undefined;
 let state:Session={user:null,permissions:[],loading:false,error:''}; const listeners=new Set<()=>void>();
 const emit=(next:Session)=>{state=next;listeners.forEach(fn=>fn())};
 const clear=(error='')=>{generation++;token=undefined;controller.abort();controller=new AbortController();if(timer)(dependencies.cancel??clearTimeout)(timer);emit({user:null,permissions:[],loading:false,error})};
 const services=createServices(createApiClient(config,{fetch:dependencies.fetch,getAccessToken:()=>token,onUnauthorized:()=>{if(token)clear('Your session expired. Please sign in again.')}}));
 return {getSnapshot:()=>state,subscribe:(fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn)}},services,signal:()=>controller.signal,logout:()=>clear(),
 async login(identity:DemoIdentityId){
  if(state.loading)return;
  if(!allowed){clear('Local demo access is unavailable in this environment.');return}
  if(!['ngo-admin','shelter-manager','volunteer','donor'].includes(identity)){clear('Choose a predefined demo identity.');return}
  clear();const current=generation,signal=controller.signal;emit({...state,loading:true});
  try{
   const result=(await services.auth.demoLogin(identity,{signal})).data;
   if(current!==generation)return;
   if(!isRecord(result)||typeof result.accessToken!=='string'||!result.accessToken||result.tokenType!=='Bearer'||!Number.isFinite(result.expiresIn)||result.expiresIn<=0||result.expiresIn>86400)throw Error();
   token=result.accessToken;
   timer=(dependencies.schedule??setTimeout)(()=>clear('Your session expired. Please sign in again.'),result.expiresIn*1000);
   const [profile,permissionResult]=await Promise.all([services.auth.me({signal}),services.auth.permissions({signal})]);
   if(current!==generation)return;
   const user=profile.data,p=permissionResult.data;
   if(!isRecord(user)||typeof user.id!=='string'||typeof user.name!=='string'||!['NGO_ADMIN','SHELTER_MANAGER','VOLUNTEER','DONOR'].includes(user.role)||!isRecord(user.organization)||typeof user.organization.id!=='string'||typeof user.organization.name!=='string'||p.role!==user.role||!Array.isArray(p.permissions)||!p.permissions.every(v=>typeof v==='string')||!p.permissions.includes('profile:read:self')||!p.permissions.includes('permissions:read:self'))throw Error();
   emit({user,permissions:[...p.permissions],loading:false,error:''});
  }catch(error){if(current===generation)clear(error instanceof ApiError?error.message:'The authentication response could not be verified. Please try again.')}
 }};
}
export type AuthStore=ReturnType<typeof createAuthStore>;
export const features:readonly (readonly string[])[]=[
 ['/pickups','Pickup Requests','pickups:manage'],['/my-pickups','My Pickups','pickups:own'],['/donation-pickups','Donation Pickups','pickups:volunteer'],['/community-assistance','Community Assistance','citizen-reports:assigned'],['/emergencies','Emergency Centre','emergencies:manage','emergencies:read:assigned'],['/','Dashboard','profile:read:self'],['/shelters','Shelters','shelters:manage','shelters:read:assigned'],['/collection-centres','Collection centres','collection-centres:manage','collection-centres:read:eligible'],['/inventory','Inventory','inventory:read'],['/donations','Donations','donations:read','donations:read:own'],['/volunteers','Volunteers','volunteers:read'],['/allocation','Allocations','allocations:manage','allocations:read:assigned'],['/deliveries','Deliveries','deliveries:manage','deliveries:read:assigned','deliveries:read:own'],['/opportunities','Delivery opportunities','deliveries:read:available'],['/history','Activity timeline','profile:read:self'],['/availability','Availability','volunteers:availability:self'],['/analytics','Analytics','audit:read'],['/ai','AI Intelligence','shelters:manage','shelters:read:assigned'],['/simulations','Simulations','allocations:manage'],['/alerts','Alerts','profile:read:self']
];
export const permitted=(permissions:readonly string[],feature:readonly string[])=>feature.slice(2).some(p=>permissions.includes(p));
