import './intelligence/intelligence.css';
import './business/business.css';
import './winter/winter.css';
import {lazy,Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import {HashRouter} from 'react-router-dom';
import {AuthProvider,AuthApplication} from './auth/AuthApp';
import {createAuthStore,demoAllowed} from './auth/session';
import {loadConfig} from './config/env';
import {createApiClient} from './api/client';
import {createHealthService} from './services/health';
import {createConnectionStore} from './api/connection';
import {ErrorState,LoadingState} from './components/ApiStates';
import './style.css';
const App=lazy(()=>import('./MockApp'));
function Bootstrap(){
 try{
  const config=loadConfig((import.meta as ImportMeta & {env:Record<string,unknown>}).env);
  const connection=createConnectionStore(createHealthService(createApiClient(config)),config.mode==='api');
  const env=(import.meta as ImportMeta & {env:Record<string,unknown>}).env;
  const enabled=demoAllowed(env.DEV===true,env.VITE_LOCAL_DEMO_AUTH_ENABLED,config,window.location.hostname);
  const auth=createAuthStore(config,enabled);
  return <HashRouter>{config.mode==='mock'?<Suspense fallback={<LoadingState/>}><App config={config} connection={connection}/></Suspense>:<AuthProvider store={auth}><AuthApplication connection={connection} enabled={enabled}/></AuthProvider>}</HashRouter>;
 }catch(error){return <main className="content"><h1>WarmGrid configuration</h1><ErrorState error={{message:error instanceof Error?error.message:'Check frontend environment configuration.'}}/></main>}
}
createRoot(document.getElementById('root')!).render(<Bootstrap/>);
