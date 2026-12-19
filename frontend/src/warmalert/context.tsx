import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {Link} from 'react-router-dom';
import {HeartHandshake,X} from 'lucide-react';
import {useAuth} from '../auth/AuthApp';
import {createEmergencyPoller} from '../emergency/poller';
import type {CitizenPage} from './types';
const Context=createContext({data:null as CitizenPage|null,error:'',refresh:()=>{}});
export const useWarmAlerts=()=>useContext(Context);
export const refreshWarmAlerts=()=>window.dispatchEvent(new Event('warmgrid-warmalert-updated'));
export function WarmAlertProvider({children}:{children:ReactNode}){
 const{store,user,permissions}=useAuth(),allowed=permissions.includes('citizen-reports:manage')||permissions.includes('citizen-reports:assigned'),scope=allowed?user!.organization.id+':'+user!.id:'';
 const[state,setState]=useState<{scope:string;data:CitizenPage|null;error:string}>({scope:'',data:null,error:''}),[toast,setToast]=useState<{scope:string;message:string}|null>(null),refresh=useRef(()=>{});
 useEffect(()=>{setToast(null);if(!scope)return;let initial=true;const seen=new Map<string,number>();
  const poller=createEmergencyPoller({isVisible:()=>!document.hidden,load:signal=>store.services.warmalert.list({signal}).then(r=>r.data),onData:data=>{
   if(!initial){const fresh=data.items.filter(r=>!seen.has(r.reference));if(fresh.length)setToast({scope,message:user!.role==='NGO_ADMIN'?'New WarmAlert citizen report received':'A community assistance report has been assigned to you'});
    else if(user!.role==='VOLUNTEER'&&data.items.some(r=>seen.has(r.reference)&&seen.get(r.reference)!==r.version))setToast({scope,message:'Your community assistance assignment was updated'});}
   initial=false;for(const r of data.items)seen.set(r.reference,r.version);while(seen.size>300)seen.delete(seen.keys().next().value!);setState({scope,data,error:''});
  },onError:()=>setState(previous=>({scope,data:previous.scope===scope?previous.data:null,error:'Citizen report updates could not refresh. Try again.'}))});
  refresh.current=poller.refresh;const visibility=()=>document.hidden?poller.pause():poller.refresh();poller.start();
  document.addEventListener('visibilitychange',visibility);window.addEventListener('focus',poller.refresh);window.addEventListener('warmgrid-warmalert-updated',poller.refresh);
  return()=>{poller.stop();refresh.current=()=>{};document.removeEventListener('visibilitychange',visibility);window.removeEventListener('focus',poller.refresh);window.removeEventListener('warmgrid-warmalert-updated',poller.refresh)};
 },[scope,store]);
 const visible=scope&&state.scope===scope?state:{data:null,error:''};
 return <Context.Provider value={{...visible,refresh:()=>refresh.current()}}>{children}{toast?.scope===scope&&<div className="emergency-toast warmalert-toast" role="status"><HeartHandshake size={21}/><Link to={user?.role==='NGO_ADMIN'?'/emergencies?tab=citizens':'/community-assistance'} onClick={()=>setToast(null)}>{toast.message}</Link><button aria-label="Dismiss community assistance notification" onClick={()=>setToast(null)}><X size={17}/></button></div>}</Context.Provider>;
}
export function CitizenHeader(){const{user}=useAuth(),{data}=useWarmAlerts();if(user?.role!=='NGO_ADMIN'||!data?.pendingCount)return null;return <Link className="wa-pending" to="/emergencies?tab=citizens" aria-label={data.pendingCount+' pending citizen reports'}><HeartHandshake size={17}/><b>{data.pendingCount}</b></Link>}
export function CommunitySummary(){const{data}=useWarmAlerts();return <section className="wi-card wa-community-summary"><HeartHandshake size={24}/><div><h2>Community Assistance</h2><p>{data?data.activeCount+' active assigned community requests':'Review your authorized community assignments.'}</p></div><Link className="secondary" to="/community-assistance">View assigned reports</Link></section>}
