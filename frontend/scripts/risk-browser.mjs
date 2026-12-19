// Actual authenticated UI + Express + FastAPI. Mutations are redirected to a new local fixture table.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {originalFingerprint,startRiskFixture} from './risk-fixture.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),output=path.join(root,'.verification'),origin='http://localhost:5174';
await mkdir(output,{recursive:true});
const profile=path.join(output,'edge-115c-'+Date.now()),results={checks:[],exceptions:[],consoleErrors:[],httpErrors:[],originalRisks:[],fixtureRisks:[]};
const sockets=[],responses=new Map(),pendingResponses=new Map();let browser,fixture,cdp,evaluate,phase='original',before;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,label,timeout=90000){const end=Date.now()+timeout;while(Date.now()<end){try{const result=await check();if(result)return result}catch{}await pause(100)}throw Error('Timed out: '+label)}
async function connect(url){const socket=new WebSocket(url);sockets.push(socket);await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})});let id=0;const pending=new Map(),listeners=new Map();socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p?.timer);if(m.error)p?.reject(Error(m.error.message));else p?.resolve(m.result)}else for(const fn of listeners.get(m.method)??[])fn(m.params)});return {send(method,params={}){return new Promise((resolve,reject)=>{const key=++id,timer=setTimeout(()=>{pending.delete(key);reject(Error('CDP timeout: '+method))},15000);pending.set(key,{resolve,reject,timer});socket.send(JSON.stringify({id:key,method,params}))})},on(method,fn){const list=listeners.get(method)??[];list.push(fn);listeners.set(method,list)}}}
const expectedLevel=r=>r?.riskScore==null?'Unknown':r.riskLevel??'Unknown';
const palette={Unknown:'#94a3b8',Critical:'#ef4444',High:'#f97316',Moderate:'#eab308',Low:'#10b981'};
try{
 before=await originalFingerprint();results.originalBefore=before;
 assert.equal((await fetch(origin)).status,200);
 browser=spawn(process.env.EDGE_PATH??'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
 const port=await until(async()=>(await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0],'browser startup');
 const target=await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'}).then(r=>r.json());cdp=await connect(target.webSocketDebuggerUrl);
 cdp.on('Runtime.exceptionThrown',p=>results.exceptions.push(p.exceptionDetails.exception?.description??p.exceptionDetails.text));
 cdp.on('Runtime.consoleAPICalled',p=>{if(p.type==='error')results.consoleErrors.push(p.args.map(a=>a.value??a.description).join(' '))});
 cdp.on('Network.responseReceived',p=>{if(p.response.url.includes('/api/v1/')){const pathname=new URL(p.response.url).pathname;if(p.response.status>=400)results.httpErrors.push({phase,path:pathname,status:p.response.status});if(pathname.includes('/ai/risk/')||pathname==='/api/v1/dashboard/ai')pendingResponses.set(p.requestId,{phase,path:pathname})}});
 cdp.on('Network.loadingFinished',async p=>{const entry=pendingResponses.get(p.requestId);if(!entry)return;pendingResponses.delete(p.requestId);try{const result=await cdp.send('Network.getResponseBody',{requestId:p.requestId});const json=JSON.parse(result.base64Encoded?Buffer.from(result.body,'base64').toString():result.body);if(json.success)responses.set(entry.phase+':'+entry.path,json.data)}catch{}});
 await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Network.enable');
 evaluate=async expression=>{const r=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value};
 const text=label=>until(()=>evaluate('document.body.innerText.includes('+JSON.stringify(label)+')'),label);
 const click=async label=>{await until(()=>evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==='+JSON.stringify(label)+'&&!b.disabled)'), 'button '+label);return evaluate('(()=>{const b=[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+'&&!b.disabled);if(!b)throw Error("Missing enabled button: "+'+JSON.stringify(label)+');b.click()})()')};
 const spa=async(route,label)=>{await evaluate('location.hash='+JSON.stringify(route));await text(label)};
 const login=async()=>{await text('Welcome to WarmGrid AI');await evaluate('[...document.querySelectorAll(".login-option")].find(b=>b.querySelector("b").textContent==="NGO Admin").click()');await text('Relief overview')};
 const choose=async(label,value)=>{await evaluate('(()=>{const el=[...document.querySelectorAll("label")].find(l=>l.textContent.includes('+JSON.stringify(label)+')&&l.querySelector("select")).querySelector("select");el.value='+JSON.stringify(value)+';el.dispatchEvent(new Event("change",{bubbles:true}))})()')};
 const screenshot=async(name)=>{const size=await cdp.send('Page.getLayoutMetrics'),shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:size.cssContentSize.width,height:Math.min(7000,size.cssContentSize.height),scale:1}});await writeFile(path.join(output,'phase115c-'+name+'.png'),Buffer.from(shot.data,'base64'))};
 const viewport=async(width,height=1000)=>cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<700});
 const overflow=async()=>assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true,'Horizontal overflow');
 await viewport(1440);await cdp.send('Page.navigate',{url:origin+'/#/login'});
 await text('Welcome to WarmGrid AI');
 for(const width of [1440,820,390]){await viewport(width,width===390?844:1000);await pause(100);assert.equal(await evaluate('document.querySelector(".wi-login-copy").getBoundingClientRect().bottom<=document.querySelector(".wi-login-landscape").getBoundingClientRect().top+1'),true,'Login copy overlaps illustration at '+width);await overflow();if(width!==820)await screenshot('login-'+width)}
 results.checks.push('Login illustration stays below text at desktop, tablet and mobile sizes');
 await viewport(1440);await login();
 await until(()=>evaluate('document.querySelectorAll(".wi-map-pin svg").length===5'),'five original map markers');
 const branding=await evaluate('(()=>{const el=document.querySelector(".wi-sidebar .wi-logo>div"),small=el.querySelector("small");return {width:el.clientWidth,scroll:el.scrollWidth,smallWidth:small.clientWidth,smallScroll:small.scrollWidth}})()');
 assert(branding.scroll<=branding.width+1&&branding.smallScroll<=branding.smallWidth+1,'Sidebar branding clips');
 results.checks.push('Expanded sidebar brand and subtitle fit their available width');
 await until(()=>responses.get('original:/api/v1/dashboard/ai'),'dashboard AI response');
 const originalOverview=responses.get('original:/api/v1/dashboard/ai');
 const markers=await evaluate('[...document.querySelectorAll(".wi-map-pin svg")].map(el=>({label:el.dataset.riskLevel,color:el.querySelector("path").getAttribute("fill"),title:el.closest(".leaflet-marker-icon").title}))');
 for(const marker of markers)assert.equal(marker.color,palette[marker.label]);
 for(const assessment of originalOverview.result.risks){const value=assessment.riskScore==null?'Risk score unknown':assessment.riskScore.toLocaleString('en-IN')+' / 100';assert((await evaluate('document.querySelector(".wi-priorities").innerText')).includes(value),'Missing actual dashboard score')}
 await screenshot('dashboard');await evaluate('document.querySelector(".wi-map-pin").click()');await until(()=>evaluate('!!document.querySelector(".wi-dialog [data-risk-score]")'),'map selected shelter detail');await evaluate('document.querySelector(\'[aria-label="Close shelter details"]\').click()');results.checks.push('Dashboard scores and all five marker colors match the actual backend, including PARTIAL results');
 await spa('/ai','AI Intelligence');await text('Shelter risk assessment');
 const options=await until(async()=>{const rows=await evaluate('[...document.querySelectorAll(".wi-filters select")[0]?.options??[]].map(o=>({id:o.value,name:o.textContent}))');return rows.length===5?rows:undefined},'five authorized shelters');
 for(const option of options){const actual=originalOverview.result.risks.find(r=>r.shelterId===option.id),marker=markers.find(m=>m.title.startsWith(option.name));assert(marker,'Missing marker '+option.name);assert.equal(marker.label,expectedLevel(actual));assert.equal(marker.color,palette[expectedLevel(actual)])}
 results.originalMarkers=markers;
 for(const option of options){
  const key=phase+':/api/v1/ai/risk/shelters/'+option.id;responses.delete(key);
  await choose('Shelter',option.id);
  // Selecting the already active first shelter does not trigger another request.
  if(option.id===options[0].id)await click('Refresh intelligence');
  const data=await until(()=>responses.get(key),'risk '+option.id);
  await until(()=>evaluate('!!document.querySelector(".ai-risk-score strong")'),'rendered risk '+option.id);
  const shown=await evaluate('document.querySelector(".ai-risk-score").innerText');
  assert(shown.includes(data.result.riskScore==null?'Unknown':String(data.result.riskScore)+' / 100'),'Risk score mismatch '+option.id);
  results.originalRisks.push({id:option.id,score:data.result.riskScore,level:data.result.riskLevel,quality:data.result.dataQuality.state,stale:data.result.weather?.isStale,issues:data.result.dataQuality.issues.map(i=>i.code)});
 }
 await until(()=>responses.get('original:/api/v1/ai/risk/ranking'),'actual ranking');
 results.originalRanking=responses.get('original:/api/v1/ai/risk/ranking').result.ranked.map(r=>r.assessment.shelterId);
 await screenshot('intelligence');results.checks.push('All five authenticated shelter assessments and actual ranking loaded without stored-label fallbacks');
 await spa('/shelters','Shelters');await until(()=>evaluate('document.querySelectorAll("tbody tr").length===5'),'shelter directory');
 await click('View details');await until(()=>evaluate('!!document.querySelector("dialog .wi-risk-summary")'),'shelter risk detail');await text('Update resource requirements');
 await until(()=>evaluate('document.querySelector("dialog .wi-risk-summary").innerText.includes("Input quality:")'),'loaded detail risk');await screenshot('shelter-detail');await click('Close');
 await click('Log out');await until(()=>evaluate('location.hash === "#/landing"'),'landing after logout');await evaluate('location.hash="/login"');await text('Welcome to WarmGrid AI');
 fixture=await startRiskFixture();results.fixtureTable=fixture.table;const immutable=await fixture.immutable();phase='fixture';
 cdp.on('Fetch.requestPaused',async p=>{try{await cdp.send('Fetch.continueRequest',{requestId:p.requestId,url:p.request.url.replace('http://127.0.0.1:5000',fixture.origin)})}catch{}});
 await cdp.send('Fetch.enable',{patterns:[{urlPattern:'http://127.0.0.1:5000/api/v1/*'}]});await login();
 const fixtureOverview=await until(()=>responses.get('fixture:/api/v1/dashboard/ai'),'isolated dashboard');
 results.fixtureRisks=fixtureOverview.result.risks.map(r=>({id:r.shelterId,score:r.riskScore,level:r.riskLevel,quality:r.dataQuality}));
 await spa('/shelters','Shelters');await click('Create shelter');
 const fill=async values=>{for(const [name,value]of Object.entries(values)){await evaluate('(()=>{const el=document.querySelector('+JSON.stringify('dialog[open] [name="'+name+'"]')+');if(!el)throw Error("Missing field "+'+JSON.stringify(name)+');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,'+JSON.stringify(String(value))+');el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}))})()')}};
 const shelterName='Phase115C isolated risk shelter';
 await fill({name:shelterName,address:'1 Fiction Lane',city:'Fictional city',state:'Fictional state',area:'Isolated verification',lat:28.674,lng:77.244,maxCapacity:100,currentOccupancy:50,required_BLANKET:100,available_BLANKET:0,required_JACKET:5});
 for(const resource of ['SWEATER','GLOVES','SOCKS','OTHER'])await fill({['required_'+resource]:0,['available_'+resource]:0});
 await click('Save shelter');await text('Enter both required and available quantities for JACKET');
 assert(!(await fixture.api('/shelters')).items.some(s=>s.name===shelterName),'Incomplete create reached database');
 await fill({available_JACKET:0});await click('Save shelter');await until(()=>evaluate('!document.querySelector("dialog[open]")'),'created shelter');
 let created=(await fixture.api('/shelters')).items.find(s=>s.name===shelterName);assert(created);assert.equal(created.vulnerablePopulation,null);assert.equal(created.recordedRequirements.length,6);assert.equal(created.recordedRequirements.find(r=>r.resourceType==='OTHER').requiredQuantity,0);
 results.checks.push('Isolated real form create preserves unknown vulnerability and explicit zero for all resource categories; partial unknown requirement is rejected');
 const editNew=async()=>{await until(()=>evaluate('[...document.querySelectorAll("tbody tr")].some(row=>row.textContent.includes('+JSON.stringify(shelterName)+'))'),'created row');await evaluate('(()=>{const row=[...document.querySelectorAll("tbody tr")].find(row=>row.textContent.includes('+JSON.stringify(shelterName)+'));[...row.querySelectorAll("button")].find(b=>b.textContent==="Edit").click()})()');await text('Edit shelter')};
 await editNew();await fill({currentOccupancy:60,maxCapacity:40,vulnerablePopulation:61});await click('Save shelter');await text('Vulnerable population cannot exceed current occupancy');
 assert.equal((await fixture.api('/shelters/'+created.id)).currentOccupancy,50);
 await fill({vulnerablePopulation:0});await click('Save shelter');await until(()=>evaluate('!document.querySelector("dialog[open]")'),'edited population');
 created=await fixture.api('/shelters/'+created.id);assert.equal(created.currentOccupancy,60);assert.equal(created.vulnerablePopulation,0);assert.equal(created.overCapacity,true);
 await editNew();await fill({required_JACKET:0,available_JACKET:0});await click('Update requirements');await until(async()=>((await fixture.api('/shelters/'+created.id)).recordedRequirements.find(r=>r.resourceType==='JACKET').requiredQuantity===0),'resource zero saved');await click('Close');
 created=await fixture.api('/shelters/'+created.id);assert.equal(created.recordedRequirements.length,6);assert.equal(created.needed,100);assert.equal(created.received,0);
 results.checks.push('Isolated editing validates population, preserves confirmed zero vulnerability, permits overcrowding and updates requirements with actual record versions');
 await spa('/ai','AI Intelligence');await click('Smart allocation');await click('Recommend allocation');await text('Recommended allocation');
 assert.equal(await evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent==="Create proposal"&&!b.disabled)'),false,'Demo recommendation conversion enabled');
 await text('Planning only');results.checks.push('Actual demo/planning-only recommendation conversion stays disabled with an explanation');
 assert.equal(await fixture.immutable(),immutable,'Fixture stock, identities, business records or original five shelters changed');
 assert.equal(await evaluate('localStorage.length+sessionStorage.length'),0,'Session credentials persisted');
 await screenshot('isolated-allocation');results.passed=true;
 assert.deepEqual(results.exceptions,[],'Browser JavaScript exceptions');
 assert.deepEqual(results.consoleErrors,[],'Browser application console errors');
}catch(error){results.failure=error.message;process.exitCode=1;if(evaluate){try{results.visibleText=await evaluate('document.body.innerText');if(cdp){const shot=await cdp.send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(output,'phase115c-failure.png'),Buffer.from(shot.data,'base64'))}}catch{}}}
finally{
 if(before){results.originalAfter=await originalFingerprint();if(JSON.stringify(before)!==JSON.stringify(results.originalAfter)){results.failure='Original database changed';results.passed=false;process.exitCode=1}}
 await writeFile(path.join(output,'phase115c-browser-results.json'),JSON.stringify(results,null,2));
 console.log(JSON.stringify({passed:results.passed??false,failure:results.failure,checks:results.checks,original:results.originalAfter,fixtureTable:results.fixtureTable},null,2));
 for(const socket of sockets)socket.close();if(browser&&!browser.killed)browser.kill();if(fixture)await fixture.close();
}
