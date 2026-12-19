import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {Link} from 'react-router-dom';
import {Siren,X} from 'lucide-react';
import {useAuth} from '../auth/AuthApp';
import {createEmergencyPoller} from './poller';
import type {EmergencyPage} from './types';

const empty={data:null as EmergencyPage|null,error:'',refresh:()=>{},openSOS:()=>{},closeSOS:()=>{},showSOS:false};
const Context=createContext(empty);
export const useEmergencies=()=>useContext(Context);
export function EmergencyProvider({children}:{children:ReactNode}){
  const{user,permissions,store}=useAuth();
  const allowed=!!user&&(permissions.includes('emergencies:manage')||permissions.includes('emergencies:read:assigned'));
  const scope=allowed?user!.organization.id+':'+user!.id:'';
  const[state,setState]=useState<{scope:string;data:EmergencyPage|null;error:string}>({scope:'',data:null,error:''});
  const[showSOS,setShowSOS]=useState(false),[toast,setToast]=useState<{scope:string;message:string}|null>(null);
  const refresh=useRef(()=>{});
  useEffect(()=>{
    setShowSOS(false);setToast(null);if(!scope)return;
    let initial=true;const seen=new Map<string,string>();
    const poller=createEmergencyPoller({isVisible:()=>!document.hidden,
      load:signal=>store.services.emergencies.list({limit:100},{signal}).then(r=>r.data),
      onData:data=>{
        if(!initial){const fresh=data.items.filter(e=>!seen.has(e.id)&&e.status==='OPEN');
          if(user!.role==='NGO_ADMIN'&&fresh.length)setToast({scope,message:fresh.length===1?'New Emergency SOS from '+fresh[0]!.shelterName:fresh.length+' new Emergency SOS requests'});
          if(user!.role==='SHELTER_MANAGER'&&data.items.some(e=>seen.has(e.id)&&seen.get(e.id)!==e.status))setToast({scope,message:'The NGO updated your emergency request. Open Emergency Centre to track its status.'});
        }
        initial=false;for(const e of data.items)seen.set(e.id,e.status);while(seen.size>500)seen.delete(seen.keys().next().value!);
        setState({scope,data,error:''});
      },onError:()=>setState(previous=>({scope,data:previous.scope===scope?previous.data:null,error:'Emergency updates are unavailable. Last known records may be out of date.'})),
    });
    refresh.current=poller.refresh;
    const visibility=()=>{if(document.hidden)poller.pause();else poller.refresh()};
    window.addEventListener('focus',poller.refresh);document.addEventListener('visibilitychange',visibility);
    window.addEventListener('warmgrid-emergency-updated',poller.refresh);poller.start();
    return()=>{poller.stop();refresh.current=()=>{};window.removeEventListener('focus',poller.refresh);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('warmgrid-emergency-updated',poller.refresh)};
  },[scope,store]);
  const visible=scope&&state.scope===scope?state:{data:null,error:''};
  return <Context.Provider value={{...visible,refresh:()=>refresh.current(),showSOS:!!scope&&showSOS,openSOS:()=>setShowSOS(true),closeSOS:()=>setShowSOS(false)}}>
    {children}
    {toast?.scope===scope&&<div className="emergency-toast" role="status"><Siren size={20}/><Link to="/emergencies" onClick={()=>setToast(null)}>{toast.message}</Link><button type="button" aria-label="Dismiss emergency notification" onClick={()=>setToast(null)}><X size={17}/></button></div>}
  </Context.Provider>;
}
