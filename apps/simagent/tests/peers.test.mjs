// 같은 세계 다른 시뮬 로봇 보이기 (peers.mjs). 앞 셋은 자산 없이, 뒤는 FH_SIM_SRC 로 실제 MuJoCo 장면 · 자식 프로세스를 잰다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { applyPeers, peerMocapIds, peerXml, readPeers, writeSelf, PEER_HIDE, PEER_MAX } from '../peers.mjs';
import { loadWorld } from '../world.mjs';

const simSrc = process.env.FH_SIM_SRC;
const skip = simSrc ? false : 'FH_SIM_SRC 없음';
const MAP = 'collapsed-house-v2';
const here = fileURLToPath(new URL('../', import.meta.url));
const folder = () => mkdtempSync(join(tmpdir(), 'fh-peers-'));
const qpos = (x, y, z, yaw) => [x, y, z, Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)];

test('읽기: 자기 · 오래된 것 · 형식 틀린 것 · 임시 파일은 빼고 id 순', () => {
  const dir = folder();
  try {
    writeSelf(dir, 'me', qpos(1, 1, .3, 0), 100);
    writeSelf(dir, 'b-robot', qpos(2, 3, .31, 1), 100);
    writeSelf(dir, 'a-robot', qpos(4, 5, .32, 0), 99.5);
    writeSelf(dir, 'old', qpos(9, 9, .3, 0), 98.5); // 1.5 s 전
    writeFileSync(join(dir, 'bad.json'), '{"t":100,"p":[1,2],"q":[1,0,0,0]}');
    writeFileSync(join(dir, 'nan.json'), '{"t":100,"p":[1,2,null],"q":[1,0,0,0]}');
    writeFileSync(join(dir, '.x.tmp'), '{"t":100,"p":[1,2,3],"q":[1,0,0,0]}');
    writeFileSync(join(dir, 'big.json'), JSON.stringify({ t: 100, p: [1, 2, 3], q: [1, 0, 0, 0], pad: 'x'.repeat(600) }));
    const peers = readPeers(dir, 'me', 100);
    assert.deepEqual(peers.map((p) => p.id), ['a-robot', 'b-robot']);
    assert.deepEqual(peers[1].p, [2, 3, .31]);
    assert.ok(Math.abs(Math.hypot(...peers[1].q) - 1) < 1e-12);
    assert.equal(readPeers(dir, 'me', 100, 1).length, 1, '몸 수만큼만');
    assert.deepEqual(readPeers(join(dir, 'none'), 'me', 100), [], '폴더 없음 = 다른 로봇 없음');
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.tmp')), ['.x.tmp'], 'writeSelf 는 임시 파일을 남기지 않음');
  } finally { rmSync(dir, { recursive: true }); }
});

test('몸 배정 고정: 폴더 순서와 상관없이 id 순, 몸이 모자라면 앞 id 부터', () => {
  const dir = folder();
  try {
    const ids = ['K-07', 'K-03', 'K-05', 'K-01', 'K-06', 'K-02', 'K-04', 'K-10', 'K-09', 'K-08'];
    ids.forEach((id, i) => writeSelf(dir, id, qpos(i, 0, .3, 0), 100));
    assert.deepEqual(readPeers(dir, 'K-05', 100).map((p) => p.id), ['K-01', 'K-02', 'K-03', 'K-04', 'K-06', 'K-07', 'K-08']);
    assert.deepEqual(readPeers(dir, 'K-05', 100, 2).map((p) => p.id), ['K-01', 'K-02']);
  } finally { rmSync(dir, { recursive: true }); }
});

test('다른 세계 폴더의 로봇은 읽지 않음', () => {
  const a = folder(), b = folder();
  try {
    writeSelf(a, 'r1', qpos(1, 1, .3, 0), 50);
    writeSelf(b, 'r2', qpos(2, 2, .3, 0), 50);
    assert.deepEqual(readPeers(a, 'r3', 50).map((p) => p.id), ['r1']);
    assert.deepEqual(readPeers(b, 'r3', 50).map((p) => p.id), ['r2']);
  } finally { rmSync(a, { recursive: true }); rmSync(b, { recursive: true }); }
});

test('peerXml: 0 이면 빈 글 · 몸마다 충돌 끔 · 최대 수 넘으면 거절', () => {
  assert.equal(peerXml(0), '');
  const xml = peerXml(2);
  assert.equal((xml.match(/mocap="true"/g) ?? []).length, 2);
  assert.equal((xml.match(/contype="0" conaffinity="0"/g) ?? []).length, 4);
  assert.throws(() => peerXml(PEER_MAX + 1));
});

test('장면: 옮긴 자세를 몸이 따라가고 광선에 잡히며 남는 몸은 숨음', { skip, timeout: 60000 }, async () => {
  const w = await loadWorld({ simSrc, mapId: MAP, seed: 1, peerBodies: 3 });
  try {
    const { mj, sim } = w, ids = peerMocapIds(mj, sim.m, 3);
    const q = sim.d.qpos, [x, y] = [q[0], q[1]];
    const shown = applyPeers(sim.d, ids, [{ id: 'p', p: [x + 2, y, .32], q: [1, 0, 0, 0] }]);
    assert.equal(shown, 1);
    await w.run(0.02);
    const trunk = mj.mj_name2id(sim.m, mj.mjtObj.mjOBJ_GEOM.value, 'fh_peer_0_trunk');
    const g = sim.d.geom_xpos;
    assert.ok(Math.abs(g[trunk * 3] - (x + 2)) < 1e-9 && Math.abs(g[trunk * 3 + 1] - y) < 1e-9, `peer 몸통 ${g[trunk * 3]}, ${g[trunk * 3 + 1]}`);
    const hidden = mj.mj_name2id(sim.m, mj.mjtObj.mjOBJ_GEOM.value, 'fh_peer_2_trunk');
    assert.equal(sim.d.geom_xpos[hidden * 3 + 2], PEER_HIDE[2]);
    // 몸 거르기 없는 장면 광선: 로봇 앞 1.2 m 높이 0.32 에서 +x 로 쏘면 peer 몸통 뒷면 (x+2−0.33) 에 맞는다
    const hit = new mj.IntBuffer(1);
    const dist = mj.mj_ray(sim.m, sim.d, [x + 0.8, y, .32], [1, 0, 0], [0, 1, 0, 0, 0, 0], true, -1, hit, null);
    assert.ok(Math.abs(dist - (2 - 0.33 - 0.8)) < 1e-6, `광선 거리 ${dist}`);
    assert.equal(hit.GetView()[0], trunk);
    hit.delete();
  } finally { w.dispose(); }
});

test('물리 · 정책 입력 불변: 앞에 peer 를 겹쳐 둬도 같은 씨앗 궤적이 몸 없을 때와 같음', { skip, timeout: 180000 }, async () => {
  const walk = async (bodies) => {
    const w = await loadWorld({ simSrc, mapId: MAP, seed: 3, peerBodies: bodies });
    try {
      if (bodies) {
        const q = w.sim.d.qpos;
        // 걷는 길 위 (앞 0.4 m) 와 몸 자리 그 자체에 하나씩: 충돌 · 깊이 · 높이 주사가 보면 궤적이 달라진다
        applyPeers(w.sim.d, peerMocapIds(w.mj, w.sim.m, bodies), [{ p: [q[0] + .4, q[1], q[2]], q: [1, 0, 0, 0] }, { p: [q[0], q[1], q[2]], q: [1, 0, 0, 0] }]);
      }
      await w.run(2.0, [0.6, 0, 0]);
      return Array.from(w.sim.d.qpos);
    } finally { w.dispose(); }
  };
  const plain = await walk(0), withPeers = await walk(2);
  assert.ok(Math.hypot(plain[0] - withPeers[0], plain[1] - withPeers[1]) === 0, `궤적 차 ${plain[0] - withPeers[0]}, ${plain[1] - withPeers[1]}`);
  assert.deepEqual(withPeers, plain);
});

function startChild(env) {
  const p = spawn(process.execPath, ['child.mjs', '--map', MAP], { cwd: here, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const states = [];
  createInterface({ input: p.stdout }).on('line', (line) => states.push(JSON.parse(line)));
  const until = async (pred, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const s = states.findLast(pred); if (s) return s; await new Promise((r) => setTimeout(r, 50)); }
    throw new Error('시간 초과: ' + pred);
  };
  const exited = new Promise((r) => p.on('exit', r));
  return { p, states, until, exited };
}

test('자식 둘 (같은 세계 폴더): 서로의 자세를 쓰고 읽어 하나씩 보임 · 자기는 넣지 않음 · 끝나면 자기 파일 지움', { skip, timeout: 90000 }, async () => {
  const dir = folder();
  const a = startChild({ FH_SIM_PEERS_DIR: dir, FH_SIM_PEER_ID: 'robot-a', FH_SIM_PEER_BODIES: '7' });
  const b = startChild({ FH_SIM_PEERS_DIR: dir, FH_SIM_PEER_ID: 'robot-b', FH_SIM_PEER_BODIES: '7' });
  try {
    const sa = await a.until((s) => s.peers_shown === 1);
    const sb = await b.until((s) => s.peers_shown === 1);
    assert.ok(sa && sb);
    const fileA = JSON.parse(readFileSync(join(dir, 'robot-a.json')));
    const last = a.states.at(-1);
    assert.ok(Math.hypot(fileA.p[0] - last.x, fileA.p[1] - last.y) < 0.05, 'robot-a 파일 = robot-a 몸 자리');
    assert.deepEqual(readPeers(dir, 'robot-a', Date.now() / 1000).map((p) => p.id), ['robot-b'], 'robot-a 는 자기를 peer 로 넣지 않음');
    a.p.stdin.end();
    await a.exited;
    assert.equal(existsSync(join(dir, 'robot-a.json')), false, '정상 종료하면 자기 파일 지움');
    await b.until((s) => s.peers_shown === 0, 5000);
  } finally { a.p.kill(); b.p.kill(); rmSync(dir, { recursive: true }); }
});

test('자식: peer 설정이 없으면 예전과 같음 (peers_shown 칸 없음)', { skip, timeout: 60000 }, async () => {
  const c = startChild({});
  try {
    const s = await c.until(() => true);
    assert.equal('peers_shown' in s, false);
  } finally { c.p.kill(); }
});
