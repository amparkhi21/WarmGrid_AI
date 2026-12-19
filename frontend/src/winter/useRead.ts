import {useEffect,useRef,useState} from 'react';
import {useAuth} from '../auth/AuthApp';
export function useRead<T>(key:string,load:(signal:AbortSignal)=>Promise<T>,enabled=true){
 const {store,user}=useAuth(),loader=useRef(load);loader.current=load;
 const [result,setResult]=useState<{key:string;data?:T;error?:string}>({key:''}),[revision,setRevision]=useState(0);
 useEffect(()=>{if(!key.startsWith('alert-summary'))return;const refresh=()=>setRevision(n=>n+1);window.addEventListener('warmgrid-business-updated',refresh);return()=>window.removeEventListener('warmgrid-business-updated',refresh)},[key]);
 useEffect(()=>{if(!enabled)return;let active=true;const controller=new AbortController(),session=store.signal();const abort=()=>controller.abort();session.addEventListener('abort',abort);setResult({key});
 void loader.current(controller.signal).then(data=>{if(active&&!controller.signal.aborted)setResult({key,data})}).catch(()=>{if(active&&!controller.signal.aborted)setResult({key,error:'This information could not be loaded. Please try again.'})});
 return()=>{active=false;controller.abort();session.removeEventListener('abort',abort)};
 },[key,revision,enabled,store,user]);
 return {...(result.key===key?result:{}),retry:()=>setRevision(n=>n+1)};
}
