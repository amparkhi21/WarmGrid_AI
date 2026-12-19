import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {Link} from 'react-router-dom';
import {PackageOpen,Truck,X} from 'lucide-react';
import {useAuth} from '../auth/AuthApp';
import {createEmergencyPoller} from '../emergency/poller';
import {pickupRoute,type PickupPage} from './types';
const Context=createContext({data:null as PickupPage|null,error:'',refresh:()=>{}});
export const usePickups=()=>useContext(Context);
export const refreshPickups=()=>window.dispatchEvent(new Event('warmgrid-pickup-updated'));
export function PickupProvider({children}:{children:ReactNode}){
 const{store,user,permissions}=useAuth(),allowed=permissions.some(p=>p.startsWith('pickups:')),scope=allowed?user!.organization.id+':'+user!.id:'';
 const[state,setState]=useState<{scope:string;data:PickupPage|null;error:string}>({scope:'',data:null,error:''}),[toast,setToast]=useState<{scope:string;message:string}|null>(null),refresh=useRef(()=>{});
 useEffect(()=>{setToast(null);if(!scope)return;let initial=true;const seen=new Map<string,number>();const poller=createEmergencyPoller({isVisible:()=>!document.hidden,load:signal=>store.services.pickups.list({signal}).then(r=>r.data),onData:data=>{
  if(!initial){const fresh=data.items.some(r=>!seen.has(r.id));const changed=data.items.some(r=>seen.has(r.id)&&seen.get(r.id)!==r.version);if(fresh||changed)setToast({scope,message:user!.role==='NGO_ADMIN'&&fresh?'New donation pickup request':user!.role==='VOLUNTEER'?'Your donation pickup assignments were updated':'Your donation pickup status was updated'})}
  initial=false;for(const p of data.items)seen.set(p.id,p.version);while(seen.size>500)seen.delete(seen.keys().next().value!);setState({scope,data,error:''});
 },onError:()=>setState(previous=>({scope,data:previous.scope===scope?previous.data:null,error:'Pickup updates could not refresh. Displayed records may be out of date.'}))});refresh.current=poller.refresh;const visibility=()=>document.hidden?poller.pause():poller.refresh();poller.start();document.addEventListener('visibilitychange',visibility);window.addEventListener('focus',poller.refresh);window.addEventListener('warmgrid-pickup-updated',poller.refresh);return()=>{poller.stop();refresh.current=()=>{};document.removeEventListener('visibilitychange',visibility);window.removeEventListener('focus',poller.refresh);window.removeEventListener('warmgrid-pickup-updated',poller.refresh)};
 },[scope,store]);const visible=scope&&state.scope===scope?state:{data:null,error:''};
 return <Context.Provider value={{...visible,refresh:()=>refresh.current()}}>{children}{toast?.scope===scope&&<div className="emergency-toast pickup-toast" role="status"><Truck size={21}/><Link to={pickupRoute(user?.role)} onClick={()=>setToast(null)}>{toast.message}</Link><button aria-label="Dismiss pickup notification" onClick={()=>setToast(null)}><X size={17}/></button></div>}</Context.Provider>;
}
export function PickupHeader(){const{user}=useAuth(),{data}=usePickups();if(user?.role!=='NGO_ADMIN'||!data?.pendingCount)return null;return <Link className="wp-pending" to="/pickups" aria-label={data.pendingCount+' pending pickup requests'}><Truck size={17}/><b>{data.pendingCount}</b></Link>}
export function PickupDashboardSummary(){const{user}=useAuth(),{data}=usePickups();if(!['DONOR','VOLUNTEER'].includes(user?.role??''))return null;return <section className="wi-card wa-community-summary wp-dashboard"><PackageOpen size={26}/><div><h2>{user?.role==='DONOR'?'Donate from your doorstep':'Donation Pickups'}</h2><p>{user?.role==='DONOR'?'Request collection, follow inspection and see accepted quantities.':(data?.activeCount??0)+' active assigned pickups. Private details unlock only for assigned volunteers.'}</p></div><Link className="primary" to={user?.role==='DONOR'?'/my-pickups?new=1':'/donation-pickups'}>{user?.role==='DONOR'?'Schedule Pickup':'View donation pickups'}</Link></section>}
