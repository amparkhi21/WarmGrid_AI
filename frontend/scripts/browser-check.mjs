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
let browser;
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
  const origins = {};
  origins.api='http://localhost:5174';
  assert.equal((await fetch(origins.api)).status,200,'Start the API-mode frontend on localhost:5174 first');
  for (const mode of ['mock']) {
    const server = await createServer({ root, configFile: false, plugins: [react(), tailwindcss()], base: './',
      define: { 'import.meta.env.VITE_LOCAL_DEMO_AUTH_ENABLED': JSON.stringify('true'), 'import.meta.env.VITE_DATA_MODE': JSON.stringify(mode), 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('http://127.0.0.1:5000/api/v1'), 'import.meta.env.VITE_API_TIMEOUT_MS': JSON.stringify('3000') },
      cacheDir: path.join(root, 'node_modules/.vite/phase11-' + mode),
      server: { host: mode === 'api' ? 'localhost' : '127.0.0.1', port: mode === 'mock' ? 15173 : 5174, strictPort: true, watch: { ignored: ['**/.verification/**'] } },
    });
    servers.push(server); await server.listen(); origins[mode] = `http://${mode === 'api' ? 'localhost' : '127.0.0.1'}:${server.httpServer.address().port}`;
  }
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
  const clickText = text => evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b)throw Error('Missing button');b.click()})()`);
  const route = async (origin, hash, title) => { await cdp.send('Page.navigate', { url: origin + '/#' + hash }); await textIncludes(title); await pause(200); };
  const screenshot = async name => { const metrics=await cdp.send('Page.getLayoutMetrics');const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport:true,clip:{x:0,y:0,width:metrics.cssContentSize.width,height:Math.min(8000,metrics.cssContentSize.height),scale:1} }); await writeFile(path.join(output, name + '.png'), Buffer.from(shot.data, 'base64')); };
  const noOverflow = async () => assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true, 'Horizontal page overflow');

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await route(origins.mock, '/', 'Relief overview'); await textIncludes('Local mock mode');
  assert.equal(await evaluate('document.querySelectorAll(".stat.card").length'), 4);
  await until(() => evaluate('!!document.querySelector(".recharts-surface") && !!document.querySelector(".leaflet-container")'), 'chart and map');
  await noOverflow(); await screenshot('mock-desktop'); results.checks.push('Mock desktop: original overview cards, chart, map, sidebar and branding render');
  for (const [hash, title] of [['/shelters', 'Shelters & risk'], ['/allocation', 'Smart allocation'], ['/inventory', 'Collection centre inventory'], ['/deliveries', 'Delivery tasks'], ['/donations', 'Donation records']]) await route(origins.mock, hash, title);
  results.checks.push('All six mock routes render');
  await route(origins.mock, '/inventory', 'Collection centre inventory'); await clickText('Add inventory'); await textIncludes('Number of blankets'); await clickText('Confirm inventory'); await textIncludes('Inventory updated.');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("warmgrid-stock"))'), 350);
  await cdp.send('Page.reload'); await textIncludes('350 blankets'); results.checks.push('Mock inventory action and localStorage persistence work in isolated browser profile');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await route(origins.mock, '/', 'Relief overview'); await noOverflow();
  await evaluate(`document.querySelector('[aria-label="Open menu"]').click()`);
  await until(() => evaluate('document.querySelector(".sidebar").classList.contains("open")'), 'mobile menu');
  await evaluate(`document.querySelector('.sidebar a[href="#/shelters"]').click()`); await textIncludes('Shelter directory');
  assert.equal(await evaluate('document.querySelector(".sidebar").classList.contains("open")'), false);
  await route(origins.mock, '/', 'Relief overview'); await screenshot('mock-mobile'); results.checks.push('390px mobile layout: no overflow; menu opens, navigates and closes');



  await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await route(origins.api, '/login', 'Welcome to WarmGrid AI');await textIncludes('Backend connected');results.realBackend='connected';await screenshot('winter-login');
  const roles=[['NGO Admin','Relief overview','admin'],['Shelter Manager','My Shelter Overview','manager'],['Volunteer','My Relief Missions','volunteer'],['Donor','My Contributions','donor']];
  let roleActive='';const requests=[];
  cdp.on('Network.requestWillBeSent',p=>{if(p.request.url.startsWith('http://127.0.0.1:5000/api/v1/'))requests.push({role:roleActive,path:new URL(p.request.url).pathname,method:p.request.method})});
  const spa=async(hash,title)=>{await evaluate('location.hash='+JSON.stringify(hash));await textIncludes(title);await pause(500)};
  for(const [title,heading,key] of roles){roleActive=key;
    await evaluate(`[...document.querySelectorAll('.login-option')].find(b=>b.querySelector('b').textContent===${JSON.stringify(title)}).click()`);
    await textIncludes(heading);await pause(700);await noOverflow();
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".wi-sidebar")).backgroundColor'),'rgb(15, 33, 55)');
    assert.equal(await evaluate('document.body.innerText.includes("Your verified dashboard")'),false);
    assert.equal(await evaluate('Object.keys(localStorage).some(k=>k.startsWith("warmgrid-"))'),false);
    assert.equal(await evaluate('sessionStorage.length'),0);assert.equal(await evaluate('location.href.includes("accessToken")'),false);
    if(key==='admin'){
      await until(()=>evaluate('document.querySelectorAll(".wi-map-pin").length>0'),'real map markers');
      assert.ok(await evaluate('[...document.querySelectorAll(".wi-metric strong")].some(n=>n.textContent==="610")'));
      await evaluate(`document.querySelector('[aria-label="Toggle sidebar"]').click()`);assert.ok(await evaluate('document.querySelector(".wi-shell").classList.contains("wi-collapsed")'));await evaluate(`document.querySelector('[aria-label="Toggle sidebar"]').click()`);
      await evaluate(`document.querySelector('[aria-label="Notifications"]').click()`);await until(()=>evaluate('!!document.querySelector(".wi-notifications .wi-alert-list")'),'notification dropdown');await evaluate(`document.querySelector('[aria-label="Notifications"]').click()`);
      await evaluate('(()=>{const el=document.querySelector(".wi-map-tools select");el.value="High";el.dispatchEvent(new Event("change",{bubbles:true}))})()');await textIncludes('No valid coordinates for this selection.');await evaluate('(()=>{const el=document.querySelector(".wi-map-tools select");el.value="All";el.dispatchEvent(new Event("change",{bubbles:true}))})()');await until(()=>evaluate('document.querySelectorAll(".wi-map-pin").length===5'),'map filter reset');
      results.checks.push('Desktop collapse, real notification dropdown, assessed-risk filter and marker reset');
      await screenshot('winter-admin');await clickText('Expand map');await screenshot('winter-risk-map');await clickText('Close expanded map');
      await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.includes("View details")).click()');await until(()=>evaluate('!!document.querySelector("[role=dialog]")'),'shelter details');await evaluate(`document.querySelector('[aria-label="Close shelter details"]').click()`);
    }
    await screenshot('winter-'+key);
    for(const width of [1920,1440,1366,1024,768,430,390,360]){await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<700});await pause(70);await noOverflow()}
    if(key==='admin'){
      await screenshot('winter-mobile-dashboard');
      await evaluate(`document.querySelector('[aria-label="Toggle sidebar"]').click()`);
    }
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    if(key==='admin'){
      await spa('/analytics','Relief analytics');await until(()=>evaluate('document.querySelectorAll(".wi-chart").length>0'),'analytics charts');await screenshot('winter-analytics');
      for(const report of ['inventory','donations','deliveries','shelters','impact','trends']){await evaluate(`(()=>{const el=document.querySelector('.wi-filters select');el.value=${JSON.stringify(report)};el.dispatchEvent(new Event('change',{bubbles:true}))})()`);await pause(600);await until(()=>evaluate('!document.querySelector(".api-skeleton")'),'analytics '+report);assert.equal(await evaluate('!!document.querySelector(".api-error")'),false)}
      results.checks.push('All seven real analytics report sections');
      await spa('/alerts','Smart alerts');await until(()=>evaluate('document.querySelectorAll(".wi-alert-list").length>0'),'alerts');await screenshot('winter-alerts');await clickText('Next page');await textIncludes('Page 2');await clickText('Previous');await textIncludes('Page 1');results.checks.push('Live cursor-based alert pagination');
      await spa('/ai','Winter intelligence');await textIncludes('Assessment details');await screenshot('winter-intelligence');
    }
    if(key==='donor')await spa('/inventory','Access denied');
    results.checks.push('REAL '+key+': blue API dashboard, scoped data, eight viewport widths, token-free storage, logout');
    await clickText('Log out');await until(()=>evaluate('location.hash === "#/landing"'),'landing after logout');await evaluate('location.hash="/login"');await textIncludes('Welcome to WarmGrid AI');
  }
  assert.ok(!requests.some(r=>['volunteer','donor'].includes(r.role)&&r.path==='/api/v1/dashboard/ai'),'Unauthorized AI request');
  assert.ok(!requests.some(r=>r.method!=='GET'&&r.method!=='OPTIONS'&&r.path!=='/api/v1/auth/demo-login'),'Business mutation requested');
  results.checks.push('No volunteer/donor AI requests; no API business mutations');
  assert.equal(await evaluate('[...document.images].some(img=>!img.complete||img.naturalWidth===0)'),false,'Broken local images');
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await noOverflow();await screenshot('winter-mobile-login');
  assert.deepEqual(results.exceptions, [], 'Unexpected browser JavaScript exceptions');
  assert.deepEqual(results.consoleErrors, [], 'Unexpected application console errors');
  console.log(JSON.stringify(results, null, 2));
  await writeFile(path.join(output, 'browser-results.json'), JSON.stringify(results, null, 2) + '\n');
} catch(error) {
  console.log(JSON.stringify({...results,failure:error.message},null,2));
  await writeFile(path.join(output,'browser-failure.json'),JSON.stringify({...results,failure:error.message},null,2));
  throw error;
} finally {
  for (const socket of sockets) socket.close();
  if (browser && !browser.killed) browser.kill();
  await Promise.all(servers.map(server => server.close()));
}
