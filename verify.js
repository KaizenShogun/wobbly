/* Checks the simulation against the paper, not against my expectations.
 *   node verify.js
 *
 * 1. With the walking force switched off, the measured envelope growth rate must
 *    match (sum_i k phi_i^2 - c) / (2M) -- i.e. the crowd really is a dashpot with
 *    the sign flipped, and the integrator isn't inventing or eating energy.
 * 2. The measured crowd threshold must land on N_L = 8 pi zeta f M / k = ~41.
 * 3. With walkers on and nobody coupled to anybody, the wobble must grow while the
 *    order parameter r stays at the incoherent noise floor ~1/sqrt(N).
 * 4. Kuramoto with identical walkers must wobble at ANY crowd size (Belykh 2017).
 */
'use strict';
const { createSim, criticalN, DEFAULTS } = require('./physics.js');

const DT = 0.005;
let failures = 0;

function check(label, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failures++;
}

// envelope = sqrt(x^2 + (v/w)^2), sampled; fit log-linear slope by least squares
function measureGrowth(sim, seconds) {
  const w = 2 * Math.PI * sim.params.f0;
  const xs = [], ys = [];
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    sim.step(DT);
    if (i % 40 === 0) {
      const s = sim.state;
      const env = Math.hypot(s.x, s.v / w);
      if (env > 1e-12) { xs.push(s.t); ys.push(Math.log(env)); }
    }
  }
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return num / den;
}

console.log('\n1. growth rate vs theory (walking force off, no saturation, pure feedback)\n');
for (const N of [0, 20, 41, 60, 100]) {
  const sim = createSim({ N, G: 0, x0: 0.01, seed: 7, aStop: Infinity });
  // theory uses THIS seed's actual walker placement, not the <phi^2>=1/2 average
  let sumPhi2 = 0;
  for (let i = 0; i < sim.walkers.n; i++) sumPhi2 += sim.walkers.phi[i] ** 2;
  const p = sim.params;
  const c = 2 * p.zeta * 2 * Math.PI * p.f0 * p.M;
  const theory = (sumPhi2 * p.k - c) / (2 * p.M);
  const measured = measureGrowth(sim, 400);
  const err = Math.abs(measured - theory);
  check(
    `N=${String(N).padStart(3)}  theory ${theory.toExponential(3)} /s   measured ${measured.toExponential(3)} /s`,
    err < Math.max(2e-5, Math.abs(theory) * 0.05),
    `|err| ${err.toExponential(1)}`
  );
}

console.log('\n2. crowd threshold: where does the sign flip?\n');
{
  let lastStable = null, firstUnstable = null;
  for (let N = 20; N <= 70; N++) {
    const sim = createSim({ N, G: 0, x0: 0.01, seed: 7, aStop: Infinity });
    const g = measureGrowth(sim, 400);
    if (g < 0) lastStable = N; else if (firstUnstable === null) firstUnstable = N;
  }
  const NL = criticalN(DEFAULTS);
  console.log(`  formula N_L = 8*pi*zeta*f*M/k = ${NL.toFixed(1)} people`);
  console.log(`  measured: stable up to N=${lastStable}, runaway from N=${firstUnstable}`);
  check('measured threshold within 15% of the formula',
    Math.abs(firstUnstable - NL) / NL < 0.15);
}

console.log('\n3. it wobbles WITHOUT synchrony (the 2021 result)\n');
for (const N of [25, 60, 120]) {
  const sim = createSim({ N, seed: 3, mechanism: 'damping' });
  let peak = 0, rSum = 0, samples = 0;
  const steps = Math.round(600 / DT);
  for (let i = 0; i < steps; i++) {
    sim.step(DT);
    peak = Math.max(peak, Math.abs(sim.state.x));
    if (i % 200 === 0) { rSum += sim.state.r; samples++; }
  }
  const rMean = rSum / samples;
  const floor = 1 / Math.sqrt(N);
  console.log(`  N=${String(N).padStart(3)}  peak sway ${(peak * 1000).toFixed(1)} mm` +
    `   mean r ${rMean.toFixed(3)}  (incoherent floor 1/sqrt(N) = ${floor.toFixed(3)})`);
  if (N >= 60) {
    check(`N=${N}: large sway`, peak > 0.02, `${(peak * 1000).toFixed(0)} mm`);
    check(`N=${N}: crowd stays incoherent`, rMean < 2 * floor, `r=${rMean.toFixed(3)}`);
  } else {
    check(`N=${N}: below threshold, stays quiet`, peak < 0.02, `${(peak * 1000).toFixed(1)} mm`);
  }
}

console.log('\n4. Kuramoto with identical walkers has no threshold (Belykh 2017)\n');
for (const N of [5, 25]) {
  const sim = createSim({ N, seed: 5, mechanism: 'kuramoto', fpSpread: 0, fpMean: 0.49, aStop: Infinity });
  let peak = 0, rEnd = 0;
  const steps = Math.round(900 / DT);
  for (let i = 0; i < steps; i++) {
    sim.step(DT);
    if (sim.state.t > 450) peak = Math.max(peak, Math.abs(sim.state.x));
    rEnd = sim.state.r;
  }
  console.log(`  N=${String(N).padStart(3)}  peak sway ${(peak * 1000).toFixed(1)} mm   final r ${rEnd.toFixed(3)}`);
  check(`N=${N}: wobbles anyway, far below N_L=41`, peak > 0.003, `${(peak * 1000).toFixed(1)} mm`);
  check(`N=${N}: and it got there BY synchronising`, rEnd > 0.8, `r=${rEnd.toFixed(2)}`);
}

console.log('\n5. regression: the deck phase must ADVANCE like a walker\'s does\n');
{
  // A sign slip here (atan2(+v/w, x)) silently kills the Kuramoto pull: psi - th_i
  // sweeps at -(w + w_i) and the sine averages to zero however large C is. The bug
  // survived four passing checks because mechanism 3 never looks at psi.
  const sim = createSim({ N: 0, x0: 0.01, aStop: Infinity });
  const w = 2 * Math.PI * sim.params.f0;
  let prev = null, sum = 0, n = 0;
  for (let i = 0; i < 2000; i++) {
    sim.step(DT);
    if (prev !== null) {
      let d = sim.state.psi - prev;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      sum += d; n++;
    }
    prev = sim.state.psi;
  }
  const rate = sum / (n * DT);
  check(`dpsi/dt = +w`, Math.abs(rate - w) < 0.01 * w, `${rate.toFixed(3)} vs +${w.toFixed(3)} rad/s`);
}

console.log(`\n${failures === 0 ? 'all checks passed' : failures + ' CHECK(S) FAILED'}\n`);
process.exit(failures === 0 ? 0 : 1);
