// 현실 사건 모의 줄 (child.mjs 'event', 서버 sim.event · fh_server/sim_events.py). 실제 자식 프로세스를 띄워 잰다.
// FH_SIM_SRC 필요. 서버 · 실기 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const simSrc = process.env.FH_SIM_SRC;
const skip = simSrc ? false : 'FH_SIM_SRC 없음';
const here = fileURLToPath(new URL('../', import.meta.url));

function startChild(args = [], env = {}) {
  const p = spawn(process.execPath, ['child.mjs', '--map', 'collapsed-house-v2', ...args], { cwd: here, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const states = [], waiters = [];
  let stderr = '';
  p.stderr.on('data', (b) => { stderr += b; });
  createInterface({ input: p.stdout }).on('line', (line) => {
    const s = JSON.parse(line); s._rx = performance.now(); states.push(s);
    for (const w of waiters.splice(0)) if (!w.done) w.check();
  });
  const until = (pred, ms = 8000) => new Promise((resolve, reject) => {
    const w = { done: false, check() { const hit = states.find((s) => s._rx >= w.from && pred(s)); if (hit) { w.done = true; clearTimeout(w.t); resolve(hit); } else waiters.push(w); } };
    w.from = performance.now(); w.t = setTimeout(() => { w.done = true; reject(new Error('시간 초과: ' + pred)); }, ms);
    w.check();
  });
  const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
  return { p, until, send, stderr: () => stderr, states };
}

test('방전 · 과열 · 넘어짐 줄은 몸으로 일어나고 잘못된 값은 버린다', { skip, timeout: 90000 }, async () => {
  const c = startChild([], { FH_SIM_HEAT_RAMP_CPS: '8' });
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    const stand = await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING', 20000);
    assert.equal(stand.fallen, false);
    assert.ok(stand.battery_soc > 90);
    c.send({ t: 'event', kind: 'BATTERY_DRAIN', value: 15 });
    const drained = await c.until((s) => s.battery_soc <= 15);
    assert.ok(drained.battery_soc > 14, `방전 뒤 ${drained.battery_soc}`);
    // 과열은 한 번에 오르지 않고 HEAT_RAMP_CPS (기본 0.8 °C/s) 로 오른다 (12/07). 시험은 8 °C/s 로 빠르게
    const before = Math.max(...drained.joint_temp_c);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 65 });
    const sent = await c.until(() => true);
    const early = await c.until((s) => s.sim_t >= sent.sim_t + 1.0);
    assert.ok(Math.max(...early.joint_temp_c) < 65 - 20, `1 초 뒤 ${Math.max(...early.joint_temp_c)} (전 ${before})`);
    const hot = await c.until((s) => Math.max(...s.joint_temp_c) >= 64.5, 20000);
    assert.ok(Math.max(...hot.joint_temp_c) <= 65.01);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 900 });  // 범위 밖: 버림
    c.send({ t: 'event', kind: 'FALL', value: null });
    const fell = await c.until((s) => s.fallen === true, 20000);
    assert.equal(fell.fallen, true);
    assert.match(c.stderr(), /SIM_EVENT_IGNORED/);
    assert.equal(c.p.exitCode, null);  // 잘못된 줄로 자식이 죽지 않는다
  } finally { c.p.kill(); }
});

// 팀장 12/06 15:52 「Go2 X 는 안전상 로봇 자체에서 80 도 정도면 주저앉아. 퍼져서. 일부러」: 시뮬 몸도 가장 뜨거운 관절이
// 80 °C (HEAT_GUARD.sitC) 에 닿으면 스스로 엎드려 힘을 빼고, 걷기 명령을 받지 않으며, 모형 상한 85 °C 를 넘지 않는다.
test('과열 보호: 80 °C 에 닿으면 스스로 엎드리고 걷기 명령을 받지 않는다 · 85 °C 위로 오르지 않는다', { skip, timeout: 90000 }, async () => {
  const c = startChild([], { FH_SIM_HEAT_RAMP_CPS: '8' });
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING', 20000);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 120 });
    const hot = await c.until((s) => Math.max(...s.joint_temp_c) >= 80);
    assert.ok(Math.max(...hot.joint_temp_c) <= 85.01, `${Math.max(...hot.joint_temp_c)}`);
    const lying = await c.until((s) => s.posture === 'LYING', 20000);
    assert.ok(Math.max(...lying.joint_temp_c) <= 85.01);
    c.send({ t: 'cmd', v: [0.5, 0, 0] });
    const still = await c.until((s) => s._rx > lying._rx + 1500, 8000);
    assert.equal(still.posture, 'LYING');
    assert.deepEqual(still.cmd_applied, [0, 0, 0]);
  } finally { c.p.kill(); }
});

// 팀장 12/07 00:45 「가만히 서 있는 관절 재현을 보여 줄 거냐」: PUSH 는 몸을 놓지 않고 옆으로 밀어, 걷던 몸이 실제로 비틀거리다
// (옆으로 밀리고 기울고 몸이 낮아짐) 정책으로 버텨 다시 걷는다. 평지에서 잰다 (잔해 위는 평소 걷기도 25° 흔들림).
test('밀림 (PUSH): 걷던 몸이 옆으로 밀려 기울었다가 넘어지지 않고 회복한다', { skip, timeout: 90000 }, async () => {
  const p = spawn(process.execPath, ['child.mjs', '--map', 'sim-empty'], { cwd: here, env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
  const rows = [];
  let t0 = null, at = null;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('시간 초과')), 80000);
      createInterface({ input: p.stdout }).on('line', (line) => {
        const s = JSON.parse(line);
        if (t0 === null && rows.length === 0 && s.sim_t < 0.5) send({ t: 'resume' });
        if (t0 === null && s.sim_t > 2 && s.posture === 'STANDING' && s.policy_running) t0 = s.sim_t;
        if (t0 !== null) send({ t: 'cmd', v: [0.4, 0, 0] });
        if (t0 !== null && at === null && s.sim_t - t0 > 6) { at = s.sim_t; send({ t: 'event', kind: 'PUSH', value: null }); }
        if (at !== null) rows.push({ t: s.sim_t - at, x: s.x, y: s.y, h: s.heading, tilt: s.tilt_deg, fallen: s.fallen, posture: s.posture });
        if (at !== null && s.sim_t - at > 4) { clearTimeout(timer); resolve(); }
      });
    });
  } finally { p.kill(); }
  const [a] = rows, side = (r) => Math.abs(-(r.x - a.x) * Math.sin(a.h) + (r.y - a.y) * Math.cos(a.h));
  const early = rows.filter((r) => r.t < 2);
  assert.ok(Math.max(...early.map(side)) > 0.4, `옆 밀림 ${Math.max(...early.map(side)).toFixed(2)} m`);
  assert.ok(Math.max(...early.map((r) => r.tilt)) > 12, `기울기 ${Math.max(...early.map((r) => r.tilt)).toFixed(0)}°`);
  assert.ok(rows.every((r) => !r.fallen), '넘어지지 않음');
  const end = rows.filter((r) => r.t > 3);
  assert.ok(end.length && end.every((r) => r.tilt < 12 && r.posture === 'STANDING'), '회복해 다시 걷는다');
});

// 기본 오름 빠르기 (실제처럼 몇십 초): 3 초 동안 1~4 °C 만 오른다 (0.8 °C/s)
test('과열은 기본 0.8 °C/s 로 서서히 오른다', { skip, timeout: 60000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    const stand = await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.posture === 'STANDING', 20000);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 84 });
    const sent = await c.until(() => true);
    const later = await c.until((s) => s.sim_t >= sent.sim_t + 3, 15000);
    const rise = Math.max(...later.joint_temp_c) - Math.max(...sent.joint_temp_c);
    assert.ok(rise >= 1 && rise <= 4, `3 초 오름 ${rise.toFixed(2)} °C`);
    assert.equal(later.posture, 'STANDING');
    void stand;
  } finally { c.p.kill(); }
});

// 대신 맡기 뒤 식힘 (12/07 조정 02:00): 지금보다 낮은 OVERHEAT 값이 오면 오름을 멈추고 그 값 쪽으로 식는다 (엎드리지 않음)
test('과열 오르는 중 낮은 값이 오면 식고 서 있다', { skip, timeout: 60000 }, async () => {
  const c = startChild([], { FH_SIM_HEAT_RAMP_CPS: '8', FH_SIM_HEAT_COOL_CPS: '2' });
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.posture === 'STANDING', 20000);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 84 });
    const warm = await c.until((s) => Math.max(...s.joint_temp_c) >= 62, 15000);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 55 });
    const cool = await c.until((s) => s.sim_t >= warm.sim_t + 8, 20000);
    const top = Math.max(...cool.joint_temp_c);
    assert.ok(top <= 56 && top < Math.max(...warm.joint_temp_c), `8 초 뒤 ${top.toFixed(1)} °C`);
    assert.equal(cool.posture, 'STANDING');
  } finally { c.p.kill(); }
});

// 넘어짐 (12/07 03:14 K-10 · K-18): 걷다 넘어진 몸은 0.5 초 뒤 정책을 멈추고 힘을 뺀 뒤 (실기 lowlevel.py 4 단계), 그 자리에 곧추 놓여
// 다시 일어선다. 예전에는 뒤집힌 채 정책이 계속 돌아 (policy_hz 50 · posture UNKNOWN) 다리를 버둥이며 관절이 올랐다.
test('넘어짐: 정책을 멈추고 힘을 뺀 뒤 그 자리에서 일어선다 · 넘어진 채 정책이 돌지 않는다', { skip, timeout: 90000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    const stand = await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING', 20000);
    c.send({ t: 'event', kind: 'FALL', value: null });
    const fell = await c.until((s) => s.fallen === true, 10000);
    // 넘어진 지 1 초 안에 정책이 멈춘다 (넘어짐 0.5 초 + 상태 줄 주기) · 그 뒤 1 초 넘게 정책 걸음 없음 (policy_hz null)
    const off = await c.until((s) => !s.policy_running, 10000);
    assert.ok(off.sim_t - fell.sim_t < 1.0, `정책 멈춤까지 ${(off.sim_t - fell.sim_t).toFixed(2)} s`);
    await c.until((s) => s.policy_hz === null, 10000);
    const up = await c.until((s) => s.posture === 'STANDING' && !s.fallen && s.tilt_deg < 10, 20000);
    assert.ok(Math.hypot(up.x - stand.x, up.y - stand.y) < 1.0, '그 자리');
    assert.match(c.stderr(), /"event":"fall_stand"/);
    c.send({ t: 'cmd', v: [0.4, 0, 0] });
    await c.until((s) => s.policy_hz !== null && s.cmd_applied[0] === 0.4, 10000);  // 다시 걷는다
  } finally { c.p.kill(); }
});

// 회복 중 STOP (Codex 12/07 04:29 막음 1 · 팀장 규칙: STOP 뒤에는 어떤 자동 동작도 움직이지 않고, 풀기는 조종 시작 = resume):
// 넘어짐 일으키기가 시작된 뒤 STOP 이 오면 그 자리에서 붙잡혀 서지 않고, resume 뒤에야 마저 선다.
test('넘어짐 회복 일어서기 중 STOP: 서지 않고 붙잡힘 · 조종 시작 뒤에 마저 선다', { skip, timeout: 90000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING', 20000);
    c.send({ t: 'event', kind: 'FALL', value: null });
    await c.until((s) => s.fallen === true, 10000);
    const rising = await c.until(() => /"event":"fall_stand"/.test(c.stderr()), 20000);
    c.send({ t: 'stop' });
    const stopped = await c.until((s) => s.stop_requested && s.sim_t > rising.sim_t, 5000);
    const after = await c.until((s) => s.sim_t > stopped.sim_t + 3, 15000);
    const held = [stopped, after];
    assert.notEqual(after.posture, 'STANDING', 'STOP 뒤 3 초 안에 서면 안 된다');
    assert.ok(after.base_height - stopped.base_height < 0.05, `STOP 뒤 몸통 높이 ${stopped.base_height.toFixed(3)} → ${after.base_height.toFixed(3)} m`);
    assert.ok(held.every((s) => !s.policy_running), 'STOP 동안 정책 없음');
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.posture === 'STANDING' && s.tilt_deg < 10, 20000);
  } finally { c.p.kill(); }
});

// 화면 자세 급변 (Codex 12/07 04:29 막음 2): 곧추 놓기가 한 걸음 순간 이동이면 0.02 초에 177° → 0° 로 튀었다.
// 넘어짐 주입 (FALL 은 굴린 자세로 놓는 순간 이동) 뒤 정책이 멈춘 때부터 다시 설 때까지, 상태 줄 (0.05 s) 사이 기울기 변화가 30° 아래.
test('넘어짐 곧추 놓기는 굴려서: 상태 줄 사이 기울기가 튀지 않는다', { skip, timeout: 90000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING', 20000);
    c.send({ t: 'event', kind: 'FALL', value: null });
    const off = await c.until((s) => s.fallen === true && !s.policy_running, 10000);
    const up = await c.until((s) => s.posture === 'STANDING' && !s.fallen && s.tilt_deg < 10, 30000);
    const seen = c.states.filter((s) => s.episode === off.episode && s.sim_t >= off.sim_t && s.sim_t <= up.sim_t);
    assert.match(c.stderr(), /"event":"fall_right"/, '곧추 놓기를 탔다 (기울어 엎드림)');
    let jump = 0;
    for (let i = 1; i < seen.length; i++) jump = Math.max(jump, Math.abs(seen[i].tilt_deg - seen[i - 1].tilt_deg));
    assert.ok(jump < 30, `상태 줄 사이 최대 기울기 변화 ${jump.toFixed(1)}°`);
  } finally { c.p.kill(); }
});

// 고정 시뮬 넘어짐 되돌리기 (12/07 조사 보고 ame2-why §6-1 · child.mjs FALL_RETURN): FH_SIM_FIXED=1 인 몸은 넘어지면 그 자리가
// 아니라 곧추섬이 깨지기 3 초 전의 안전 자리로 옮겨 일어서고 다시 걷는다. STOP 중이면 하지 않는다 (팀장 규칙: STOP 은 앱 · 음성만).
async function walkThenFall(c, seconds) {
  await c.until(() => true);
  c.send({ t: 'resume' });
  const stand = await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING', 20000);
  const tick = setInterval(() => c.send({ t: 'cmd', v: [0.5, 0, 0] }), 50);
  try { await c.until((s) => s.sim_t > stand.sim_t + seconds, 30000); } finally { clearInterval(tick); }
  await c.until((s) => s.body_still && s.posture === 'STANDING', 20000);  // 멈춰 선 몸에 넘어짐 (걷는 중이면 정책이 버티기도 함)
  return stand;
}

test('고정 시뮬 넘어짐: 마지막 안전 자리로 옮겨 일어서고 다시 걷는다', { skip, timeout: 120000 }, async () => {
  const c = startChild(['--map', 'sim-empty'], { FH_SIM_FIXED: '1' });
  try {
    await walkThenFall(c, 8);
    for (let k = 0; k < 3 && !/"event":"fall_return"/.test(c.stderr()); k++) {   // 정책이 굴림을 버텨 내면 (넘어짐 아님) 다시
      c.send({ t: 'event', kind: 'FALL', value: null });
      await c.until((s) => s.fallen === true, 10000);
      await c.until((s) => !s.fallen || !s.policy_running, 10000);
      await new Promise((r) => setTimeout(r, 3000));
    }
    const up = await c.until((s) => s.posture === 'STANDING' && !s.fallen && s.tilt_deg < 10, 30000);
    const back = JSON.parse(c.stderr().split('\n').find((l) => l.includes('"event":"fall_return"')));
    assert.ok(back.spot_age_s >= 3, `안전 자리는 넘어지기 3 초 넘게 전 (${back.spot_age_s} s)`);
    assert.ok(Math.hypot(up.x - back.to[0], up.y - back.to[1]) < 0.3, '옮긴 자리에서 섰다');
    assert.match(c.stderr(), /"event":"fall_stand"/);
    c.send({ t: 'cmd', v: [0.4, 0, 0] });
    await c.until((s) => s.policy_hz !== null && s.cmd_applied[0] === 0.4, 10000);  // 다시 걷는다
  } finally { c.p.kill(); }
});

test('고정 시뮬 넘어짐 되돌리기는 STOP 중에는 하지 않는다 · 켜지 않은 몸은 그 자리 일으키기 그대로', { skip, timeout: 120000 }, async () => {
  const c = startChild(['--map', 'sim-empty'], { FH_SIM_FIXED: '1' });
  try {
    await walkThenFall(c, 6);
    c.send({ t: 'stop' });
    const stopped = await c.until((s) => s.stop_requested, 5000);
    c.send({ t: 'event', kind: 'FALL', value: null });
    await c.until((s) => s.fallen === true, 10000);
    const later = await c.until((s) => s.sim_t > stopped.sim_t + 8, 20000);
    // fallen · 자세는 기울기와 몸이 놓인 꼴에 따라 (LYING · UNKNOWN · 굴러 바로 섬) 갈린다 (Codex VERIFY-AME2-GAP 단언 틀림):
    // STOP 동안 지킬 것은 적용 속도 0 과 아래 되돌리기 · 일으키기 사건 없음
    assert.deepEqual(later.cmd_applied, [0, 0, 0], `STOP 동안 멈춤 (${later.posture} · fallen ${later.fallen})`);
    assert.doesNotMatch(c.stderr(), /"event":"fall_(return|idle|right|stand)"/);
    c.send({ t: 'resume' });   // 조종 시작 뒤에야 되돌려 세운다 (STOP 동안 굴러 바로 선 몸은 되돌릴 것이 없다)
    await c.until((s) => s.posture === 'STANDING' && !s.fallen && s.tilt_deg < 10, 30000);
    if (later.posture !== 'STANDING' || later.fallen) assert.match(c.stderr(), /"event":"fall_return"/);
  } finally { c.p.kill(); }
  const plain = startChild(['--map', 'sim-empty']);
  try {
    await walkThenFall(plain, 6);
    plain.send({ t: 'event', kind: 'FALL', value: null });
    await plain.until((s) => s.fallen === true, 10000);
    await plain.until((s) => s.posture === 'STANDING' && !s.fallen && s.tilt_deg < 10, 30000);
    assert.doesNotMatch(plain.stderr(), /"event":"fall_return"/);
  } finally { plain.p.kill(); }
});

// 고정 시뮬 배터리 교체 (조정 12/07 07:56 · Codex VERIFY-AME2-C4 · C5): 교체 끝은 서버가 기록한 완료 칸 (swapped) 으로만 100 %.
// 자식 칸 끝 시계 (for_s 다 됨) 는 충전만 끈다. 그 뒤 (만료 뒤 재연결) 에 온 완료 칸도 100 %. 근무조 시뮬 (FH_SIM_FIXED 없음) 은 교체 없음.
test('고정 시뮬 충전 칸은 배터리 교체: 서버 완료 칸 (swapped) 에 100 % · 자식 시계 만료만으로는 아님 · 근무조 시뮬은 교체 없음', { skip, timeout: 60000 }, async () => {
  for (const [env, swapped] of [[{ FH_SIM_FIXED: '1' }, true], [{}, false]]) {
    const c = startChild(['--map', 'sim-empty', '--battery-start', '27'], env);
    try {
      await c.until(() => true);
      c.send({ t: 'charge', on: true, for_s: 3, slot: 'A', swapped: null, seq: 1 });
      const on = await c.until((s) => s.battery_charging && s.charge_ack === 1, 5000);
      assert.ok(on.battery_soc < 28);
      const expired = await c.until((s) => !s.battery_charging && s.sim_t > on.sim_t + 2.5, 15000);
      assert.ok(expired.battery_soc < 50, `자식 시계 만료 ${expired.battery_soc} %`);
      c.send({ t: 'charge', on: false, swapped: 'A', seq: 2 });
      const off = await c.until((s) => s.charge_ack === 2, 5000);
      assert.equal(off.battery_soc >= 99.9, swapped, `칸 끝 off ${off.battery_soc} %`);
    } finally { c.p.kill(); }
  }
});

// 고정 시뮬 미리 쉬기 (조정 12/07 09:05): 관절이 72 °C 에 닿으면 80 °C 과열 보호 전에 스스로 엎드려 식힌다. 근무조 시뮬은 80 °C 그대로.
test('고정 시뮬은 72 °C 에서 미리 엎드려 쉰다 · 근무조 시뮬은 73 °C 에서도 서 있다', { skip, timeout: 90000 }, async () => {
  for (const [env, rests] of [[{ FH_SIM_FIXED: '1' }, true], [{}, false]]) {
    const c = startChild(['--map', 'sim-empty'], { ...env, FH_SIM_HEAT_RAMP_CPS: '20' });
    try {
      await c.until(() => true);
      c.send({ t: 'resume' });
      await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.posture === 'STANDING', 20000);
      c.send({ t: 'event', kind: 'OVERHEAT', value: 73 });
      const hot = await c.until((s) => Math.max(...s.joint_temp_c) >= 71.9, 20000);
      const later = await c.until((s) => s.sim_t > hot.sim_t + 4, 15000);
      assert.equal(later.posture === 'LYING', rests, `${JSON.stringify(env)} ${later.posture} ${Math.max(...later.joint_temp_c)}`);
      assert.ok(Math.max(...later.joint_temp_c) < 80);
      assert.equal(later.heat_rest, rests, '스스로 식히는 쉼 표시 (관제 「임무 중 · 잠깐 식히는 중」)');
    } finally { c.p.kill(); }
  }
});

// 앱 조종 중 (USER 조종권, 'holder' 줄) 고정 시뮬은 안전 자리로 옮기지 않고 그 자리에서 일으킨다 (Codex VERIFY-AME2-GAP 막음 1, 12/07 09:36).
test('고정 시뮬은 앱 조종 중 넘어지면 되돌리지 않고 그 자리에서 일어선다', { skip, timeout: 120000 }, async () => {
  const c = startChild(['--map', 'sim-empty'], { FH_SIM_FIXED: '1' });
  try {
    c.send({ t: 'holder', user: true });
    await walkThenFall(c, 6);
    let tick = null;
    try {
      for (let k = 0; k < 3 && !/"event":"fall_(right|stand)"/.test(c.stderr()); k++) {   // 정책이 굴림을 버텨 내면 다시
        c.send({ t: 'event', kind: 'FALL', value: null });
        if (!await c.until((s) => s.fallen === true, 10000).catch(() => null)) continue;
        tick ??= setInterval(() => c.send({ t: 'cmd', v: [0.5, 0, 0] }), 50);  // 조종 입력은 넘어진 뒤에도 이어짐
        await c.until((s) => !s.fallen || !s.policy_running, 10000);
        await new Promise((r) => setTimeout(r, 3000));
      }
      await c.until((s) => s.posture === 'STANDING' && !s.fallen && s.tilt_deg < 10, 30000);
    } finally { clearInterval(tick); }
    assert.match(c.stderr(), /"event":"fall_(right|stand)"/, '넘어졌다가 그 자리에서 일으킴');
    assert.doesNotMatch(c.stderr(), /"event":"fall_return"/);
  } finally { c.p.kill(); }
});

// 교체 끝 = 서버가 기록한 완료 칸 (swapped, Codex VERIFY-AME2-C4 · C5): 자식은 머문 시간 · 끄는 시각을 재지 않는다.
// 완료 없는 off 는 옛 완료 칸을 실어도 100 % 아님 (같은 id 는 한 번).
test('고정 시뮬 배터리 교체는 완료 칸으로만: 칸 끝 off 는 100 % · 2 초 전 · 사람 끄기는 100 % 아님', { skip, timeout: 120000 }, async () => {
  const c = startChild(['--map', 'sim-empty', '--battery-start', '27'], { FH_SIM_FIXED: '1' });
  try {
    await c.until(() => true);
    let seq = 0, last = null;
    const trial = async (stayS, done) => {
      const slot = `slot-${seq}`;
      c.send({ t: 'event', kind: 'BATTERY_DRAIN', value: 27 });
      c.send({ t: 'charge', on: true, for_s: 10, slot, swapped: last, seq: ++seq });
      const on = await c.until((s) => s.battery_charging && s.charge_ack === seq, 5000);
      await new Promise((r) => setTimeout(r, stayS * 1000));
      if (done) last = slot;
      c.send({ t: 'charge', on: false, swapped: last, seq: ++seq });
      const off = await c.until((s) => !s.battery_charging && s.charge_ack === seq, 5000);
      return { on: on.battery_soc, off: off.battery_soc };
    };
    for (const stayS of [0.3, 3]) {   // 머문 시간과 무관
      const r = await trial(stayS, true);
      assert.ok(r.off >= 99.9, `완료 off (${stayS} 초): ${r.off} %`);
    }
    const early = await trial(1, false);   // 이른 중단 (앞 칸 완료 id 를 그대로 실음)
    assert.ok(early.off < 50, `2 초 전 끄기 ${early.off} %`);
    const human = await trial(0.3, false); // 사람 조종 전 끄기
    assert.ok(human.off < 50, `사람 끄기 ${human.off} %`);
  } finally { c.p.kill(); }
});

// Codex VERIFY-AME2-C5 막음 1: 앞 칸 완료가 다음 칸 on 에 실려 오면 앞 칸 완료를 먼저 쓴다 (100 %) · 같은 id 다시는 안 씀.
// 그 칸 on 을 받지 않은 새 자식 (재기동) 은 옛 완료 칸으로 100 % 를 만들지 않는다.
test('고정 시뮬 완료 칸은 한 번만: 다음 칸 on 에 실린 앞 칸 완료 100 % · 같은 id 다시 · 새 자식의 옛 id 는 100 % 아님', { skip, timeout: 60000 }, async () => {
  const c = startChild(['--map', 'sim-empty', '--battery-start', '15'], { FH_SIM_FIXED: '1' });
  try {
    await c.until(() => true);
    c.send({ t: 'charge', on: true, for_s: 10, slot: 'A', swapped: null, seq: 1 });
    await c.until((s) => s.battery_charging && s.charge_ack === 1, 5000);
    c.send({ t: 'charge', on: true, for_s: 10, slot: 'B', swapped: 'A', seq: 2 });
    const next = await c.until((s) => s.charge_ack === 2, 5000);
    assert.ok(next.battery_soc >= 99.9 && next.battery_charging, `다음 칸 on 의 앞 칸 완료 ${next.battery_soc} %`);
    c.send({ t: 'event', kind: 'BATTERY_DRAIN', value: 40 });
    c.send({ t: 'charge', on: false, swapped: 'A', seq: 3 });   // 재연결로 다시 온 같은 완료 칸
    const again = await c.until((s) => s.charge_ack === 3 && s.battery_soc < 50, 5000);
    assert.ok(again.battery_soc < 50, `같은 id 다시 ${again.battery_soc} %`);
  } finally { c.p.kill(); }
  const fresh = startChild(['--map', 'sim-empty', '--battery-start', '40'], { FH_SIM_FIXED: '1' });
  try {
    await fresh.until(() => true);
    fresh.send({ t: 'charge', on: false, swapped: 'A', seq: 1 });
    const s = await fresh.until((x) => x.charge_ack === 1, 5000);
    assert.ok(s.battery_soc < 50, `새 자식 옛 완료 ${s.battery_soc} %`);
  } finally { fresh.p.kill(); }
});
