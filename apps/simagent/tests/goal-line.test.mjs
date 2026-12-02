// 찍은 목표 'goal' 줄 (부모 mujoco_bridge/goal.py, AME-2): MuJoCo 없이 stub world 로.
// 살아 있는 0 아닌 cmd 가 같이 있을 때만 정책 입력이 목표로 바뀌고, cmd 없이 · STOP 뒤에는 쓰이지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));
const loader = new URL('./stub/loader.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('goal line drives the policy input only with a live command', async () => {
  const p = spawn(process.execPath, ['--import', loader, 'child.mjs'], { cwd: here, env: { ...process.env, STUB_AME2: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const send = (m) => p.stdin.write(JSON.stringify(m) + '\n');
  const steps = [];
  let buf = '', resumed = null;
  p.stderr.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.startsWith('STUBCMD ')) steps.push({ ...JSON.parse(line.slice(8)), phase }); }
  });
  let phase = 'boot';
  const ready = new Promise((resolve) => createInterface({ input: p.stdout }).on('line', (l) => {
    const s = JSON.parse(l);
    if (!resumed) { resumed = true; send({ t: 'resume' }); }
    if (s.stop_requested === false) resolve();
  }));
  try {
    await ready;
    const goal = { t: 'goal', x: 1, y: 2, yaw: 0.5 };
    phase = 'goal-only';
    for (let k = 0; k < 8; k++) { send(goal); await sleep(40); }
    phase = 'goal+cmd';
    for (let k = 0; k < 10; k++) { send({ t: 'cmd', v: [0.4, 0, 0] }); send(goal); await sleep(40); }
    phase = 'cleared';
    send({ t: 'goal', clear: true });
    for (let k = 0; k < 6; k++) { send({ t: 'cmd', v: [0.4, 0, 0] }); await sleep(40); }
    phase = 'stopped';
    send({ t: 'stop' }); send({ t: 'cmd', v: [0.4, 0, 0] }); send(goal);
    await sleep(200);
  } finally { p.kill(); }
  const isGoal = (s) => s.cmd.length === 4 && s.cmd[0] === 101 && s.cmd[1] === 2;
  assert.ok(!steps.filter((s) => s.phase === 'goal-only').some(isGoal), 'goal without a command never moves the body');
  assert.ok(steps.filter((s) => s.phase === 'goal+cmd').some(isGoal), 'goal with a live command becomes the policy input');
  const cleared = steps.filter((s) => s.phase === 'cleared');
  assert.ok(cleared.length && !cleared.slice(2).some(isGoal), 'cleared goal is not used');
  assert.ok(!steps.filter((s) => s.phase === 'stopped').slice(1).some(isGoal), 'STOP drops the goal');
});
