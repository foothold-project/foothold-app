// MuJoCo · ONNX 없는 world (TTL 길 시험용, tests/ttl-stub.test.mjs). 정책 걸음은 STUB_STEP_MS 만큼 기다린 뒤 물리 4 걸음 (sim_t +0.02 s).
const STEP_MS = Number(process.env.STUB_STEP_MS || 0);
export async function loadWorld() {
  const d = { qpos: new Float64Array(19), qvel: new Float64Array(18), qfrc_actuator: new Float64Array(18), ctrl: new Float64Array(12) };
  d.qpos[2] = 0.32; d.qpos[3] = 1;
  const sim = {
    d, m: { opt: { timestep: 0.005 } }, t: 0, cmd: [0, 0, 0], linB: [0, 0, 0], angB: [0, 0, 0], I2M: Array.from({ length: 12 }, (_, i) => i),
    physStep() {}, hold() {}, cancelPolicyStep() {}, clearPolicyState() {}, reset() { this.t = 0; },
    // 몸에 들어간 명령: 걸음이 cmd 를 읽는 순간 (기다리기 전) 의 벽시계 ms 와 함께 stderr 로 적는다 (ttl-stub 이 맞댄다)
    async step() {
      process.stderr.write(`STUBCMD ${JSON.stringify({ at: Date.now(), cmd: Array.from(this.cmd) })}\n`);
      if (STEP_MS) await new Promise((r) => setTimeout(r, STEP_MS));
      for (let k = 0; k < 4; k++) this.physStep(); this.t += 0.02;
    },
  };
  return { sim, mj: { mj_step() {} }, upright: () => 1, baseHeight: () => 0.32, dispose() {}, command: (v) => v.slice(), policy: { model: 'stub' },
    // STUB_AME2=1: 찍은 목표 줄 시험 (tests/goal-line.test.mjs). 몸에 들어간 값이 목표에서 왔는지 길이 4 와 x+100 으로 알아본다
    goalCommand: process.env.STUB_AME2 === '1' ? (g) => [100 + g.x, g.y, Math.sin(g.yaw), Math.cos(g.yaw)] : null };
}
export function carryBody() {} // 걷기 정책 바꾸기 (world.mjs) 자리만
