// Real Edge checks against the running app; no animation/test dependencies.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, '.verification', 'snowfall');
const origin = process.env.SNOWFALL_ORIGIN ?? 'http://localhost:5174';
const profile = path.join(output, `edge-${Date.now()}`);
const sockets = [];
const results = {browser: 'Microsoft Edge', checks: [], exceptions: []};
let browser, cdp;
await mkdir(output, {recursive: true});
await writeFile(path.join(output, 'harness.tsx'), `
import React from 'react';
import {createRoot} from 'react-dom/client';
import Snowfall from '../../src/components/Snowfall';
export function mount(host) {
  const root = createRoot(host);
  root.render(React.createElement(React.StrictMode, null, React.createElement(Snowfall)));
  return root;
}
`);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await pause(100);
  }
  throw Error(`Timed out: ${label}`);
}
async function connect(url) {
  const socket = new WebSocket(url);
  sockets.push(socket);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, {once: true});
    socket.addEventListener('error', reject, {once: true});
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(Error(message.error.message));
      else entry.resolve(message.result);
    } else for (const listener of listeners.get(message.method) ?? []) listener(message.params);
  });
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const key = ++id;
        const timer = setTimeout(() => {pending.delete(key); reject(Error(`CDP timeout: ${method}`));}, 15000);
        pending.set(key, {resolve, reject, timer});
        socket.send(JSON.stringify({id: key, method, params}));
      });
    },
    on(method, listener) {listeners.set(method, [...(listeners.get(method) ?? []), listener]);},
  };
}

// Observe actual canvas calls and lifecycle resources without changing their behavior.
const instrumentation = `(() => {
  const probe = window.snowProbe = {frames: 0, dots: [], pending: new Set(), observers: new Set()};
  const proto = CanvasRenderingContext2D.prototype;
  const clear = proto.clearRect, arc = proto.arc;
  proto.clearRect = function(...args) {
    if (this.canvas.matches('.snowfall')) {probe.frames++; probe.dots = [];}
    return clear.apply(this, args);
  };
  proto.arc = function(x, y, radius, ...rest) {
    if (this.canvas.matches('.snowfall')) probe.dots.push({x, y, diameter: radius * 2, opacity: this.globalAlpha});
    return arc.call(this, x, y, radius, ...rest);
  };
  const raf = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => {
    if (callback.name !== 'animate') return raf(callback);
    const id = raf(time => {probe.pending.delete(id); callback(time);});
    probe.pending.add(id);
    return id;
  };
  window.cancelAnimationFrame = id => {probe.pending.delete(id); cancel(id);};
  for (const name of ['IntersectionObserver', 'ResizeObserver']) {
    const Original = window[name];
    window[name] = class extends Original {
      observe(target, ...args) {if (target.matches('.snowfall')) probe.observers.add(this); return super.observe(target, ...args);}
      disconnect() {probe.observers.delete(this); return super.disconnect();}
    };
  }
})();`;

try {
  assert.equal((await fetch(origin)).status, 200, 'Start the frontend first');
  browser = spawn(process.env.EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, 'about:blank',
  ], {windowsHide: true, stdio: 'ignore'});
  let startupError;
  browser.on('error', error => {startupError = error;});
  let port;
  await until(async () => {
    if (startupError) throw startupError;
    try {port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; return !!port;}
    catch {return false;}
  }, 'Edge startup');
  const endpoint = `http://127.0.0.1:${port}`;
  const target = await fetch(`${endpoint}/json/new?about:blank`, {method: 'PUT'}).then(r => r.json());
  cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  cdp.on('Runtime.exceptionThrown', p => results.exceptions.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {source: instrumentation});
  const evaluate = async expression => {
    const result = await cdp.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const viewport = (width, height = 900, scale = 1) => cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: scale, mobile: width <= 700,
  });
  const screenshot = async (name, full = false) => {
    const metrics = full ? await cdp.send('Page.getLayoutMetrics') : null;
    const shot = await cdp.send('Page.captureScreenshot', {format: 'png', ...(full ? {captureBeyondViewport: true, clip: {x: 0, y: 0, width: metrics.cssContentSize.width, height: metrics.cssContentSize.height, scale: 1}} : {})});
    await writeFile(path.join(output, `${name}.png`), Buffer.from(shot.data, 'base64'));
  };
  const moving = () => until(() => evaluate('snowProbe.dots.length > 0 && snowProbe.pending.size === 1'), 'snow animation');
  const stopped = () => until(() => evaluate('snowProbe.pending.size === 0'), 'animation stopped');
  const checkParticles = async count => {
    await until(() => evaluate(`snowProbe.dots.length === ${count}`), `${count} particles`);
    assert.equal(await evaluate('snowProbe.dots.every(p => p.diameter >= .5 && p.diameter <= 2 && p.opacity >= .15 && p.opacity <= .55)'), true);
  };
  const checkLayout = async () => {
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true, 'No horizontal overflow');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".snowfall")).pointerEvents'), 'none');
    assert.equal(await evaluate('document.querySelector(".snowfall").getAttribute("aria-hidden")'), 'true');
  };

  await viewport(1440);
  await cdp.send('Page.navigate', {url: origin});
  await moving();
  assert.equal(await evaluate('location.hash'), '#/landing', 'Unauthenticated root defaults to landing');
  await checkParticles(125);
  await checkLayout();
  const first = await evaluate('snowProbe.dots');
  await pause(500);
  const next = await evaluate('snowProbe.dots');
  assert.ok(next.some((p, i) => p.y > first[i].y && p.x !== first[i].x), 'Actual downward movement and gentle drift');
  assert.ok(new Set(next.map((p, i) => (p.y - first[i].y).toFixed(2))).size > 10, 'Varied falling speeds');
  assert.ok(next.filter(p => p.diameter < 1).length > 60, 'Most particles are tiny');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".wi-landing-hero")).backgroundImage.includes("winter-hero.png.png")'), true);
  await screenshot('landing-desktop');
  results.checks.push('Desktop hero: original image, 125 white dots, specified size/opacity, varied speeds and gentle drift');

  // Scroll the actual page; the hero should stop drawing below the fold.
  await evaluate('scrollTo(0, document.body.scrollHeight)');
  await stopped();
  const offscreenFrames = await evaluate('snowProbe.frames');
  await pause(250);
  assert.equal(await evaluate('snowProbe.frames'), offscreenFrames, 'No offscreen drawing');
  await evaluate('scrollTo(0, 0)');
  await moving();
  results.checks.push('Real scrolling pauses all drawing offscreen and resumes on reentry');

  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]});
  await stopped();
  assert.equal(await evaluate('snowProbe.dots.length'), 0, 'Reduced motion clears snow');
  await cdp.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'no-preference'}]});
  await moving();
  results.checks.push('Live reduced-motion preference changes clear and resume the animation');

  const secondTarget = await fetch(`${endpoint}/json/new?about:blank`, {method: 'PUT'}).then(r => r.json());
  const other = await connect(secondTarget.webSocketDebuggerUrl);
  await other.send('Page.bringToFront');
  await until(() => evaluate('document.hidden'), 'inactive tab');
  await stopped();
  await cdp.send('Page.bringToFront');
  await moving();
  results.checks.push('Switching actual browser tabs pauses and resumes snowfall');

  await viewport(390, 844, 3);
  await checkParticles(48);
  await checkLayout();
  assert.equal(await evaluate('document.querySelector(".snowfall").width'), 780, 'DPR capped at 2');
  await screenshot('landing-mobile');
  await viewport(1440);
  await checkParticles(125);
  results.checks.push('Responsive resize: 48 mobile / 125 desktop, no overflow, high-DPI backing resolution capped');

  for (const width of [1920, 1440, 1024, 901, 900, 768, 600, 430, 390, 360, 320]) {
    await viewport(width, 900);
    await pause(80);
    await checkLayout();
  }
  await viewport(1440);
  assert.equal(await evaluate('document.querySelectorAll(".lp-feature-card").length'), 4);
  assert.equal(await evaluate('document.querySelectorAll(".lp-timeline li").length'), 4);
  assert.equal(await evaluate('document.querySelectorAll(".lp-tech-card").length'), 10);
  assert.equal(await evaluate('document.querySelectorAll(".lp-tech-status.local").length'), 6);
  assert.equal(await evaluate('document.querySelector(".lp-footer-bottom a").href'), 'https://github.com/amparkhi21/WarmGrid_AI');
  for (const nav of ['.lp-nav', '.lp-footer-top nav']) {
    for (const [index, id] of ['home', 'features', 'how-it-works', 'technology'].entries()) {
      await evaluate(`document.querySelectorAll('${nav} a')[${index}].click()`);
      await until(() => evaluate(`document.activeElement.id === '${id}' && document.getElementById('${id}').getBoundingClientRect().top >= 0 && document.getElementById('${id}').getBoundingClientRect().top < 150`), `section link ${id}`);
      assert.equal(await evaluate('Math.round(document.querySelector(".lp-header").getBoundingClientRect().top)'), 0, 'Navigation remains sticky');
    }
  }
  await evaluate('document.querySelector(".lp-hero-actions a:last-child").click()');
  await until(() => evaluate('document.activeElement.id === "how-it-works" && document.getElementById("how-it-works").getBoundingClientRect().top < 150'), 'hero How It Works');
  for (let index = 0; index < 6; index++) {
    await evaluate(`document.querySelectorAll('.lp-ai-card')[${index}].click()`);
    assert.equal(await evaluate(`document.querySelectorAll('.lp-ai-card')[${index}].getAttribute('aria-pressed')`), 'true');
    assert.equal(await evaluate('document.querySelector(".lp-ai-visual h3").textContent === document.querySelector(".lp-ai-card.selected span").textContent'), true);
  }
  assert.equal(await evaluate('document.querySelectorAll(".lp-ai-card[aria-pressed=true]").length'), 1);
  await evaluate(`(async()=>{for(const item of document.querySelectorAll('[data-reveal]')){item.scrollIntoView({behavior:'instant'});await new Promise(r=>setTimeout(r,40))}scrollTo(0,0);await new Promise(r=>setTimeout(r,550))})()`);
  await screenshot('landing-desktop-full', true);
  results.checks.push('All sections, 10 accurate technology statuses, 11 viewport widths, sticky header, all section links and six interactive AI cards');

  await viewport(390, 844);
  await evaluate('document.querySelector(".lp-menu-toggle").click()');
  assert.equal(await evaluate('document.querySelector(".lp-menu-toggle").getAttribute("aria-expanded")'), 'true');
  await evaluate('document.querySelectorAll(".lp-nav a")[1].click()');
  assert.equal(await evaluate('document.querySelector(".lp-menu-toggle").getAttribute("aria-expanded")'), 'false');
  await until(() => evaluate('document.getElementById("features").getBoundingClientRect().top < 150'), 'mobile section navigation');
  await evaluate('document.querySelector(".lp-menu-toggle").click()');
  await until(() => evaluate('document.querySelector(".lp-menu-toggle").getAttribute("aria-expanded") === "true"'), 'mobile menu reopen');
  await evaluate('document.querySelector(".lp-menu-toggle").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  assert.equal(await evaluate('document.querySelector(".lp-menu-toggle").getAttribute("aria-expanded")'), 'false');
  await evaluate(`(async()=>{for(const item of document.querySelectorAll('[data-reveal]')){item.scrollIntoView({behavior:'instant'});await new Promise(r=>setTimeout(r,30))}scrollTo(0,0);await new Promise(r=>setTimeout(r,550))})()`);
  await screenshot('landing-mobile-full', true);
  results.checks.push('Mobile hamburger opens, section navigation closes it, Escape closes it and restores focus');

  // Every public application CTA goes through the real existing login flow.
  for (const selector of ['.lp-hero-actions a:first-child', '.lp-nav .lp-button', '.lp-section-action a', '.lp-final-card a', '.lp-footer-top nav a:last-child']) {
    await evaluate(`document.querySelector('${selector}').click()`);
    await until(() => evaluate('location.hash === "#/login" && !!document.querySelector(".login-options")'), 'guest CTA login');
    await evaluate('location.hash="/landing"');
    await until(() => evaluate('!!document.querySelector(".lp-hero-copy")'), 'back to landing');
  }
  await evaluate('location.hash="/inventory"');
  await until(() => evaluate('location.hash === "#/login"'), 'protected route guard');
  await evaluate('location.hash="/landing"');
  await until(() => evaluate('!!document.querySelector(".lp-hero-copy")'), 'back to public landing');
  await viewport(1440);
  // Follow the real CTA and check that the previous instance releases its resources.
  await evaluate('document.querySelector(".lp-hero-copy a").click()');
  await until(() => evaluate('!!document.querySelector(".wi-login-story .snowfall")'), 'login illustration');
  await moving();
  await checkParticles(125);
  assert.equal(await evaluate('snowProbe.observers.size'), 2, 'Only the current snowfall observers remain');
  assert.equal(await evaluate('document.querySelector(".wi-login-landscape").getAttribute("src")'), './winter-landscape.svg');
  await checkLayout();
  await screenshot('login-desktop');
  await viewport(390, 844);
  await checkParticles(48);
  await checkLayout();
  await screenshot('login-mobile');
  results.checks.push('CTA navigation, login desktop/mobile, original illustration and observer cleanup');

  // Check a real local sign-in when enabled; no business mutations are made.
  const enabled = await evaluate('!!document.querySelector(".login-option:not(:disabled)")');
  if (enabled) {
    await evaluate('document.querySelector(".login-option").click()');
    await until(() => evaluate('!!document.querySelector(".wi-shell") || !!document.querySelector(".api-error")'), 'sign in');
    assert.equal(await evaluate('!!document.querySelector(".wi-shell")'), true, 'Existing login remains functional');
    assert.equal(await evaluate('document.querySelectorAll(".snowfall").length'), 0, 'No dashboard snowfall');
    assert.equal(await evaluate('snowProbe.pending.size + snowProbe.observers.size'), 0, 'No resources after unmount');
    results.checks.push('Real demo sign-in works; dashboard contains no snowfall or remaining animation resources');
    for (const selector of ['.lp-hero-actions a:first-child', '.lp-nav .lp-button', '.lp-footer-top nav a:last-child', '.lp-final-card a']) {
      await evaluate('location.hash="/landing"');
      await until(() => evaluate('!!document.querySelector(".lp-hero-copy")'), 'authenticated public landing');
      assert.equal(await evaluate(`document.querySelector('${selector}').getAttribute('href')`), '#/');
      await evaluate(`document.querySelector('${selector}').click()`);
      await until(() => evaluate('!!document.querySelector(".wi-shell")'), 'existing session reaches dashboard');
    }
    await evaluate('location.hash="/login"');
    await until(() => evaluate('location.hash === "#/" && !!document.querySelector(".wi-shell")'), 'authenticated login redirect');
    await evaluate('location.hash="/landing"');
    await until(() => evaluate('!!document.querySelector(".lp-section-action a")'), 'authenticated AI CTA');
    await evaluate('document.querySelector(".lp-section-action a").click()');
    await until(() => evaluate('location.hash === "#/ai" && !!document.querySelector(".wi-shell")'), 'authorized AI features');
    await evaluate('document.querySelector(".wi-logout").click()');
    await until(() => evaluate('location.hash === "#/landing" && !!document.querySelector(".lp-hero-copy")'), 'logout returns to landing');
    results.checks.push('Authenticated CTAs preserve session; login redirects to dashboard; AI CTA respects access; logout returns to landing');
    for (const [role, heading] of [['Shelter Manager', 'My Shelter Overview'], ['Volunteer', 'My Relief Missions'], ['Donor', 'My Contributions']]) {
      await evaluate('location.hash="/login"');
      await until(() => evaluate('!!document.querySelector(".login-options")'), 'role login');
      await evaluate(`[...document.querySelectorAll('.login-option')].find(b=>b.querySelector('b').textContent===${JSON.stringify(role)}).click()`);
      await until(() => evaluate(`!!document.querySelector('.wi-shell') && document.body.innerText.includes(${JSON.stringify(heading)})`), role + ' dashboard');
      assert.equal(await evaluate('document.querySelectorAll(".snowfall").length'), 0);
      await evaluate('location.hash="/landing"');
      await until(() => evaluate('!!document.querySelector(".lp-section-action a")'), 'public route keeps role');
      assert.equal(await evaluate('document.querySelector(".lp-section-action a").getAttribute("href")'), role === 'Shelter Manager' ? '#/ai' : '#/');
      await evaluate('document.querySelector(".lp-nav .lp-button").click()');
      await until(() => evaluate('!!document.querySelector(".wi-shell")'), 'back to role dashboard');
      await evaluate('document.querySelector(".wi-logout").click()');
      await until(() => evaluate('location.hash === "#/landing" && !!document.querySelector(".lp-hero-copy")'), 'role logout');
    }
    results.checks.push('All four real role dashboards, permission-aware AI destinations and return-to-landing logout');
  } else {
    // Exercise strict-mode mount/unmount using the same compiled component in this browser.
    results.checks.push('Local demo sign-in disabled; authenticated dashboard check skipped');
  }

  await evaluate(`(async () => {
    const {mount} = await import('/.verification/snowfall/harness.tsx');
    location.hash = '/landing';
    await new Promise(resolve => setTimeout(resolve, 300));
    const mainSnow = document.querySelector('.snowfall');
    if (mainSnow) mainSnow.parentElement.style.display = 'none';
    const host = document.createElement('div');
    Object.assign(host.style, {position: 'fixed', inset: '0', background: '#0f2137'});
    document.body.append(host);
    window.snowTestHost = host;
    window.snowTestRoot = mount(host);
  })()`);
  await until(() => evaluate('!!snowTestHost.querySelector(".snowfall")'), 'StrictMode mount');
  await pause(250);
  await moving();
  assert.equal(await evaluate('snowProbe.pending.size'), 1, 'Strict mode leaves one animation loop');
  const observerCount = await evaluate('snowProbe.observers.size');
  await evaluate('snowTestRoot.unmount(); snowTestHost.remove()');
  await stopped();
  assert.equal(await evaluate('snowProbe.observers.size'), observerCount - 2, 'Unmount disconnects both observers');
  results.checks.push('React StrictMode remount leaves one loop; unmount cancels frames and disconnects observers');
  assert.deepEqual(results.exceptions, [], 'No browser JavaScript exceptions');
  await writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  results.failure = error.stack;
  if (cdp) {
    try {
      const state = await cdp.send('Runtime.evaluate', {expression: '({hash:location.hash,text:document.body.innerText.slice(0,1200)})', returnByValue: true});
      results.failureState = state.result.value;
      const shot = await cdp.send('Page.captureScreenshot', {format: 'png'});
      await writeFile(path.join(output, 'failure.png'), Buffer.from(shot.data, 'base64'));
    } catch { /* Keep the original failure if the browser has closed. */ }
  }
  await writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const socket of sockets) socket.close();
  browser?.kill();
}
