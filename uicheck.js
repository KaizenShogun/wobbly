/* Smoke test for index.html + app.js under node: no browser here, so the DOM and the
 * canvas are fakes. It is not a screenshot, and it does not pretend to be one — what it
 * catches is the class of bug I cannot see by reading: an id that does not exist in the
 * markup, a handler that throws, a NaN reaching the readouts, a control that changes
 * nothing. Every id served to app.js is scraped from index.html, so a typo on either
 * side is a null and a crash.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = __dirname;
const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
const IDS = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));

let calls = 0;
const ctxProxy = () => new Proxy({}, {
  get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? () => { calls++; } : undefined)),
  set: (t, k, v) => { t[k] = v; return true; },
});

function el(id, kind) {
  const node = {
    id, tagName: kind || 'DIV', dataset: {}, style: {},
    clientWidth: 900, width: 900, height: 300,
    innerHTML: '', textContent: '', value: '', checked: true,
    children: [], _on: {},
    getContext: () => (node.__ctx || (node.__ctx = ctxProxy())),
    addEventListener: (ev, fn) => { (node._on[ev] = node._on[ev] || []).push(fn); },
    querySelectorAll: () => node.children,
    closest: () => node,
    setAttribute: (k, v) => { node[k] = v; },
    getAttribute: (k) => node[k],
    fire: (ev, e) => (node._on[ev] || []).forEach((fn) => fn(e || { target: node })),
  };
  return node;
}

const nodes = new Map();
for (const id of IDS) nodes.set(id, el(id));

// the segmented controls hold buttons; app.js walks them with querySelectorAll('button')
function buttons(boxId, values) {
  const box = nodes.get(boxId);
  box.children = values.map((v) => {
    const b = el(boxId + ':' + v, 'BUTTON');
    b.dataset.v = v;
    return b;
  });
  return box;
}
buttons('seg-mech', ['damping', 'kuramoto']);
buttons('seg-speed', ['1', '4', '16']);
const presetBox = nodes.get('presets');
presetBox.children = ['quiet', 'wobble', 'opening', 'lockin'].map((p) => {
  const b = el('preset:' + p, 'BUTTON');
  b.dataset.p = p;
  return b;
});

let rafCb = null;
const sandbox = {
  console,
  document: {
    getElementById: (id) => (nodes.has(id) ? nodes.get(id) : null),
  },
  window: {
    devicePixelRatio: 2,
    WOBBLY: require(path.join(DIR, 'physics.js')),
    addEventListener: () => {},
  },
  requestAnimationFrame: (cb) => { rafCb = cb; },
};
sandbox.window.document = sandbox.document;
sandbox.window.requestAnimationFrame = sandbox.requestAnimationFrame;

let fails = 0;
function check(ok, label, extra) {
  if (!ok) fails++;
  console.log('  %s  %s%s', ok ? 'PASS' : 'FAIL', label, extra ? '   ' + extra : '');
}

vm.runInNewContext(fs.readFileSync(path.join(DIR, 'app.js'), 'utf8'), sandbox, { filename: 'app.js' });
console.log('1. the page boots against the real ids in index.html\n');
check(rafCb !== null, 'app.js booted and asked for a frame');
check(calls > 0, 'something was drawn on first paint', calls + ' canvas calls');

function run(frames, msPerFrame) {
  const t0 = run.clock || (run.clock = 1000);
  for (let i = 0; i < frames; i++) {
    run.clock += msPerFrame;
    const cb = rafCb; rafCb = null;
    cb(run.clock);
    if (!rafCb) throw new Error('the loop stopped asking for frames at frame ' + i);
  }
}
function read(id) { return nodes.get(id).innerHTML || nodes.get(id).textContent; }
function num(id) { return parseFloat(String(read(id)).replace(/<[^>]*>/g, '')); }

console.log('\n2. it runs\n');
run(60, 100);
const anyNaN = [...IDS].filter((id) => /NaN|undefined/.test(String(read(id))));
check(anyNaN.length === 0, 'no NaN or undefined reaches the readouts', anyNaN.join(',') || 'clean');
check(num('r-t') > 0, 'bridge time advances', num('r-t') + ' s');

console.log('\n3. the controls do what they say\n');

// preset: opening day -- 160 people, well past N_L, saturation on
presetBox.fire('click', { target: presetBox.children[2] });
run(300, 100);
const swayBig = num('r-sway'), walking = parseInt(read('r-walk'), 10);
check(swayBig > 20, 'opening day: the deck runs away', swayBig.toFixed(0) + ' mm');
check(walking < 160, 'and people start grabbing the handrail', walking + ' of 160 still walking');
check(num('r-r') < 0.4, 'without the crowd ever falling into step', 'r = ' + num('r-r'));

// preset: a quiet crowd -- 25 people, below N_L
presetBox.fire('click', { target: presetBox.children[0] });
run(300, 100);
const swaySmall = num('r-sway');
check(swaySmall < 2, 'a quiet crowd stays quiet', swaySmall.toFixed(2) + ' mm');

// preset: phase locking with identical walkers, far below N_L
presetBox.fire('click', { target: presetBox.children[3] });
run(400, 100);
check(num('r-r') > 0.9, 'phase locking: 25 identical walkers lock', 'r = ' + num('r-r'));
check(num('r-sway') > 5, 'and the deck moves anyway, below N_L', num('r-sway').toFixed(1) + ' mm');

// the crowd slider rebuilds without losing the deck's motion
const before = num('r-sway');
const nSlider = nodes.get('in-n');
nSlider.value = '90';
nSlider.fire('input', { target: nSlider });
check(String(read('lab-n')) === '90', 'the crowd slider relabels', read('lab-n'));
run(2, 20);
check(Math.abs(num('r-sway') - before) < before * 0.5 + 1,
      'and the deck keeps moving across the rebuild',
      before.toFixed(1) + ' -> ' + num('r-sway').toFixed(1) + ' mm');

// the mechanism and speed segments, and the restart
nodes.get('seg-mech').fire('click', { target: nodes.get('seg-mech').children[0] });
nodes.get('seg-speed').fire('click', { target: nodes.get('seg-speed').children[0] });
nodes.get('btn-reset').fire('click', {});
run(20, 100);
check(num('r-t') < 30, 'restart puts the clock back', num('r-t') + ' s');
const stop = nodes.get('in-stop');
stop.checked = false;
stop.fire('change', { target: stop });
run(20, 100);
check(true, 'the saturation switch does not throw');
check(/×\d/.test(read('scaletag')) || /&times;\d/.test(read('scaletag')),
      'the exaggeration tag is written', read('scaletag'));

console.log('\n%s', fails ? fails + ' CHECK(S) FAILED' : 'all checks passed');
process.exit(fails ? 1 : 0);
