// Independent authenticated Edge contexts; all mutations use an isolated local table.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {startEmergencyFixture} from './emergency-fixture.mjs';
import {originalFingerprint} from './risk-fixture.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),output=path.join(root,'.verification','emergencies'),origin='http://127.0.0.1:15177';
await mkdir(output,{recursive:true});
const profile=path.join(output,'edge-'+Date.now()),sockets=[],results={checks:[],exceptions:[],pollRequests:[]};
let browser,fixture,vite,admin,manager,beforeOriginal;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,label,timeout=30000){const end=Date.now()+timeout;while(Date.now()<end){if(await check())return;await pause(100)}throw Error('Timed out: '+label)}
async function connect(url){const socket=new WebSocket(url);sockets.push(socket);await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})});let id=0;const pending=new Map(),listeners=new Map();socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(Error(m.error.message));else p.resolve(m.result)}else for(const fn of listeners.get(m.method)??[])fn(m.params)});return{send(method,params={}){return new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout: '+method))},30000);pending.set(n,{resolve,reject,timer});socket.send(JSON.stringify({id:n,method,params}))})},on(method,fn){listeners.set(method,[...(listeners.get(method)??[]),fn])}}}
async function evaluate(page,expression){const r=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value}
const text=(page,value)=>until(()=>evaluate(page,'document.body.innerText.includes('+JSON.stringify(value)+')'),value);
async function click(page,label){const predicate='(e.textContent.trim()==='+JSON.stringify(label)+'||(e.matches(".login-option")&&e.querySelector("b")?.textContent==='+JSON.stringify(label)+'))&&!e.disabled';await until(()=>evaluate(page,'[...document.querySelectorAll("button,a,summary")].some(e=>'+predicate+')'),label+' control');await evaluate(page,'[...document.querySelectorAll("button,a,summary")].find(e=>'+predicate+').click()')}
async function input(page,selector,value){await evaluate(page,`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing input');Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))})()`)}
async function check(page,selector){await evaluate(page,'document.querySelector('+JSON.stringify(selector)+').click()')}
async function viewport(page,width,height=1000){await page.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<700});await pause(100);assert.equal(await evaluate(page,'document.documentElement.scrollWidth<=innerWidth+1'),true,'Horizontal overflow at '+width)}
async function screenshot(page,name){const shot=await page.send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(output,name+'.png'),Buffer.from(shot.data,'base64'))}
const record=message=>{results.checks.push(message);console.log(message)};
try{
  beforeOriginal=await originalFingerprint();results.originalBefore=beforeOriginal;
  fixture=await startEmergencyFixture();results.fixtureTable=fixture.table;const immutableBefore=await fixture.immutable();
  vite=await createServer({root,configFile:false,plugins:[react(),tailwindcss()],base:'./',cacheDir:path.join(root,'node_modules/.vite/emergency-verification'),
    define:{'import.meta.env.VITE_DATA_MODE':JSON.stringify('api'),'import.meta.env.VITE_API_BASE_URL':JSON.stringify(fixture.origin+'/api/v1'),'import.meta.env.VITE_LOCAL_DEMO_AUTH_ENABLED':JSON.stringify('true'),'import.meta.env.VITE_API_TIMEOUT_MS':JSON.stringify('10000')},
    server:{host:'127.0.0.1',port:15177,strictPort:true,watch:{ignored:['**/.verification/**']}}});await vite.listen();
  browser=spawn(process.env.EDGE_PATH??'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
  let port,startupError;browser.on('error',e=>{startupError=e});await until(async()=>{if(startupError)throw startupError;try{port=(await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];return!!port}catch{return false}},'Edge startup');
  const endpoint='http://127.0.0.1:'+port,browserCDP=await connect((await fetch(endpoint+'/json/version').then(r=>r.json())).webSocketDebuggerUrl);
  const independentPage=async name=>{
    const{browserContextId}=await browserCDP.send('Target.createBrowserContext');const{targetId}=await browserCDP.send('Target.createTarget',{url:'about:blank',browserContextId});
    const target=(await fetch(endpoint+'/json/list').then(r=>r.json())).find(t=>t.id===targetId);assert.ok(target);
    const page=await connect(target.webSocketDebuggerUrl);page.name=name;page.context=browserContextId;
    await page.send('Runtime.enable');await page.send('Page.enable');await page.send('Network.enable');
    page.on('Runtime.exceptionThrown',p=>results.exceptions.push({page:name,error:p.exceptionDetails.exception?.description??p.exceptionDetails.text}));
    page.on('Network.requestWillBeSent',p=>{if(p.request.url.startsWith(fixture.origin+'/api/v1/emergencies')&&new URL(p.request.url).searchParams.get('limit')==='100')results.pollRequests.push({page:name,time:Date.now()})});
    await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`window.emergencyToastCount=0;document.addEventListener('DOMContentLoaded',()=>{new MutationObserver(records=>{for(const r of records)for(const n of r.addedNodes)if(n.nodeType===1&&n.matches('.emergency-toast'))window.emergencyToastCount++}).observe(document.body,{childList:true,subtree:true})})`});
    await viewport(page,1440);await page.send('Page.navigate',{url:origin+'/#/login'});await text(page,'Welcome to WarmGrid AI');return page;
  };
  admin=await independentPage('NGO Admin');await admin.send('Page.bringToFront');await click(admin,'NGO Admin');await text(admin,'Relief overview');
  await until(()=>evaluate(admin,'!!document.querySelector(".emergency-header-link")'),'admin emergency header');
  await evaluate(admin,'window.initialSnow=document.querySelector(".snowfall");true');
  // Ensure the empty baseline has completed before the other context submits.
  await until(()=>Promise.resolve(results.pollRequests.some(p=>p.page==='NGO Admin')),'initial admin poll');await pause(300);
  manager=await independentPage('Shelter Manager');await manager.send('Page.bringToFront');await click(manager,'Shelter Manager');await text(manager,'My Shelter Overview');
  assert.notEqual(admin.context,manager.context);await evaluate(manager,'window.initialSnow=document.querySelector(".snowfall");true');
  await check(manager,'.wi-header .emergency-sos');await text(manager,'Number of people affected');
  await until(()=>evaluate(manager,'!!document.querySelector("input[name=peopleAffected]")&&!document.querySelector("dialog .emergency-sos").disabled'),'assigned shelter form');
  assert.equal(await evaluate(manager,'[...document.querySelectorAll("dialog input[readonly]")].some(e=>e.value.includes("Demo West Warming Centre"))'),true);
  await input(manager,'input[name=peopleAffected]','25');await input(manager,'input[name=additionalBlanketsRequested]','15');await input(manager,'textarea[name=description]','Fictional Phase 11.7 emergency: additional blankets are urgently requested.');
  await click(manager,'Review SOS request');await text(manager,'Confirm Emergency SOS');assert.equal((await fixture.emergencies.all()).length,0,'Review step must not submit');
  await screenshot(manager,'manager-confirmation');await check(manager,'dialog input[type=checkbox]');
  // Submit from the second independent context while admin remains visible:
  // the admin must discover it through polling, without navigation or refresh.
  await admin.send('Page.bringToFront');const submittedAt=Date.now();await click(manager,'Send Emergency SOS');
  await until(async()=>(await fixture.emergencies.all()).length===1,'persisted SOS');const emergency=(await fixture.emergencies.all())[0];results.emergencyId=emergency.id;
  await until(()=>evaluate(admin,'!!document.querySelector(".emergency-banner")&&document.querySelector(".emergency-banner").textContent.includes("1 active")'),'automatic admin SOS banner',12000);
  results.notificationLatencyMs=Date.now()-submittedAt;assert.ok(results.notificationLatencyMs<12000);await screenshot(admin,'admin-live-alert');
  record('Two independent authenticated browser contexts: manager confirmation saves a real SOS and the visible admin receives an automatic in-app alert');
  await click(admin,'Open Emergency Centre');await text(admin,'View SOS details');await click(admin,'View SOS details');await text(admin,'Emergency SOS details');
  await until(()=>evaluate(admin,'!!document.querySelector(".emergency-map-marker")'),'real emergency map marker');await text(admin,'External notifications are disabled.');
  await click(admin,'Acknowledge');await check(admin,'dialog .emergency-action-confirm input[type=checkbox]');await click(admin,'Confirm status change');
  await until(async()=>(await fixture.emergencies.get(emergency.id)).status==='ACKNOWLEDGED','acknowledged SOS');
  await manager.send('Page.bringToFront');await until(()=>evaluate(manager,'!!document.querySelector("dialog .emergency-status.acknowledged")'),'manager sees acknowledgement');await screenshot(manager,'manager-acknowledged');
  record('Admin acknowledges; manager sees the persisted acknowledgement, status and request history without reloading');
  await admin.send('Page.bringToFront');await click(admin,'Review allocation plan');await text(admin,'Review Emergency Allocation');await text(admin,'Available collection centre stock');await click(admin,'Data quality and freshness');await text(admin,'AI recommendations are unavailable.');
  assert.equal(await fixture.immutable(),immutableBefore,'SOS and AI-outage review must not mutate stock, requirements, allocations or deliveries');
  await screenshot(admin,'admin-allocation-review');
  const protectedAction=await fixture.api('shelter-manager','/allocations','POST',{shelterId:'SH-105',collectionCentreId:'CC-1',resourceType:'BLANKET',quantity:1});assert.equal(protectedAction.status,403);
  await input(admin,'dialog .emergency-reconciliation textarea','Additional SOS demand remains excluded until the shelter requirements are explicitly reviewed.');
  await check(admin,'dialog .emergency-reconciliation input[type=checkbox]');await click(admin,'Record reconciliation');await until(()=>evaluate(admin,'!!document.querySelector("dialog .emergency-detail-heading")'),'back to emergency details');
  await click(admin,'Mark in progress');await check(admin,'dialog .emergency-action-confirm input[type=checkbox]');await click(admin,'Confirm status change');
  await until(async()=>(await fixture.emergencies.get(emergency.id)).status==='IN_PROGRESS','SOS in progress');
  await click(admin,'Resolve emergency');await input(admin,'dialog .emergency-action-confirm textarea','Fictional emergency coordination has been completed and verified by the NGO.');await check(admin,'dialog .emergency-action-confirm input[type=checkbox]');await click(admin,'Confirm status change');
  await until(async()=>(await fixture.emergencies.get(emergency.id)).status==='RESOLVED','resolved SOS');await screenshot(admin,'admin-resolved');
  await manager.send('Page.bringToFront');await until(()=>evaluate(manager,'!!document.querySelector("dialog .emergency-status.resolved")'),'manager sees resolution');await text(manager,'Fictional emergency coordination has been completed');
  await until(()=>evaluate(manager,'document.querySelectorAll(".emergency-timeline li").length===5'),'complete request history');
  record('AI outage leaves SOS usable; stock review and explicit reconciliation preserve demand, inventory and approval safeguards; resolution reaches the manager');
  await click(manager,'Close');
  for(const width of[1440,1024,768,430,390,360]){await viewport(manager,width,width<700?844:1000);await viewport(admin,width,width<700?844:1000)}
  await manager.send('Page.bringToFront');await screenshot(manager,'manager-mobile');await check(manager,'.wi-header .emergency-sos');await until(()=>evaluate(manager,'!!document.querySelector("dialog input[name=peopleAffected]")'),'loaded mobile SOS form');assert.equal(await evaluate(manager,'document.querySelector("dialog").scrollWidth<=document.querySelector("dialog").clientWidth+1'),true,'Mobile SOS form fits dialog');await screenshot(manager,'manager-mobile-form');await click(manager,'Close');
  await admin.send('Page.bringToFront');await click(admin,'Close');await screenshot(admin,'admin-mobile-centre');
  for(const page of[manager,admin]){assert.equal(await evaluate(page,'document.querySelectorAll(".snowfall").length===1&&document.querySelector(".snowfall")===initialSnow'),true,'Global snowfall preserved');assert.equal(await evaluate(page,'Object.keys(localStorage).length'),0,'No emergency or auth data persisted in browser storage')}
  assert.equal(await evaluate(admin,'window.emergencyToastCount'),1,'No duplicate admin emergency toasts');
  for(const role of['donor','volunteer']){assert.equal((await fixture.api(role,'/emergencies')).status,403);assert.equal((await fixture.api(role,'/emergencies/'+emergency.id)).status,403)}
  assert.equal(await fixture.immutable(),immutableBefore);const originalAfter=await originalFingerprint();results.originalAfter=originalAfter;assert.deepEqual(originalAfter,beforeOriginal,'Existing demo records unchanged');
  assert.deepEqual(results.exceptions,[],'No browser exceptions');record('Mobile layouts and forms, role restrictions, no duplicate toasts, no browser storage of private records, unchanged demo data and persistent global snowfall');
  await writeFile(path.join(output,'results.json'),JSON.stringify(results,null,2));console.log('Emergency browser verification passed.');
}catch(error){results.failure=error.stack;for(const page of[admin,manager].filter(Boolean))try{results[page.name+'State']=await evaluate(page,'({hash:location.hash,text:document.body.innerText.slice(-3500)})');await screenshot(page,'failure-'+page.name.replaceAll(' ','-'))}catch{}await writeFile(path.join(output,'results.json'),JSON.stringify(results,null,2));console.error(error);process.exitCode=1}
finally{for(const socket of sockets)socket.close();browser?.kill();await vite?.close();await fixture?.close()}
