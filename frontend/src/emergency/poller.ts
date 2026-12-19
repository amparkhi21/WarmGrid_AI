/** One request at a time, with immediate focus refresh and complete cancellation. */
export function createEmergencyPoller<T>(options:{
  load:(signal:AbortSignal)=>Promise<T>;onData:(data:T)=>void;onError:(error:unknown)=>void;isVisible:()=>boolean;
  schedule?:(fn:()=>void,ms:number)=>ReturnType<typeof setTimeout>;cancel?:(id:ReturnType<typeof setTimeout>)=>void;
}){
  const schedule=options.schedule??setTimeout,cancel=options.cancel??clearTimeout;
  let active=false,inFlight=false,queued=false,timer:ReturnType<typeof setTimeout>|undefined,controller:AbortController|undefined;
  const clear=()=>{if(timer!==undefined)cancel(timer);timer=undefined};
  async function refresh(){
    clear();if(!active||!options.isVisible())return;
    if(inFlight){queued=true;return}
    inFlight=true;const request=new AbortController();controller=request;
    try{const data=await options.load(request.signal);if(active&&!request.signal.aborted)options.onData(data)}
    catch(error){if(active&&!request.signal.aborted)options.onError(error)}
    finally{inFlight=false;if(controller===request)controller=undefined;
      if(active&&options.isVisible()){if(queued){queued=false;void refresh()}else timer=schedule(()=>{void refresh()},5000)}else queued=false;
    }
  }
  return{start(){active=true;void refresh()},refresh:()=>{void refresh()},pause(){clear();queued=false;controller?.abort()},stop(){active=false;clear();queued=false;controller?.abort()}};
}
