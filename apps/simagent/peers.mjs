// 같은 세계의 다른 시뮬 로봇을 이 장면에 보이기만 하는 몸으로 (팀장 11/28 22:22). 회피 주행은 범위 밖.
// 로봇마다 MuJoCo 가 따로 돈다 (simmgr 슬롯 = 에이전트 1 + 이 자식 1). 그래서 자식끼리 작은 파일로 자세를 나눈다:
//   simmgr 가 세계마다 폴더 하나 (FH_SIM_PEERS_DIR) 를 만들어 그 세계 슬롯에만 넘기고, 자식은 0.1 s 마다
//   자기 몸 자세를 <자기 id>.json 에 쓰고 (임시 파일 뒤 rename) 다른 파일을 읽어 미리 넣어 둔 mocap 몸에 옮긴다.
// 몸: mocap (관절 없음) · contype = conaffinity = 0 이라 물리에서 아무것도 밀지 않고 밀리지도 않는다.
// 정책 깊이 · 높이 · 걷는 면 주사 (mobile/sim) 는 몸 0 (월드) geom 만 보므로 정책 입력도 그대로다 (시험이 궤적으로 잰다).
// 장면 광선 (mj_multiRay · mj_ray, 몸 거르기 없이) 에는 잡힌다. 안 쓰는 몸은 바닥 아래 멀리 숨긴다.
import { readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PEER_MAX = 7; // FH_SIM_SLOTS 최대 8 − 자기
export const PEER_PERIOD_S = 0.1, PEER_STALE_S = 1.0, PEER_HIDE = [0, 0, -50];
const ID = /^[0-9A-Za-z-]{1,64}$/, FILE = /^([0-9A-Za-z-]{1,64})\.json$/, MAX_BYTES = 512;
// Go2 크기 (0.70 × 0.31 × 0.40 m) 를 두 상자로: 몸통 (머리 포함) · 다리 영역. 몸 원점 = 몸통 중심 (qpos 0..2).
const PARTS = [
  { name: 'trunk', size: '0.33 0.10 0.06', pos: '0 0 0', rgba: '0.15 0.15 0.17 1' },
  { name: 'legs', size: '0.24 0.155 0.13', pos: '0 0 -0.19', rgba: '0.45 0.46 0.5 1' },
];

export const peerName = (i) => `fh_peer_${i}`;

/** n 개 mocap 몸 (scene.xml 끝에 붙는 worldbody). 몸 · geom 번호는 Go2 · 월드 뒤라 기존 번호를 바꾸지 않는다 */
export function peerXml(n) {
  if (!(Number.isInteger(n) && n >= 0 && n <= PEER_MAX)) throw new Error(`peer 몸 수는 0~${PEER_MAX}: ${n}`);
  if (!n) return '';
  const bodies = Array.from({ length: n }, (_, i) => `<body name="${peerName(i)}" mocap="true" pos="${PEER_HIDE.join(' ')}">`
    + PARTS.map((p) => `<geom name="${peerName(i)}_${p.name}" type="box" size="${p.size}" pos="${p.pos}" rgba="${p.rgba}"`
      + ' group="1" contype="0" conaffinity="0" density="0"/>').join('') + '</body>').join('');
  return `<worldbody>${bodies}</worldbody>`;
}

/** 다른 로봇 자세 파일 읽기: 자기 · 오래된 것 (PEER_STALE_S) · 형식 틀린 것은 뺀다. id 순 (몸 배정이 흔들리지 않게), 최대 limit */
export function readPeers(dir, self, nowS, limit = PEER_MAX) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names.sort()) {
    const hit = FILE.exec(name);
    if (!hit || hit[1] === self) continue;
    let raw;
    try {
      const text = readFileSync(join(dir, name));
      if (text.length > MAX_BYTES) continue;
      raw = JSON.parse(text);
    } catch { continue; } // 지워지는 중 · 반쯤 쓴 파일 (rename 이라 없어야 하지만) 은 건너뜀
    const p = raw?.p, q = raw?.q, t = raw?.t;
    if (!Array.isArray(p) || p.length !== 3 || !Array.isArray(q) || q.length !== 4) continue;
    if (![t, ...p, ...q].every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
    if (nowS - t > PEER_STALE_S || t - nowS > PEER_STALE_S) continue;
    const norm = Math.hypot(...q);
    if (!(norm > 1e-6)) continue;
    out.push({ id: hit[1], p, q: q.map((v) => v / norm) });
    if (out.length >= limit) break;
  }
  return out;
}

/** 자기 자세 쓰기 (같은 폴더 임시 파일 → rename, 읽는 쪽은 반쯤 쓴 파일을 보지 않는다) */
export function writeSelf(dir, self, qpos, nowS) {
  const tmp = join(dir, `.${self}.tmp`);
  writeFileSync(tmp, JSON.stringify({ t: +nowS.toFixed(3), p: [qpos[0], qpos[1], qpos[2]], q: [qpos[3], qpos[4], qpos[5], qpos[6]] }));
  renameSync(tmp, join(dir, `${self}.json`));
}

/** 모형 안 peer mocap 번호 (이름 순서 그대로) */
export function peerMocapIds(mj, m, n) {
  return Array.from({ length: n }, (_, i) => {
    const body = mj.mj_name2id(m, mj.mjtObj.mjOBJ_BODY.value, peerName(i));
    const id = body < 0 ? -1 : m.body_mocapid[body];
    if (id < 0) throw new Error(`peer mocap 몸 없음: ${peerName(i)}`);
    return id;
  });
}

/** 자세 목록을 mocap 몸에 옮기고 남는 몸은 숨긴다. 다음 물리 걸음 (mj_step 의 운동학) 에서 geom 자리가 따라온다 */
export function applyPeers(d, ids, peers) {
  const pos = d.mocap_pos, quat = d.mocap_quat; // wasm 메모리가 자랄 수 있어 매번 새 view
  ids.forEach((id, i) => {
    const peer = peers[i];
    const p = peer ? peer.p : PEER_HIDE, q = peer ? peer.q : [1, 0, 0, 0];
    for (let k = 0; k < 3; k++) pos[id * 3 + k] = p[k];
    for (let k = 0; k < 4; k++) quat[id * 4 + k] = q[k];
  });
  return Math.min(peers.length, ids.length);
}

/**
 * 자식용 묶음. dir 없거나 몸 0 이면 null (예전과 같음).
 * tick(): PEER_PERIOD_S 마다 자기 쓰기 + 남 읽기 + 옮기기. 파일 오류는 경고만 (보이기만 하는 기능이라 물리를 멈추지 않는다)
 */
export function createPeers({ mj, sim, dir, self, bodies, now = () => Date.now() / 1000, warn = () => {} }) {
  if (!dir || !bodies) return null;
  if (!ID.test(self ?? '')) throw new Error('FH_SIM_PEER_ID 는 [0-9A-Za-z-] 1~64 자');
  const ids = peerMocapIds(mj, sim.m, bodies);
  let next = 0, shown = 0, warned = false;
  return {
    get shown() { return shown; },
    tick() {
      const t = now();
      if (t < next) return;
      next = t + PEER_PERIOD_S;
      try { writeSelf(dir, self, sim.d.qpos, t); warned = false; } catch (error) { if (!warned) { warned = true; warn('peer_write', error.code ?? String(error)); } }
      shown = applyPeers(sim.d, ids, readPeers(dir, self, t, ids.length));
    },
    close() { try { unlinkSync(join(dir, `${self}.json`)); } catch { /* 이미 없음 */ } },
  };
}
