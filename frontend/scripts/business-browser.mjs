import {startFixture} from './isolated-business.mjs';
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
  fixture=await startFixture();
  const origins={api:'http://localhost:5174'};
  assert.equal((await fetch(origins.api)).status,200);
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
  const clickText = async text => { await until(()=>evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===${JSON.stringify(text)})`),'button '+text); return evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b)throw Error('Missing button');b.click()})()`); };
  const route = async (origin, hash, title) => { await cdp.send('Page.navigate', { url: origin + '/#' + hash }); await textIncludes(title); await pause(200); };
  const screenshot = async name => { const metrics=await cdp.send('Page.getLayoutMetrics');const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport:true,clip:{x:0,y:0,width:metrics.cssContentSize.width,height:Math.min(8000,metrics.cssContentSize.height),scale:1} }); await writeFile(path.join(output, name + '.png'), Buffer.from(shot.data, 'base64')); };
  const noOverflow = async () => assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true, 'Horizontal page overflow');


  cdp.on('Page.javascriptDialogOpening',()=>{void cdp.send('Page.handleJavaScriptDialog',{accept:true})});
  cdp.on('Fetch.requestPaused',async p=>{try{await cdp.send('Fetch.continueRequest',{requestId:p.requestId,url:p.request.url.replace('http://127.0.0.1:5000',fixture.origin)})}catch{}});
  await cdp.send('Fetch.enable',{patterns:[{urlPattern:'http://127.0.0.1:5000/api/v1/*'}]});
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  const spa=async(path,title)=>{await evaluate('location.hash='+JSON.stringify(path));await textIncludes(title);await pause(200)};
  const fill=async(values)=>{for(const [name,value]of Object.entries(values)){const selector=JSON.stringify(`dialog [name="${name}"]`);await until(()=>evaluate(`!!document.querySelector(${selector})`),'form field '+name);await evaluate(`(()=>{const el=document.querySelector(${selector});el.value=${JSON.stringify(String(value))};el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))})()`)}};
  const noModal=()=>until(()=>evaluate('!document.querySelector("dialog[open]")'),'dialog completed');
  const login=async(title,heading)=>{await textIncludes('Welcome to WarmGrid AI');await evaluate(`[...document.querySelectorAll('.login-option')].find(b=>b.querySelector('b').textContent===${JSON.stringify(title)}).click()`);await textIncludes(heading)};
  const logout=async()=>{await clickText('Log out');await until(()=>evaluate('location.hash === "#/landing"'),'landing after logout');await evaluate('location.hash="/login"');await textIncludes('Welcome to WarmGrid AI')};
  const confirmAction=async(label,extra={})=>{await clickText(label);await until(()=>evaluate('!!document.querySelector("dialog[open]")'),'action dialog');await fill(extra);await evaluate('(()=>{const c=document.querySelector("dialog input[type=checkbox]");if(c&&!c.checked)c.click()})()');await evaluate('document.querySelector("dialog form button.primary").click()');await noModal();await pause(200)};
  await cdp.send('Page.navigate',{url:origins.api+'/#/login'});await login('NGO Admin','Relief overview');
  await spa('/collection-centres','Collection centres');await clickText('Create centre');await fill({name:'Phase114 Test Centre',address:'1 Fiction Lane',city:'Test City',state:'Test State',area:'Test District',lat:28.6,lng:77.2});await clickText('Save centre');await noModal();await textIncludes('Phase114 Test Centre');
  await clickText('Edit');await fill({address:'2 Fiction Lane'});await clickText('Save centre');await noModal();results.checks.push('Real UI centre create and edit');
  await spa('/shelters','Shelters');await clickText('Create shelter');await fill({name:'Phase114 Test Shelter',address:'3 Fiction Lane',city:'Test City',state:'Test State',area:'Test District',lat:28.61,lng:77.21,maxCapacity:100,currentOccupancy:80,vulnerablePopulation:20,assignedManagerId:'USR-MANAGER'});await clickText('Save shelter');await noModal();await textIncludes('Phase114 Test Shelter');await clickText('View details');await fill({requiredQuantity:100});await clickText('Update requirements');
  await until(async()=>((await fixture.api('ngo-admin','/shelters')).items[0].needed===100),'requirements saved');await clickText('Close');results.checks.push('Real UI shelter create, assigned manager and requirements update');await logout();
  await login('Donor','My Contributions');await spa('/donations','Donations');await clickText('Create donation');await fill({quantity:100});await clickText('Register donation');await noModal();await textIncludes('PENDING');const donation=(await fixture.api('donor','/donations')).items[0];assert.equal(donation.quantity,100);assert.equal(donation.status,'PENDING');results.checks.push('Real donor UI registered pending donation without changing stock');await logout();
  await login('NGO Admin','Relief overview');await spa('/donations','Donations');await clickText('Confirm receipt');await until(async()=>(await fixture.api('ngo-admin','/inventory/summary')).totals.availableQuantity===100,'physical receipt updated inventory');assert.equal((await fixture.api('ngo-admin','/inventory/summary')).totals.availableQuantity,100);await spa('/inventory','Inventory');await textIncludes('BLANKET');results.checks.push('Real admin UI receipt increased inventory to 100');
  await spa('/allocation','Allocations');await clickText('Create allocation');await fill({quantity:40});await clickText('Submit proposal');await noModal();await textIncludes('PROPOSED');await clickText('Review & approve');await textIncludes('Available stock: 100');await evaluate('document.querySelector("dialog input[type=checkbox]").click()');await clickText('Confirm approve');await noModal();await textIncludes('APPROVED');let allocation=(await fixture.api('ngo-admin','/allocations')).items[0];assert.equal((await fixture.api('ngo-admin','/inventory/summary')).totals.reservedQuantity,40);results.checks.push('Real admin UI proposal, review and approval reserved 40');await logout();
  await login('Volunteer','My Relief Missions');await spa('/opportunities','Delivery opportunities');await confirmAction('Claim delivery');await spa('/deliveries','Deliveries');await confirmAction('Request pickup');results.checks.push('Real volunteer UI claim and pickup request');await logout();
  await login('NGO Admin','Relief overview');await spa('/deliveries','Deliveries');await confirmAction('Confirm pickup');assert.equal((await fixture.api('ngo-admin','/inventory/summary')).totals.inTransitQuantity,40);results.checks.push('Real admin UI physical pickup confirmation');await logout();
  await login('Volunteer','My Relief Missions');await spa('/deliveries','Deliveries');await confirmAction('Start transit');await confirmAction('Request receipt');await logout();
  await login('Shelter Manager','My Shelter Overview');await spa('/deliveries','Deliveries');await confirmAction('Confirm delivery receipt');await textIncludes('DELIVERED');const shelter=(await fixture.api('shelter-manager','/shelters')).items[0];assert.equal(shelter.received,40);const totals=(await fixture.api('ngo-admin','/inventory/summary')).totals;assert.equal(totals.availableQuantity,60);assert.equal(totals.distributedQuantity,40);assert.equal(totals.reservedQuantity,0);assert.equal(totals.inTransitQuantity,0);await spa('/','My Shelter Overview');results.checks.push('Real manager UI confirmed delivery; shelter received 40, inventory 60 available / 40 distributed');
  await noOverflow();assert.equal(await evaluate('Object.keys(localStorage).some(k=>k.startsWith("warmgrid-"))'),false);assert.equal(await evaluate('sessionStorage.length'),0);results.realBackend='isolated actual Express + DynamoDB Local';results.retainedIsolatedTable=fixture.table;
  await logout();await login('NGO Admin','Relief overview');assert.ok(await evaluate('[...document.querySelectorAll(".wi-metric strong")].some(n=>n.textContent==="60")'));results.checks.push('Dashboard refreshed actual remaining stock after complete lifecycle');

  await spa('/volunteers','Volunteers');await textIncludes('Fictional Phase 11.4 Volunteer');
  await logout();await login('Volunteer','My Relief Missions');await spa('/availability','My availability');await until(()=>evaluate('!!document.querySelector("select[name=availability]")'),'availability form');
  await evaluate('document.querySelector("select[name=availability]").value="OFFLINE"');await clickText('Save availability');await until(async()=>(await fixture.api('volunteer','/volunteers/me')).availability==='OFFLINE','offline saved');await textIncludes('Current availability: OFFLINE');
  await until(()=>evaluate('!!document.querySelector("select[name=availability]")&&!document.querySelector("fieldset[disabled]")'),'availability unlocked');await evaluate('document.querySelector("select[name=availability]").value="AVAILABLE"');await clickText('Save availability');await until(async()=>(await fixture.api('volunteer','/volunteers/me')).availability==='AVAILABLE','available saved');results.checks.push('Real volunteer UI availability changes and admin directory');
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await noOverflow();await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await logout();await login('Donor','My Contributions');await spa('/donations','Donations');await clickText('Create donation');await fill({quantity:5});await clickText('Register donation');await noModal();await clickText('Cancel donation');await until(async()=>(await fixture.api('donor','/donations')).items.some(d=>d.status==='CANCELLED'),'donation cancelled');results.checks.push('Real donor UI pending donation cancellation');
  // Secondary real HTTP failure/return branch in the same isolated table.
  const baseShelter=(await fixture.api('ngo-admin','/shelters')).items[0],centre=(await fixture.api('ngo-admin','/collection-centres')).items[0];
  const second=await fixture.api('ngo-admin','/allocations','POST',{shelterId:baseShelter.id,collectionCentreId:centre.id,resourceType:'BLANKET',quantity:20});const validation=await fixture.api('ngo-admin','/allocations/'+second.id+'/validate');const approved=await fixture.api('ngo-admin','/allocations/'+second.id+'/approve','POST',{version:validation.version,requirementVersion:validation.requirementVersion});let d=await fixture.api('volunteer','/deliveries/'+approved.deliveryId);
  const step=async(role,action,extra={})=>{d=await fixture.api(role,'/deliveries/'+d.id+'/'+action,'POST',{version:d.version,destinationRevision:d.destinationRevision,...extra})};
  await step('volunteer','claim');await step('volunteer','pickup');await step('ngo-admin','pickup',{confirm:true});await step('volunteer','fail',{reason:'Isolated test route blocked'});assert.equal((await fixture.api('ngo-admin','/inventory/summary')).totals.inTransitQuantity,20);await step('volunteer','return');await step('ngo-admin','return',{confirm:true});assert.equal(d.status,'RETURNED');const finalStock=(await fixture.api('ngo-admin','/inventory/summary')).totals;assert.equal(finalStock.availableQuantity,60);assert.equal(finalStock.distributedQuantity,40);assert.equal(finalStock.reservedQuantity+finalStock.inTransitQuantity,0);results.checks.push('Real isolated HTTP failure retains custody; authorized physical return restores 20 exactly once');
  await logout();await login('NGO Admin','Relief overview');await spa('/allocation','Allocations');await clickText('Create allocation');await fill({quantity:1});await clickText('Submit proposal');await noModal();await clickText('Cancel allocation');await fill({reason:'Isolated cancellation check'});await clickText('Confirm cancel');await noModal();assert.ok((await fixture.api('ngo-admin','/allocations')).items.some(a=>a.status==='CANCELLED'));results.checks.push('Real admin UI allocation cancellation');
  assert.deepEqual(results.exceptions, [], 'Unexpected browser JavaScript exceptions');
  assert.deepEqual(results.consoleErrors, [], 'Unexpected application console errors');
  console.log(JSON.stringify(results, null, 2));
  await writeFile(path.join(output, 'business-browser-results.json'), JSON.stringify(results, null, 2) + '\n');
} catch(error) {
  console.log(JSON.stringify({...results,failure:error.message},null,2));
  await writeFile(path.join(output,'business-browser-failure.json'),JSON.stringify({...results,failure:error.message},null,2));
  throw error;
} finally {
  for (const socket of sockets) socket.close();
  if (browser && !browser.killed) browser.kill();
  await Promise.all(servers.map(server => server.close()));
  if(fixture)await fixture.close();
}
