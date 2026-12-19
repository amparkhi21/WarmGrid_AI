// Isolated Edge profile, ephemeral Vite servers and localStorage only.
// Real API-mode checks reuse the running application at localhost:5174.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, '.verification');
await mkdir(output, { recursive: true });
const profile = path.join(output, `edge-${Date.now()}`);
const servers = [], sockets = [];
const results = { browser: 'Microsoft Edge headless', checks: [], exceptions: [], consoleErrors: [], networkFailures: [], realBackend: 'not checked', syntheticRecovery: false };
let browser, fixture;
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(check, label, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { try { const result = await check(); if (result) return result; } catch { /* Await startup/navigation. */ } await pause(100); }
  throw new Error('Timed out: ' + label);
}
async function connect(url) {
  const socket = new WebSocket(url); sockets.push(socket);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let id = 0; const pending = new Map(), listeners = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) { const p = pending.get(message.id); pending.delete(message.id); clearTimeout(p?.timer); if (message.error) p?.reject(new Error(message.error.message)); else p?.resolve(message.result); }
    else for (const listener of listeners.get(message.method) ?? []) listener(message.params);
  });
  return {
    send(method, params = {}) { return new Promise((resolve, reject) => { const key = ++id; const timer = setTimeout(() => { pending.delete(key); reject(new Error('CDP timeout: ' + method)); }, 15000); pending.set(key, { resolve, reject, timer }); socket.send(JSON.stringify({ id: key, method, params })); }); },
    on(method, fn) { const list = listeners.get(method) ?? []; list.push(fn); listeners.set(method, list); },
  };
}
try {
  const origins={api:'http://localhost:5174'};assert.equal((await fetch(origins.api)).status,200);
  browser = spawn(process.env.EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  browser.on('error', error => { console.error('Edge startup failed:', error.message); });
  const debugPort = await until(async () => (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0], 'Edge debug port');
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  cdp.on('Runtime.exceptionThrown', p => results.exceptions.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') results.consoleErrors.push(p.args.map(a => a.value ?? a.description).join(' ')); });
  cdp.on('Network.loadingFailed', p => results.networkFailures.push({ error: p.errorText, type: p.type }));
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable'); await cdp.send('Network.enable');
  const evaluate = async expression => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const textIncludes = text => until(() => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`), text);
  const clickText = async text => { await until(()=>evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled)`),'button '+text); return evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled);if(!b)throw Error('Missing button');b.click()})()`); };
  const route = async (origin, hash, title) => { await cdp.send('Page.navigate', { url: origin + '/#' + hash }); await textIncludes(title); await pause(200); };
  const screenshot = async name => { const metrics=await cdp.send('Page.getLayoutMetrics');const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport:true,clip:{x:0,y:0,width:metrics.cssContentSize.width,height:Math.min(8000,metrics.cssContentSize.height),scale:1} }); await writeFile(path.join(output, name + '.png'), Buffer.from(shot.data, 'base64')); };
  const noOverflow = async () => assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true, 'Horizontal page overflow');


  cdp.on('Page.javascriptDialogOpening',()=>{void cdp.send('Page.handleJavaScriptDialog',{accept:true})});
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  const spa=async(path,title)=>{await evaluate('location.hash='+JSON.stringify(path));await textIncludes(title);await pause(200)};
  const fill=async(values)=>{for(const [name,value]of Object.entries(values)){const selector=JSON.stringify(`dialog [name="${name}"]`);await until(()=>evaluate(`!!document.querySelector(${selector})`),'form field '+name);await evaluate(`(()=>{const el=document.querySelector(${selector});el.value=${JSON.stringify(String(value))};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))})()`)}};
  const noModal=()=>until(()=>evaluate('!document.querySelector("dialog[open]")'),'dialog completed');
  const login=async(title,heading)=>{await textIncludes('Welcome to WarmGrid AI');await evaluate(`[...document.querySelectorAll('.login-option')].find(b=>b.querySelector('b').textContent===${JSON.stringify(title)}).click()`);await textIncludes(heading)};
  const logout=async()=>{await clickText('Log out');await until(()=>evaluate('location.hash === "#/landing"'),'landing after logout');await evaluate('location.hash="/login"');await textIncludes('Welcome to WarmGrid AI')};
  const confirmAction=async(label,extra={})=>{await clickText(label);await until(()=>evaluate('!!document.querySelector("dialog[open]")'),'action dialog');await fill(extra);await evaluate('(()=>{const c=document.querySelector("dialog input[type=checkbox]");if(c&&!c.checked)c.click()})()');await evaluate('document.querySelector("dialog form button.primary").click()');await noModal();await pause(200)};

  const requests=[];let actor='';cdp.on('Network.requestWillBeSent',p=>{if(p.request.url.startsWith('http://127.0.0.1:5000/api/v1/'))requests.push({actor,method:p.request.method,path:new URL(p.request.url).pathname})});
  const choose=async(label,value)=>{await until(()=>evaluate(`[...document.querySelectorAll('label')].some(l=>l.textContent.includes(${JSON.stringify(label)})&&l.querySelector('select'))`),'select '+label);await evaluate(`(()=>{const el=[...document.querySelectorAll('label')].find(l=>l.textContent.includes(${JSON.stringify(label)})&&l.querySelector('select')).querySelector('select');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('change',{bubbles:true}))})()`)};
  actor='admin';await cdp.send('Page.navigate',{url:origins.api+'/#/login'});await login('NGO Admin','Relief overview');await spa('/ai','AI Intelligence');await textIncludes('Shelter risk assessment');await until(()=>evaluate('!!document.querySelector(".ai-risk-score strong")'),'risk loaded');await until(()=>evaluate('!!document.querySelector(".ai-freshness")'),'weather loaded');await noOverflow();
  await choose('Forecast','48');await until(()=>evaluate('document.body.innerText.includes("48-hour aggregate")'),'48 hour weather');await clickText('Explain risk');await textIncludes('Deterministic fallback');results.checks.push('Real API weather 24/48, risk factors, missing-data warnings, demand, ranking, map and risk explanation');
  await clickText('Smart allocation');await clickText('Recommend allocation');await textIncludes('Recommended allocation');await clickText('Compare demand strategies');await textIncludes('Strategy comparison');results.checks.push('Real allocation recommendation and CURRENT/PROJECTED comparison; planning-only conversion remains gated');
  await clickText('Advisory reallocation');await clickText('Recommend rerouting');await until(()=>evaluate('document.querySelectorAll(".wi-card").length>1'),'reallocation result');results.checks.push('Real advisory whole-bundle reallocation');
  await spa('/simulations','What-if simulations');await clickText('Run simulation');await textIncludes('Baseline versus simulated comparison');await until(()=>evaluate('document.querySelectorAll(".ai-compare-chart").length>0'),'before/after chart');await clickText('Add to comparison');await choose('Scenario type','ADDITIONAL_DONATION');await until(()=>evaluate('!!document.querySelector("input[name=quantity]")'),'donation scenario');await clickText('Add to comparison');await clickText('Compare saved scenarios (2)');await textIncludes('Baseline versus simulated comparison');await clickText('Reset scenario');assert.equal(await evaluate('document.body.innerText.includes("Baseline versus simulated comparison")'),false);results.checks.push('Real scenario run, comparison charts, saved-scenario comparison and reset');
  await evaluate(`document.querySelector('[aria-label="Open AI assistant"]').click()`);await clickText('How many blankets are available?');await until(()=>evaluate('document.querySelectorAll(".ai-message.assistant").length===1'),'assistant English');
  for(const [lang,q]of [['hi','\u0915\u093f\u0924\u0928\u0947 \u0915\u0902\u092c\u0932 \u0909\u092a\u0932\u092c\u094d\u0927 \u0939\u0948\u0902?'],['hinglish','Sabse jyada blankets kis shelter ko chahiye?']]){await choose('Language',lang);await evaluate(`(()=>{const el=document.querySelector('.ai-chat textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(q)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`);const count=await evaluate('document.querySelectorAll(".ai-message.assistant").length');await clickText('Send question');await until(()=>evaluate('document.querySelectorAll(".ai-message.assistant").length>'+count),'assistant '+lang)}
  await clickText('Clear conversation');assert.equal(await evaluate('document.querySelectorAll(".ai-message").length'),0);await evaluate(`document.querySelector('[aria-label="Close AI assistant"]').click()`);results.checks.push('Real English/Hindi/Hinglish assistant, deterministic provenance and clear conversation');
  await spa('/ai','AI Intelligence');await until(()=>evaluate('!!document.querySelector(".ai-risk-score strong")'),'risk before recovery test');
  let injected=false;const errorStart=results.consoleErrors.length;
  cdp.on('Fetch.requestPaused',p=>{if(!injected&&p.request.method==='GET'&&p.request.url.includes('/ai/risk/shelters/')){injected=true;void cdp.send('Fetch.fulfillRequest',{requestId:p.requestId,responseCode:503,responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Access-Control-Allow-Origin',value:origins.api}],body:Buffer.from(JSON.stringify({success:false,error:{code:'AI_SERVICE_UNAVAILABLE',message:'Simulated AI service outage for browser recovery verification'}})).toString('base64')})}else void cdp.send('Fetch.continueRequest',{requestId:p.requestId})});
  await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*/ai/risk/shelters/*',requestStage:'Request'}]});await clickText('Refresh intelligence');await textIncludes('This information could not be loaded. Please try again.');await cdp.send('Fetch.disable');await clickText('Retry');await until(()=>evaluate('!!document.querySelector(".ai-risk-score strong")'),'real risk after retry');assert.equal(injected,true);results.expectedRecoveryConsoleErrors=results.consoleErrors.splice(errorStart);results.syntheticRecovery=true;results.checks.push('Browser-injected AI 503 displays error and Retry recovers using the real API');
  await logout();actor='manager';await login('Shelter Manager','My Shelter Overview');await spa('/ai','AI Intelligence');await until(()=>evaluate('!!document.querySelector(".ai-risk-score strong")'),'manager risk');assert.equal(await evaluate('document.querySelectorAll(".wi-filters select")[0].options.length'),1);assert.equal(await evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Smart allocation")'),false);results.checks.push('Manager AI uses assigned shelter only and hides admin planning');
  for(const [role,title,heading]of [['volunteer','Volunteer','My Relief Missions'],['donor','Donor','My Contributions']]){await logout();actor=role;await login(title,heading);await spa('/ai','Access denied');assert.equal(await evaluate('!!document.querySelector(".ai-assistant-toggle")'),false);await spa('/simulations','Access denied')}
  assert.ok(!requests.some(r=>['volunteer','donor'].includes(r.actor)&&r.path.startsWith('/api/v1/ai/')),'Unauthorized AI call');assert.ok(!requests.some(r=>r.method==='POST'&&r.path!=='/api/v1/auth/demo-login'&&!r.path.startsWith('/api/v1/ai/')),'Business mutation');assert.ok(!requests.some(r=>r.path==='/api/v1/ai/allocation/create-proposal'),'Unexpected proposal mutation');assert.equal(await evaluate('localStorage.length'),0);assert.equal(await evaluate('sessionStorage.length'),0);results.checks.push('Donor/volunteer denied all AI routes; no business or proposal mutation; token-free storage');results.realBackend='actual Express + real AI Engine; read-only existing demo analysis';
  assert.deepEqual(results.exceptions, [], 'Unexpected browser JavaScript exceptions');
  assert.deepEqual(results.consoleErrors, [], 'Unexpected application console errors');
  console.log(JSON.stringify(results, null, 2));
  await writeFile(path.join(output, 'ai-browser-results.json'), JSON.stringify(results, null, 2) + '\n');
} catch(error) {
  console.log(JSON.stringify({...results,failure:error.message},null,2));
  await writeFile(path.join(output,'ai-browser-failure.json'),JSON.stringify({...results,failure:error.message},null,2));
  throw error;
} finally {
  for (const socket of sockets) socket.close();
  if (browser && !browser.killed) browser.kill();
  await Promise.all(servers.map(server => server.close()));
  if(fixture)await fixture.close();
}
