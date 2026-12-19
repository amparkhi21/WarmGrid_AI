// Real application + isolated Edge profile. Only animation preferences and demo sign-in are written.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, '.verification', 'global-snowfall');
const origin = process.env.SNOWFALL_ORIGIN ?? 'http://localhost:5174';
const key = 'warmgrid-snowfall-enabled';
const profile = path.join(output, 'edge-' + Date.now());
const sockets = [];
const results = {browser: 'Microsoft Edge', checks: [], physics: [], exceptions: []};
let browser, cdp;
await mkdir(output, {recursive: true});
await writeFile(path.join(output, 'strict.html'), '<!doctype html><html><body><div id="test-root"></div><script type="module" src="/.verification/global-snowfall/strict.tsx"></script></body></html>');
await writeFile(path.join(output, 'strict.tsx'), `
import React from 'react';
import {createRoot} from 'react-dom/client';
import Snowfall from '/src/components/Snowfall';
const root = createRoot(document.getElementById('test-root'));
root.render(React.createElement(React.StrictMode, null, React.createElement(Snowfall)));
window.unmountSnow = () => root.unmount();
`);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {if (await check()) return; await pause(80);}
  throw Error('Timed out: ' + label);
}
async function connect(url) {
  const socket = new WebSocket(url); sockets.push(socket);
  await new Promise((resolve, reject) => {socket.addEventListener('open', resolve, {once: true}); socket.addEventListener('error', reject, {once: true});});
  let id = 0;
  const pending = new Map(), listeners = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id); if (!entry) return;
      pending.delete(message.id); clearTimeout(entry.timer);
      if (message.error) entry.reject(Error(message.error.message)); else entry.resolve(message.result);
    } else for (const fn of listeners.get(message.method) ?? []) fn(message.params);
  });
  return {
    send(method, params = {}) {return new Promise((resolve, reject) => {const n = ++id; const timer = setTimeout(() => {pending.delete(n); reject(Error('CDP timeout: ' + method));}, 20000); pending.set(n, {resolve, reject, timer}); socket.send(JSON.stringify({id: n, method, params}));});},
    on(method, fn) {listeners.set(method, [...(listeners.get(method) ?? []), fn]);},
  };
}
const instrumentation = `(() => {
  const probe = window.snowProbe = {frames:0,dots:[],samples:[],recording:false,pending:new Set(),canvases:new Set(),observers:new Set(),listeners:[]};
  document.addEventListener('click',e=>{probe.lastClick={x:e.clientX,y:e.clientY,tag:e.target.tagName,className:e.target.getAttribute('class'),title:e.target.closest('button')?.title}});
  const proto=CanvasRenderingContext2D.prototype,clear=proto.clearRect,arc=proto.arc;
  proto.clearRect=function(...args){if(this.canvas.matches('.snowfall')){
    if(probe.recording&&probe.dots.length){probe.samples.push({time:probe.lastDrawTime,dots:probe.dots});if(probe.samples.length>240)probe.samples.shift()}
    probe.lastDrawTime=probe.frameTime??performance.now();
    probe.canvases.add(this.canvas);probe.frames++;probe.dots=[];
  }return clear.apply(this,args)};
  proto.arc=function(x,y,r,...rest){if(this.canvas.matches('.snowfall'))probe.dots.push({x,y,diameter:r*2,opacity:this.globalAlpha,color:this.fillStyle,blur:this.shadowBlur});return arc.call(this,x,y,r,...rest)};
  const raf=requestAnimationFrame.bind(window),cancel=cancelAnimationFrame.bind(window);
  window.requestAnimationFrame=fn=>{if(fn.name!=='animate')return raf(fn);const id=raf(time=>{probe.frameTime=time;probe.pending.delete(id);fn(time)});probe.pending.add(id);return id};
  window.cancelAnimationFrame=id=>{probe.pending.delete(id);cancel(id)};
  const Original=ResizeObserver;
  window.ResizeObserver=class extends Original{observe(target,...args){if(target.matches('.snowfall'))probe.observers.add(this);return super.observe(target,...args)}disconnect(){probe.observers.delete(this);return super.disconnect()}};
  const add=EventTarget.prototype.addEventListener,remove=EventTarget.prototype.removeEventListener;
  const names=new Set(['resize','synchronize','onPointerMove','resetPointer','markPaletteDirty','onStorage']);
  EventTarget.prototype.addEventListener=function(type,fn,options){if(fn&&names.has(fn.name)&&!probe.listeners.some(p=>p.target===this&&p.type===type&&p.fn===fn))probe.listeners.push({target:this,type,fn});return add.call(this,type,fn,options)};
  EventTarget.prototype.removeEventListener=function(type,fn,options){probe.listeners=probe.listeners.filter(p=>!(p.target===this&&p.type===type&&p.fn===fn));return remove.call(this,type,fn,options)};
})();`;

try {
  assert.equal((await fetch(origin)).status, 200, 'Start the frontend first');
  browser = spawn(process.env.EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], {windowsHide: true, stdio: 'ignore'});
  let startupError, port;
  browser.on('error', error => {startupError = error;});
  await until(async () => {if (startupError) throw startupError; try {port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; return !!port;} catch {return false;}}, 'Edge startup');
  const endpoint = 'http://127.0.0.1:' + port;
  const newPage = async () => {
    const target = await fetch(endpoint + '/json/new?about:blank', {method: 'PUT'}).then(r => r.json());
    const page = await connect(target.webSocketDebuggerUrl);
    await page.send('Runtime.enable'); await page.send('Page.enable');
    page.on('Runtime.exceptionThrown', p => results.exceptions.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
    await page.send('Page.addScriptToEvaluateOnNewDocument', {source: instrumentation});
    return page;
  };
  cdp = await newPage();
  const evaluate = async (expression, page = cdp) => {
    const response = await page.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  const viewport = async (width, height = 900, mobile = width <= 700) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile});
    await cdp.send('Emulation.setTouchEmulationEnabled', {enabled: mobile, maxTouchPoints: 1});
  };
  const moving = (page = cdp) => until(() => evaluate('snowProbe.pending.size===1&&snowProbe.dots.length>0', page), 'snowfall moving');
  const stopped = (page = cdp) => until(() => evaluate('snowProbe.pending.size===0', page), 'snowfall stopped');
  const sameCanvas = async () => {
    await moving();
    const state = await evaluate('({count:document.querySelectorAll(".snowfall").length,same:document.querySelector(".snowfall")===originalSnow,seen:snowProbe.canvases.size,loops:snowProbe.pending.size,hidden:document.hidden})');
    assert.deepEqual(state, {count:1,same:true,seen:1,loops:1,hidden:false}, 'One persistent canvas and loop');
  };
  const screenshot = async name => {const shot = await cdp.send('Page.captureScreenshot', {format: 'png'}); await writeFile(path.join(output, name + '.png'), Buffer.from(shot.data, 'base64'));};
  const route = async hash => {await evaluate('location.hash=' + JSON.stringify(hash)); await until(() => evaluate('location.hash===' + JSON.stringify('#' + hash)), 'route ' + hash); await pause(220); await sameCanvas();};
  const click = async selector => {
    await evaluate('document.fonts.ready.then(()=>true)');
    const point = await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing control');el.scrollIntoView({block:'center',behavior:'instant'});const r=el.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    results.lastControl = {selector, point, before: await evaluate(`(()=>{const el=document.elementFromPoint(${point.x},${point.y});return{tag:el?.tagName,className:el?.getAttribute('class'),title:el?.closest('button')?.title,scrollY,scale:visualViewport.scale}})()`)};
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...point});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...point});
    await pause(100);
    results.lastControl.after = await evaluate('snowProbe.lastClick');
  };
  const colors = () => evaluate('({white:snowProbe.dots.filter(p=>p.color==="#ffffff").length,blue:snowProbe.dots.filter(p=>p.color==="#7893ab").length})');

  await viewport(1440);
  await cdp.send('Page.navigate', {url: origin}); await moving();
  await evaluate('window.originalSnow=document.querySelector(".snowfall");true');
  await until(() => evaluate('location.hash==="#/landing"'), 'default landing');
  assert.equal(await evaluate('snowProbe.dots.length'), 190);
  assert.equal(await evaluate('snowProbe.dots.every(p=>p.diameter>=.5&&p.diameter<=2&&p.opacity>=.15&&p.opacity<=.55)'), true);
  assert.ok(await evaluate('snowProbe.dots.filter(p=>p.diameter<1).length>110'));
  assert.ok(await evaluate('snowProbe.dots.filter(p=>p.blur>0).length<=8'));
  assert.equal(await evaluate('getComputedStyle(originalSnow).position==="fixed"&&getComputedStyle(originalSnow).pointerEvents==="none"&&originalSnow.getAttribute("aria-hidden")==="true"'), true);
  await pause(750); assert.ok((await colors()).white > 100); await screenshot('landing-dark');
  const signature = await evaluate('snowProbe.dots.map(p=>[p.diameter,p.opacity])');
  await evaluate('document.getElementById("features").scrollIntoView({behavior:"instant"})');
  const beforeScroll = await evaluate('snowProbe.frames'); await pause(800);
  assert.ok(await evaluate('snowProbe.frames') > beforeScroll + 5, 'Scrolling never pauses the global effect');
  assert.ok((await colors()).blue > 100); await screenshot('landing-light'); await sameCanvas();
  assert.deepEqual(await evaluate('snowProbe.dots.map(p=>[p.diameter,p.opacity])'), signature, 'Scroll does not recreate particles');
  results.checks.push('One fixed canvas, 190 micro particles, rare blur, white on dark / blue-grey on light, continuous snowfall while scrolling');

  let interactionParticle = -1;
  async function sweep(direction, duration) {
    await pause(1400);
    const dots = await evaluate('snowProbe.dots');
    const index = interactionParticle >= 0 ? interactionParticle : dots.findIndex(p => p.x > 250 && p.x < 1150 && p.y > 200 && p.y < 400);
    assert.ok(index >= 0);
    interactionParticle = index;
    const target = dots[index];
    const farIndex = dots.findIndex(p => Math.hypot(p.x - target.x, p.y - target.y) > 400);
    await evaluate('snowProbe.samples=[];snowProbe.recording=true'); await pause(250);
    const start = {x: target.x - direction * 90, y: target.y};
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...start});
    const begin = await evaluate('performance.now()');
    for (let i = 1; i <= 12; i++) {await pause(duration / 12); await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: start.x + direction * 180 * i / 12, y: start.y});}
    await pause(300);
    const samples = await evaluate('snowProbe.recording=false;snowProbe.samples');
    const baselineSamples = samples.filter(s => s.time < begin);
    const base = i => (baselineSamples.at(-1).dots[i].x - baselineSamples[0].dots[i].x) / ((baselineSamples.at(-1).time - baselineSamples[0].time) / 1000);
    const velocities = i => samples.slice(1).map((s, j) => ({time: s.time, value: (s.dots[i].x - samples[j].dots[i].x) / ((s.time - samples[j].time) / 1000) - base(i)})).filter(s => s.time > begin && Number.isFinite(s.value));
    const near = Math.max(...velocities(index).map(s => s.value * direction));
    const far = Math.max(...velocities(farIndex).map(s => Math.abs(s.value)));
    assert.ok(near > 1.5 && near > far + 1, 'Cursor airflow moves nearby particles more than distant particles');
    results.physics.push({direction, duration, nearPeakSpeed: near, farPeakSpeed: far});
    return near;
  }
  const slow = await sweep(1, 1000), fast = await sweep(1, 120);
  assert.ok(fast > slow * 1.1, 'Faster real pointer movement creates stronger airflow');
  await sweep(-1, 120); await sameCanvas();
  assert.equal(await evaluate('snowProbe.dots.length'), 190, 'Pointer movement adds no cursor trail');
  results.checks.push('Actual mouse input: local scattering, right/left direction, stronger fast airflow, no added particles or trail');

  await click('.lp-header .snowfall-toggle'); await stopped();
  assert.equal(await evaluate('snowProbe.dots.length'), 0);
  assert.equal(await evaluate('localStorage.getItem(' + JSON.stringify(key) + ')'), 'false');
  assert.equal(await evaluate('document.querySelector(".snowfall-toggle").title'), 'Start the snow');
  await evaluate('location.hash="/login"'); await until(() => evaluate('!!document.querySelector(".login-card")'), 'login');
  assert.equal(await evaluate('document.querySelector(".snowfall-toggle").title'), 'Start the snow');
  assert.equal(await evaluate('document.querySelector(".snowfall")===originalSnow'), true);
  await evaluate('window.snowReloadMarker=true');
  await cdp.send('Page.reload'); await until(() => evaluate('!window.snowReloadMarker&&document.readyState==="complete"&&!!document.querySelector(".login-card")'), 'reload login'); await stopped();
  await click('.snowfall-toggle'); await moving();
  await evaluate('window.originalSnow=document.querySelector(".snowfall");true');
  await pause(750); const split = await colors(); assert.ok(split.white > 25 && split.blue > 25); await screenshot('login-mixed');
  assert.equal(await evaluate('localStorage.getItem(' + JSON.stringify(key) + ')'), 'true');
  results.checks.push('Real toggle clicks stop/clear/resume snow; exact tooltips and preference survive navigation and reload');

  const roles = [['NGO Admin', 'Relief overview'], ['Shelter Manager', 'My Shelter Overview'], ['Volunteer', 'My Relief Missions'], ['Donor', 'My Contributions']];
  for (const [role, heading] of roles) {
    await click('.login-option:nth-child(' + (roles.findIndex(r => r[0] === role) + 1) + ')');
    await until(() => evaluate('!!document.querySelector(".wi-shell")&&document.body.innerText.includes(' + JSON.stringify(heading) + ')'), role + ' dashboard');
    await sameCanvas();
    const links = await evaluate('[...document.querySelectorAll(".wi-sidebar .wi-nav")].map(a=>a.hash.slice(1))');
    for (const link of links) await route(link);
    if (role === 'NGO Admin') {
      await route('/'); await pause(750); assert.ok((await colors()).blue > 70); await screenshot('dashboard-light');
      await click('.wi-header .snowfall-toggle'); await stopped(); await click('.wi-header .snowfall-toggle'); await moving();
    }
    await click('.wi-logout'); await until(() => evaluate('location.hash==="#/landing"&&!!document.querySelector(".lp-hero-copy")'), 'logout');
    await sameCanvas(); await click('.lp-hero-actions a'); await until(() => evaluate('!!document.querySelector(".login-options")'), 'next login');
  }
  assert.deepEqual(await evaluate('Object.keys(localStorage)'), [key], 'Only the animation preference is persisted');
  assert.equal(await evaluate('sessionStorage.length'), 0);
  results.checks.push('All four live role dashboards and every visible application route keep the same canvas; dashboard toggle and business/navigation buttons remain clickable');

  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]}); await stopped();
  assert.equal(await evaluate('snowProbe.dots.length'), 0);
  await click('.snowfall-toggle'); await click('.snowfall-toggle'); await stopped();
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'no-preference'}]}); await moving();
  const other = await newPage(); await other.send('Page.navigate', {url: origin + '/#/landing'}); await other.send('Page.bringToFront');
  await until(() => evaluate('document.hidden'), 'actual inactive tab'); await stopped();
  await evaluate('localStorage.setItem(' + JSON.stringify(key) + ',"false")', other);
  await until(() => evaluate('document.querySelector(".snowfall-toggle").title==="Start the snow"'), 'cross-tab preference');
  await cdp.send('Page.bringToFront'); await stopped(); await click('.snowfall-toggle'); await moving();
  results.checks.push('Reduced motion overrides the toggle; real tab switching pauses/resumes; cross-tab preferences synchronize');

  for (const width of [1920, 1440, 1024, 768, 600, 430, 390, 360]) {
    await viewport(width, 844); await pause(120);
    await until(() => evaluate('snowProbe.dots.length===' + (width <= 700 ? 70 : 190)), 'responsive density');
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), true, 'No horizontal overflow');
    assert.equal(await evaluate('document.querySelectorAll(".snowfall").length'), 1);
  }
  await viewport(390, 844); await evaluate('location.hash="/landing"'); await pause(400); await sameCanvas();
  await cdp.send('Input.synthesizeScrollGesture', {x: 190, y: 680, yDistance: -650, speed: 850, gestureSourceType: 'touch'});
  if (!await evaluate('scrollY>200')) {
    await cdp.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:190,y:650}]});
    for(let i=1;i<=10;i++){await pause(30);await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:190,y:650-i*45}]});}
    await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  }
  await until(() => evaluate('scrollY>200'), 'native mobile scrolling'); await moving();
  await screenshot('mobile-light'); await click('.snowfall-toggle'); await stopped(); await click('.snowfall-toggle'); await moving();
  await click('.lp-menu-toggle'); assert.equal(await evaluate('document.querySelector(".lp-menu-toggle").getAttribute("aria-expanded")'), 'true');
  await screenshot('mobile-navigation');
  results.checks.push('Eight viewport widths, 70 mobile particles, native touch scrolling, mobile toggle and hamburger remain functional');

  await other.send('Page.bringToFront');
  await other.send('Page.navigate', {url: origin + '/.verification/global-snowfall/strict.html'});
  await until(() => evaluate('typeof unmountSnow==="function"', other), 'StrictMode document'); await moving(other);
  assert.equal(await evaluate('snowProbe.pending.size===1&&snowProbe.observers.size===1&&snowProbe.listeners.filter(p=>p.type==="pointermove").length===1', other), true);
  await evaluate('unmountSnow()', other); await stopped(other);
  assert.equal(await evaluate('snowProbe.observers.size+snowProbe.listeners.length', other), 0, 'Unmount removes all animation listeners and observers');
  await other.send('Page.addScriptToEvaluateOnNewDocument', {source: 'Storage.prototype.getItem=Storage.prototype.setItem=function(){throw new DOMException("Restricted storage","SecurityError")}'});
  await other.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]});
  await other.send('Page.navigate', {url: origin + '/#/landing'});
  await until(() => evaluate('!!document.querySelector(".snowfall-toggle")', other), 'restricted-storage page'); await stopped(other);
  await evaluate('document.querySelector(".snowfall-toggle").click()', other);
  await until(() => evaluate('document.querySelector(".snowfall-toggle").title==="Start the snow"', other), 'in-memory preference');
  results.checks.push('StrictMode leaves one loop; unmount cleans every listener/observer; initial reduced motion and restricted storage are safe');
  assert.deepEqual(results.exceptions, [], 'No uncaught browser exceptions');
  await writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  results.failure = error.stack;
  if (cdp) try {
    const state = await cdp.send('Runtime.evaluate', {expression: '({hash:location.hash,text:document.body.innerText.slice(0,800),dots:window.snowProbe?.dots.length,frames:window.snowProbe?.frames,scrollY,scrollHeight:document.scrollingElement.scrollHeight,clientHeight:document.scrollingElement.clientHeight,touchAction:getComputedStyle(document.body).touchAction,overflow:getComputedStyle(document.body).overflow})', returnByValue: true});
    results.failureState = state.result.value;
    const shot = await cdp.send('Page.captureScreenshot', {format: 'png'}); await writeFile(path.join(output, 'failure.png'), Buffer.from(shot.data, 'base64'));
  } catch { /* Preserve the original failure. */ }
  await writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
  console.error(error); process.exitCode = 1;
} finally {for (const socket of sockets) socket.close(); browser?.kill();}
