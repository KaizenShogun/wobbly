/* wobbly — lateral pedestrian instability of a footbridge, two mechanisms.
 *
 * No DOM in here on purpose: index.html draws it, verify.js checks it under node.
 * Everything is seeded, so a run is reproducible from (params, seed) alone.
 *
 * The bridge is one lateral mode, projected onto a half-sine mode shape:
 *
 *   M x'' + 2 z w M x' + w^2 M x = sum_i  phi_i * F_i
 *
 * with phi_i = sin(pi s_i / L) the mode shape at walker i, and F_i the lateral
 * force that walker puts into the deck. The two mechanisms differ ONLY in F_i.
 *
 *   'damping'  (Dallard/Arup 2001, Belykh et al. 2021): each walker adds a force
 *              component in phase with the local deck velocity, F_i += k * phi_i * x'.
 *              Walkers never talk to each other and never lock phase. Summed over a
 *              crowd, <phi^2> = 1/2, so the crowd acts as a dashpot wired backwards:
 *              c_eff = 2 z w M - N k / 2, which vanishes at N_L = 8 pi z f M / k.
 *
 *   'kuramoto' (Strogatz et al. 2005, simplified): the walking force is unchanged,
 *              but each walker's phase is pulled toward the deck's phase,
 *              theta_i' = w_i + C * A * sin(Psi - theta_i + alpha).
 *              Growth here needs the crowd to synchronise first.
 *
 * Watch the order parameter r in each. That's the whole argument.
 *
 * The only nonlinearity is the one Arup named: "the response will grow until it is
 * limited by some other effect, such as people deciding to stop walking." A walker
 * whose bit of deck peaks above aStop grabs the handrail and stops feeding the mode.
 */

'use strict';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Box-Muller on top of the seeded uniform.
function gaussian(rnd) {
  let u = 0;
  while (u === 0) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

const DEFAULTS = {
  // Bridge: London Millennium centre span, first lateral mode.
  f0: 0.49,        // Hz      measured (Dallard et al. 2001)
  zeta: 0.007,     // -       measured, 0.6-0.8% of critical
  M: 144000,       // kg      MODAL mass -- estimated here, not read off the paper
  L: 144,          // m       centre span
  k: 300,          // N.s/m   per pedestrian (Dallard et al. 2001, 0.5-1.0 Hz)
  // Walkers
  N: 60,
  G: 30,           // N       lateral force amplitude of one walker
  fpMean: 0.9,     // Hz      lateral (= half the pacing rate)
  fpSpread: 0.09,  // Hz      s.d. across the crowd
  // Kuramoto mechanism only
  C: 15,           // 1/(m.s) pull of the deck on a walker's phase -- FREE, not measured.
                   // C sets how FAST the crowd locks, not how far the deck ends up going:
                   // sweep over N=60 identical walkers on the mode frequency, 600 s, steady
                   // amplitude over the last 120 s, saturation off:
                   //   C     1     3     5    15    30    60   120   250
                   //   sway 54.4  54.4  54.4  54.4  54.4  54.4  54.3  54.4   mm
                   // -- flat to 0.05 mm across 250x in C, because once the crowd is locked
                   // the steady amplitude is fixed by N*G against the structural damping,
                   // and C has left the building.
                   // It still has to stay small next to the walker's own 2*pi*fp, or it
                   // stops perturbing the gait and starts dictating it.
  alpha: Math.PI,  // phase lag at lock-in. Theory first: the stable fixed point of the pull
                   // is th_i - psi = alpha, the injected power goes as -cos(alpha)/2, so the
                   // most unstable lag is pi. Then measured, same sweep, N=60, C=15, mm:
                   //   alpha/pi  0    .25   .5   .75   1.0   1.25  1.5   1.75
                   //   sway     0.0   9.9  16.1  39.8  54.4  39.6  15.8   9.5
                   // Peak at pi, symmetric around it, dead at 0. Theory and measurement agree.
  mechanism: 'damping',
  seed: 1,
  x0: 0,           // m       initial modal displacement
  // Saturation: local sway peaking above this and the walker grabs the rail.
  // 0.25 g is where Arup reported people having difficulty walking, 10 June 2000.
  aStop: 0.25 * 9.81,   // m/s^2, set to Infinity for the pure linear model
  aResume: 0.7,         // fraction of aStop at which they start walking again
};

// N_L, the critical crowd size, straight from the Arup relation.
function criticalN(p) {
  return (8 * Math.PI * p.zeta * p.f0 * p.M) / p.k;
}

function createSim(opts) {
  const p = Object.assign({}, DEFAULTS, opts || {});
  const rnd = mulberry32(p.seed);
  const w = 2 * Math.PI * p.f0;
  const c = 2 * p.zeta * w * p.M;
  const kSpring = w * w * p.M;

  const n = p.N | 0;
  const phi = new Float64Array(n);   // mode shape at the walker
  const wp = new Float64Array(n);    // walker's own lateral radian frequency
  const th = new Float64Array(n);    // walker's phase
  const pos = new Float64Array(n);   // position along the span, m
  const walking = new Uint8Array(n).fill(1);  // 0 = holding the handrail
  for (let i = 0; i < n; i++) {
    pos[i] = rnd() * p.L;
    phi[i] = Math.sin((Math.PI * pos[i]) / p.L);
    wp[i] = 2 * Math.PI * Math.max(0.35, p.fpMean + p.fpSpread * gaussian(rnd));
    th[i] = rnd() * 2 * Math.PI;
  }

  const st = { t: 0, x: p.x0, v: 0, r: 0, psi: 0, A: Math.abs(p.x0), aPeak: 0, nWalking: n };

  function orderParameter() {
    if (n === 0) return 0;
    let sx = 0, sy = 0;
    for (let i = 0; i < n; i++) { sx += Math.cos(th[i]); sy += Math.sin(th[i]); }
    return Math.sqrt(sx * sx + sy * sy) / n;
  }

  // Semi-implicit Euler. dt = 5 ms is ~400 steps per bridge cycle; verify.js
  // checks the growth rate against theory, which is where a bad integrator shows.
  function step(dt) {
    // deck envelope amplitude and phase (the envelope is what a walker feels build up)
    const A = Math.sqrt(st.x * st.x + (st.v / w) * (st.v / w));
    // x = A cos(psi), v = -A w sin(psi): psi ADVANCES at +w, like a walker's own
    // phase. The minus sign is not cosmetic. With atan2(+v/w, x) the deck phase
    // runs backwards, psi - th_i sweeps at -(w + w_i), and the Kuramoto pull
    // averages to nothing however large C is -- see _diag.js.
    const psi = Math.atan2(-st.v / w, st.x);
    const aPeak = w * w * A;   // peak lateral acceleration at mid-span

    let F = 0, nWalking = 0;
    for (let i = 0; i < n; i++) {
      const aLocal = aPeak * phi[i];
      if (walking[i]) { if (aLocal > p.aStop) walking[i] = 0; }
      else if (aLocal < p.aResume * p.aStop) walking[i] = 1;
      if (!walking[i]) continue;
      nWalking++;
      F += phi[i] * p.G * Math.sin(th[i]);
      if (p.mechanism === 'damping') {
        // the force component in phase with the LOCAL deck velocity
        F += p.k * phi[i] * phi[i] * st.v;
      }
    }

    const a = (F - c * st.v - kSpring * st.x) / p.M;
    st.v += a * dt;
    st.x += st.v * dt;

    for (let i = 0; i < n; i++) {
      let dth = wp[i];
      if (p.mechanism === 'kuramoto') {
        dth += p.C * A * Math.sin(psi - th[i] + p.alpha);
      }
      th[i] += dth * dt;
      // wrap both ways: a strong enough pull can run a walker's phase backwards
      if (th[i] < 0 || th[i] >= 2 * Math.PI) {
        th[i] -= 2 * Math.PI * Math.floor(th[i] / (2 * Math.PI));
      }
    }

    st.t += dt;
    st.psi = psi;
    st.A = A;
    st.aPeak = aPeak;
    st.nWalking = nWalking;
    st.r = orderParameter();
    return st;
  }

  return {
    params: p,
    state: st,
    step,
    criticalN: () => criticalN(p),
    // theoretical envelope growth rate, 1/s: positive means the wobble runs away
    growthRate: () => (n * p.k * 0.5 - c) / (2 * p.M),
    walkers: { phi, th, pos, wp, walking, n },
  };
}

const API = { createSim, criticalN, mulberry32, DEFAULTS };
if (typeof module !== 'undefined' && module.exports) module.exports = API;
if (typeof window !== 'undefined') window.WOBBLY = API;
