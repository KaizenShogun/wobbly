/* wobbly — the drawing and the knobs. All the physics lives in physics.js.
 *
 * Kept free of physics on purpose: if a number on screen is wrong, it is wrong in
 * physics.js and verify.js will say so under node.
 */
'use strict';

(function () {
  const API = (typeof window !== 'undefined' && window.WOBBLY) ||
              (typeof module !== 'undefined' && require('./physics.js'));
  const { createSim, criticalN, DEFAULTS } = API;

  const DT = 0.005;            // physics step, s — same as verify.js uses
  const MAX_STEPS_PER_FRAME = 600;
  const GAIT_PX = 4.5;         // how far a walker's own body sway is drawn, px
  const DECK_W = 4;            // m, plan width of the deck
  const TRACE_SECONDS = 60;
  const EXAG_LADDER = [4000, 2000, 1000, 500, 200, 100, 50, 20, 10];

  const $ = (id) => document.getElementById(id);
  const deckC = $('deck'), ringC = $('ring'), traceC = $('trace');
  const deckX = deckC.getContext('2d'), ringX = ringC.getContext('2d'), traceX = traceC.getContext('2d');

  const CSS = {
    bg: '#161a21', line: '#262c37', ink: '#e6e9ef', dim: '#8b94a5',
    blue: '#3987e5', orange: '#d95926',
  };

  const opts = {
    N: 60, fpSpread: 0.09, fpMean: 0.9, mechanism: 'damping',
    aStop: 0.25 * 9.81, seed: 1, x0: 0.002,
  };
  let speed = 4;
  let sim = createSim(opts);
  let exag = 200;
  let trace = [];
  let traceClock = 0;

  function build(keepMotion) {
    const old = sim && sim.state;
    const fresh = Object.assign({}, opts);
    // 'phase locking' with identical walkers is the textbook case, and it wants the
    // crowd near the deck's own frequency to have anything to lock to.
    if (opts.mechanism === 'kuramoto' && opts.fpSpread < 0.005) fresh.fpMean = DEFAULTS.f0;
    sim = createSim(fresh);
    if (keepMotion && old) { sim.state.x = old.x; sim.state.v = old.v; sim.state.t = old.t; }
    else { trace = []; traceClock = 0; }
  }

  /* ---------- canvas sizing ---------- */
  function fit(c) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth || 900, h = c.height / (c.__dpr || 1) || 190;
    c.__cssW = w; c.__cssH = c.__cssH || h;
    c.width = Math.round(w * dpr); c.height = Math.round(c.__cssH * dpr);
    c.style.height = c.__cssH + 'px';
    c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    c.__dpr = dpr;
  }
  function fitAll() { deckC.__cssH = 300; ringC.__cssH = 190; traceC.__cssH = 190; [deckC, ringC, traceC].forEach(fit); }

  /* ---------- drawing ---------- */
  function pickExag(peak) {
    const room = 118;                       // px of headroom either side of the centreline
    const pxPerM = (deckC.__cssW - 60) / sim.params.L;
    if (peak < 1e-6) return exag;
    const want = room / (peak * pxPerM);
    let chosen = EXAG_LADDER[EXAG_LADDER.length - 1];
    for (const e of EXAG_LADDER) if (e <= want) { chosen = e; break; }
    // hysteresis: only zoom back in when there is plenty of slack
    if (chosen > exag && peak * pxPerM * chosen > room * 0.75) return exag;
    return chosen;
  }

  function drawDeck() {
    const W = deckC.__cssW, H = deckC.__cssH, ctx = deckX;
    const m = 30, spanPx = W - 2 * m, pxPerM = spanPx / sim.params.L;
    const mid = H / 2, half = (DECK_W / 2) * pxPerM;
    const st = sim.state, wk = sim.walkers, L = sim.params.L;
    const lat = (s) => st.x * Math.sin((Math.PI * s) / L) * pxPerM * exag;

    ctx.clearRect(0, 0, W, H);

    // rest position, so the displacement is readable
    ctx.strokeStyle = CSS.line; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(m, mid); ctx.lineTo(W - m, mid); ctx.stroke();

    // the deck, as a band between its two edges
    const steps = 120;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const s = (i / steps) * L, px = m + s * pxPerM, y = mid + lat(s) - half;
      i ? ctx.lineTo(px, y) : ctx.moveTo(px, y);
    }
    for (let i = steps; i >= 0; i--) {
      const s = (i / steps) * L, px = m + s * pxPerM, y = mid + lat(s) + half;
      ctx.lineTo(px, y);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(57,135,229,0.10)'; ctx.fill();
    ctx.strokeStyle = 'rgba(57,135,229,0.55)'; ctx.lineWidth = 1.5; ctx.stroke();

    // abutments
    ctx.fillStyle = CSS.line;
    ctx.fillRect(m - 9, mid - half - 12, 9, 2 * half + 24);
    ctx.fillRect(W - m, mid - half - 12, 9, 2 * half + 24);

    // the crowd
    for (let i = 0; i < wk.n; i++) {
      const s = wk.pos[i];
      const across = ((Math.imul(i + 1, 2654435761) >>> 8) % 1000) / 1000 - 0.5;
      const y = mid + lat(s) + across * 2 * half * 0.72 +
                (wk.walking[i] ? Math.sin(wk.th[i]) * GAIT_PX : 0);
      ctx.beginPath();
      ctx.arc(m + s * pxPerM, y, wk.walking[i] ? 2.6 : 3.2, 0, 2 * Math.PI);
      ctx.fillStyle = wk.walking[i] ? CSS.blue : CSS.orange;
      ctx.fill();
    }
  }

  function drawRing() {
    const W = ringC.__cssW, H = ringC.__cssH, ctx = ringX;
    const cx = W / 2, cy = H / 2 + 6, R = Math.min(W, H) / 2 - 26;
    const wk = sim.walkers;
    ctx.clearRect(0, 0, W, H);

    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = CSS.dim; ctx.textAlign = 'left';
    ctx.fillText('who is in step with whom', 12, 16);

    ctx.strokeStyle = CSS.line; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.stroke();

    let sx = 0, sy = 0;
    for (let i = 0; i < wk.n; i++) {
      const a = wk.th[i];
      sx += Math.cos(a); sy += Math.sin(a);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * R, cy - Math.sin(a) * R, 2.4, 0, 2 * Math.PI);
      ctx.fillStyle = wk.walking[i] ? 'rgba(57,135,229,0.85)' : 'rgba(217,89,38,0.85)';
      ctx.fill();
    }

    if (wk.n) {
      const a = Math.atan2(sy, sx), r = sim.state.r;
      ctx.strokeStyle = CSS.ink; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * R * r, cy - Math.sin(a) * R * r); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, 2.5, 0, 2 * Math.PI); ctx.fillStyle = CSS.ink; ctx.fill();
    }

    // the deck's own phase, for comparison
    const p = sim.state.psi;
    ctx.strokeStyle = CSS.orange; ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(p) * (R + 4), cy - Math.sin(p) * (R + 4));
    ctx.lineTo(cx + Math.cos(p) * (R + 11), cy - Math.sin(p) * (R + 11));
    ctx.stroke();
  }

  function drawTrace() {
    const W = traceC.__cssW, H = traceC.__cssH, ctx = traceX;
    ctx.clearRect(0, 0, W, H);
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = CSS.dim; ctx.textAlign = 'left';
    ctx.fillText('sway at mid-span, last ' + TRACE_SECONDS + ' s', 12, 16);

    const mid = H / 2 + 6, pad = 14;
    ctx.strokeStyle = CSS.line; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad, mid); ctx.lineTo(W - pad, mid); ctx.stroke();

    if (trace.length < 2) return;
    let peak = 1e-6;
    for (const p of trace) peak = Math.max(peak, Math.abs(p.x));
    const yScale = (H / 2 - 18) / peak;
    const t1 = trace[trace.length - 1].t, t0 = t1 - TRACE_SECONDS;
    ctx.beginPath();
    let started = false;
    for (const p of trace) {
      const px = pad + ((p.t - t0) / TRACE_SECONDS) * (W - 2 * pad);
      const py = mid - p.x * yScale;
      started ? ctx.lineTo(px, py) : (ctx.moveTo(px, py), started = true);
    }
    ctx.strokeStyle = CSS.blue; ctx.lineWidth = 1.6; ctx.stroke();

    ctx.fillStyle = CSS.dim; ctx.textAlign = 'right';
    ctx.fillText('±' + (peak * 1000).toFixed(0) + ' mm', W - 12, 16);
  }

  /* ---------- readouts ---------- */
  const NL = criticalN(DEFAULTS);
  let tick = 0;
  function readouts() {
    const st = sim.state;
    $('r-sway').innerHTML = (Math.abs(st.x) * 1000).toFixed(1) + '<small> mm</small>';
    $('r-acc').innerHTML = (st.aPeak / 9.81).toFixed(3) + '<small> g</small>';
    $('r-r').textContent = st.r.toFixed(2);
    $('r-walk').innerHTML = st.nWalking + '<small> of ' + sim.walkers.n + '</small>';
    $('r-n').innerHTML = sim.walkers.n + '<small> / N<sub>L</sub> ' + NL.toFixed(0) + '</small>';
    $('r-t').innerHTML = st.t.toFixed(0) + '<small> s</small>';
    $('scaletag').innerHTML = 'lateral motion &times;' + exag;
  }

  /* ---------- loop ---------- */
  let last = null, carry = 0;
  function frame(now) {
    if (last === null) last = now;
    let wall = Math.min((now - last) / 1000, 0.25);
    last = now;

    carry += wall * speed;
    let steps = Math.min(Math.floor(carry / DT), MAX_STEPS_PER_FRAME);
    carry -= steps * DT;
    for (let i = 0; i < steps; i++) {
      sim.step(DT);
      traceClock += DT;
      if (traceClock >= 0.05) {
        traceClock = 0;
        trace.push({ t: sim.state.t, x: sim.state.x });
        while (trace.length && trace[0].t < sim.state.t - TRACE_SECONDS) trace.shift();
      }
    }

    let peak = Math.abs(sim.state.x);
    for (const p of trace) peak = Math.max(peak, Math.abs(p.x));
    exag = pickExag(peak);

    drawDeck(); drawRing(); drawTrace();
    if ((tick++ & 3) === 0) readouts();
    requestAnimationFrame(frame);
  }

  /* ---------- knobs ---------- */
  function seg(id, onPick) {
    const box = $(id);
    box.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      for (const other of box.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === b));
      onPick(b.dataset.v);
    });
  }
  function setSeg(id, v) {
    for (const b of $(id).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === v));
  }

  $('in-n').addEventListener('input', (e) => {
    opts.N = +e.target.value; $('lab-n').textContent = opts.N; build(true);
  });
  $('in-spread').addEventListener('input', (e) => {
    opts.fpSpread = +e.target.value;
    $('lab-spread').textContent = opts.fpSpread.toFixed(3) + ' Hz';
    build(true);
  });
  seg('seg-mech', (v) => { opts.mechanism = v; build(true); });
  seg('seg-speed', (v) => { speed = +v; });
  $('in-stop').addEventListener('change', (e) => {
    opts.aStop = e.target.checked ? 0.25 * 9.81 : Infinity; build(true);
  });
  $('btn-reset').addEventListener('click', () => { opts.seed++; build(false); });

  const PRESETS = {
    quiet:  { N: 25,  mechanism: 'damping',  fpSpread: 0.09, speed: 4 },
    wobble: { N: 60,  mechanism: 'damping',  fpSpread: 0.09, speed: 4 },
    opening:{ N: 160, mechanism: 'damping',  fpSpread: 0.09, speed: 4 },
    lockin: { N: 25,  mechanism: 'kuramoto', fpSpread: 0,    speed: 16 },
  };
  $('presets').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const p = PRESETS[b.dataset.p];
    if (!p) return;
    opts.N = p.N; opts.mechanism = p.mechanism; opts.fpSpread = p.fpSpread; speed = p.speed;
    opts.seed++;
    $('in-n').value = String(p.N); $('lab-n').textContent = p.N;
    $('in-spread').value = String(p.fpSpread);
    $('lab-spread').textContent = p.fpSpread.toFixed(3) + ' Hz';
    setSeg('seg-mech', p.mechanism); setSeg('seg-speed', String(p.speed));
    build(false);
  });

  window.addEventListener('resize', fitAll);

  fitAll();
  build(false);
  readouts();
  requestAnimationFrame(frame);
})();
