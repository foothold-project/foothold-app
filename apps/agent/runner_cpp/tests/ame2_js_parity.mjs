// JS (mobile/sim/ame2-adapter.js, the app's canonical goal formulas) against the C++ port.
// usage: node ame2_js_parity.mjs <ame2_command_table executable> <repo root>
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const [exe, root] = process.argv.slice(2);
const adapter = await import(pathToFileURL(path.join(root, 'mobile/sim/ame2-adapter.js')).href);
const { ame2Joystick, ame2WorldGoal, ame2GoalObservation, makeAme2Adapter } = adapter;
const yawOf = makeAme2Adapter(() => () => {}).yawOf;

let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const span = (lo, hi) => lo + (hi - lo) * rand();
const lines = [], expect = [];

// Joystick: chained ticks (heading integration and the ±π/3 bound), neutral, clamps, exact zeros.
const axesSet = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 1], [2, -3, 5], [.3, -.2, 0]];
for (let k = 0; k < 400; k++) axesSet.push([span(-1.2, 1.2), span(-1.2, 1.2), span(-1.2, 1.2)].map((v) => (rand() < .15 ? 0 : v)));
let heading = null, yaw = .3;
for (const axes of axesSet) {
  for (const dt of [.02, .5]) {
    const out = ame2Joystick(heading, yaw, axes, dt);
    lines.push(`J ${heading === null ? 'nan' : heading} ${yaw} ${axes.join(' ')} ${dt}`);
    expect.push({ kind: 'J', heading: out.heading, command: out.command });
    heading = out.heading;
    yaw = Math.atan2(Math.sin(yaw + span(-.05, .05)), Math.cos(yaw + span(-.05, .05)));
  }
}
// World goal: near, exactly-2 m region, far, behind, every yaw quadrant.
const goals = [[0, 0, 0, 1, 0, 0], [0, 0, 0, 2, 0, 0], [0, 0, 0, 3, 0, .5], [1, 1, Math.PI, -5, 4, -2]];
for (let k = 0; k < 400; k++) goals.push([span(-5, 5), span(-5, 5), span(-Math.PI, Math.PI), span(-6, 6), span(-6, 6), span(-4, 4)]);
for (const [x, y, w, gx, gy, h] of goals) {
  const q = [x, y, .3, Math.cos(w / 2), 0, 0, Math.sin(w / 2)];
  const jsYaw = yawOf(q);
  lines.push(`W ${x} ${y} ${jsYaw} ${gx} ${gy} ${h}`);
  expect.push({ kind: 'W', command: ame2WorldGoal(q, { x: gx, y: gy }, h) });
  lines.push(`Y ${q.slice(3).join(' ')}`);
  expect.push({ kind: 'Y', yaw: jsYaw });
}
// Observation rule: <= 2 m unchanged, > 2 m shortened with a drawn yaw (Math.random fixed per case).
const real = Math.random;
for (let k = 0; k < 300; k++) {
  const d = k < 3 ? [1.5, 2, 2.0000001][k] : span(0, 4), a = span(-Math.PI, Math.PI), e = span(-1, 1);
  const c = [d * Math.cos(a), d * Math.sin(a), Math.sin(e), Math.cos(e)], u = rand();
  Math.random = () => u;
  expect.push({ kind: 'O', command: ame2GoalObservation(c) });
  Math.random = real;
  lines.push(`O ${c.join(' ')} ${u}`);
}

const run = spawnSync(exe, { input: lines.join('\n') + '\n', encoding: 'utf8' });
if (run.status !== 0) throw new Error(`C++ table failed: ${run.stderr}`);
const got = run.stdout.trim().split('\n');
if (got.length !== expect.length) throw new Error(`line count ${got.length} != ${expect.length}`);
const worst = { J: 0, W: 0, O: 0, Y: 0 };
let neutral = 0;
got.forEach((row, i) => {
  const e = expect[i], v = row.split(' ');
  let diffs;
  if (e.kind === 'J') {
    if ((e.heading === null) !== (v[0] === 'nan')) throw new Error(`heading presence differs at ${i}`);
    if (e.heading === null) neutral++;
    diffs = [...(e.heading === null ? [] : [e.heading - Number(v[0])]), ...e.command.map((c, k) => c - Number(v[k + 1]))];
  } else if (e.kind === 'Y') {
    diffs = [e.yaw - Number(v[0])];
  } else {
    diffs = e.command.map((c, k) => c - Number(v[k + 1]));
  }
  for (const d of diffs) {
    if (!Number.isFinite(d)) throw new Error(`nonfinite at ${i}: ${row}`);
    worst[e.kind] = Math.max(worst[e.kind], Math.abs(d));
  }
});
console.log(`cases ${expect.length} (joystick neutral ${neutral}) max |JS - C++|: joystick ${worst.J} world_goal ${worst.W} observation ${worst.O} yaw(float32) ${worst.Y}`);
// Same double formulas: 1e-12. yaw_of is float32 in C++ (IMU quaternion), so 1e-6 rad.
if (worst.J > 1e-12 || worst.W > 1e-12 || worst.O > 1e-12 || worst.Y > 1e-6) process.exit(1);
