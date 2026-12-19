import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSnowParticles, stepSnowfall, DESKTOP_SNOW_COUNT, MOBILE_SNOW_COUNT} from '../src/components/snowfall-physics.ts';

const particle = (x = 300, y = 300) => ({x, y, radius: .5, opacity: .3, speed: 15, drift: 0, phase: 0, vx: 0, vy: 0, soft: false, color: '#ffffff'});
const air = (vx = 0, vy = 0) => ({x: 300, y: 300, vx, vy, active: true});
function run(particles, wind, seconds, rate = 60) {
  for (let frame = 0; frame < seconds * rate; frame++) stepSnowfall(particles, wind, 1 / rate, frame / rate, 1440, 1000);
}

test('snow density, diameter, opacity and depth stay within their visual budget', () => {
  let seed = 17;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  assert.ok(DESKTOP_SNOW_COUNT >= 800 && DESKTOP_SNOW_COUNT <= 1200);
  assert.ok(MOBILE_SNOW_COUNT >= 250 && MOBILE_SNOW_COUNT <= 400);
  const dots = createSnowParticles(DESKTOP_SNOW_COUNT, 1440, 900, random);
  assert.ok(dots.every(p => p.radius * 2 >= 1 && p.radius * 2 <= 3 && p.opacity >= .45 && p.opacity <= .85));
  assert.ok(dots.filter(p => p.radius * 2 < 1.7).length > dots.length * .6);
  assert.ok(dots.filter(p => p.soft).length <= dots.length * .05);
});

test('stationary cursor leaves normal downward snowfall running', () => {
  const p = particle();
  run([p], air(), 2);
  assert.ok(Math.abs(p.y - 330) < .01);
  assert.equal(p.vx, 0);
  assert.equal(p.vy, 0);
});

test('airflow is local and follows cursor direction', () => {
  const near = particle(305), far = particle(600);
  run([near, far], air(1200), .25);
  assert.ok(near.vx > 0);
  assert.equal(far.vx, 0);
  const left = particle(295);
  run([left], air(-1200), .25);
  assert.ok(left.vx < 0);
});

test('nearby particles respond more strongly and fast motion produces more airflow', () => {
  const near = particle(305), edge = particle(410);
  run([near, edge], air(900), .1);
  assert.ok(near.vx > edge.vx * 5);
  const slow = particle(305), fast = particle(305);
  run([slow], air(100), .1);
  run([fast], air(1400), .1);
  assert.ok(fast.vx > slow.vx * 5);
});

test('wind and inertia fade smoothly while normal snowfall continues', () => {
  const p = particle(305), wind = air(1200);
  run([p], wind, .2);
  const velocity = p.vx;
  wind.active = false;
  stepSnowfall([p], wind, 1 / 60, .2, 1440, 1000);
  assert.ok(p.vx > 0 && p.vx < velocity);
  const y = p.y;
  run([p], wind, 5);
  assert.ok(Math.abs(p.vx) < .001);
  assert.ok(Math.abs(wind.vx) < .001);
  assert.ok(p.y > y);
});

test('simulation remains consistent at 60 Hz and 120 Hz', () => {
  const first = particle(305), second = particle(305);
  run([first], air(900), 1, 60);
  run([second], air(900), 1, 120);
  assert.ok(Math.abs(first.x - second.x) < .5);
  assert.ok(Math.abs(first.y - second.y) < .5);
});

test('exact cursor overlap and extreme input cannot create jumps or invalid positions', () => {
  const p = particle();
  stepSnowfall([p], air(1e9, -1e9), 100, 0, 1440, 1000);
  assert.ok([p.x, p.y, p.vx, p.vy].every(Number.isFinite));
  assert.ok(Math.hypot(p.vx, p.vy) <= 100.001);
  assert.ok(Math.hypot(p.x - 300, p.y - 300) < 7);
});
