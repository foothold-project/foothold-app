// 결정 78(조정 16:53 · 16:54): 관제 「모두 정지」 뒤 같은 자리 「모두 재개 (N 대)」. 확인 창 없음(lead 11/28 05:31 · 시뮬 · 데모만)
// 그 누름이 멈춘 로봇 전부 · 시뮬 · 데모 · 실기 같은 규칙(lead 17:13 · 조정 17:14). 예외는 STOP 확인이 안 된 실기(stop_applied false · null · LTE 중계 등)뿐 = 빼고 현장 폰 줄. 조종권: 이미 쥠 = 그대로 · 바로 받을 수 있음 = 받아서 하고 재개 확인 뒤 바로 반납 · 그 밖 = 「조종권 필요」 줄
// 계약 LeaseAction 에 'take' 값이 없음(rt.ts LeaseAction): 「바로 받을 수 있음」 = 쥔 사람 없음 · 서버 lease_actions 가 요청 · 취소 · 회수 · 돌려주기가 아님 · 조종 권한(driveBlock) 있음
// 로봇마다: (take) → unlock(이 STOP 이 건 세대만) → 풀림 보고 → 0 입력 10 Hz 를 0.3 s 이상(에이전트 규칙) → resume → 답 → 다시 돎.
// 이어 가기는 사람 USER lease 로 돎(05-API §6.5 · RUN lease 를 다시 잡지 않음 · app-lx 17:49) → 재개 뒤에도 조종권을 쥔 채 0 입력(heartbeat = cmd)을 이어 보냄. 돌려주면 lease 마감 15 s 뒤 멈춤.
// 재개 뒤 반납은 사람이 「돌려주기」 로만 · 재개 전 실패와 임무 끝은 받은 조종권을 바로 돌려줌.
// 한 대가 실패하면 그 로봇만 멈추고 받은 조종권을 돌려줌 · 나머지는 그대로
import { RUN_END, driveBlock, type Robot, type User } from './fake';
import { holderOf, leaseNow, rt, runSay, serverTakes, stopReach } from './rt';
import { stopConfirmed } from './serverdrive';

export const NEED_LEASE = '조종권 필요 · 로봇 탭에서 재개';
export const NOT_OURS = '이 모두 정지가 건 잠금이 아님 · 모두 재개에서 빠짐';
export const NEWER = '그 뒤 다른 STOP 이 걸림 · 모두 재개에서 빠짐';
/** A3 (팀장 11/29 19:10): 재개한 임무는 탭을 떠나도 계속(서버가 hidden 에서 lease 를 임무 RUN 으로 넘김) · 직접 조종하던 로봇만 섬 */
export const TAB_NOTE = '탭을 떠나도 임무는 계속 갑니다 · 직접 조종하던 로봇만 멈춤';
export const FIELD_PHONE = '조종 시작으로 잠금 풀기';   // 팀장 12/06 Go2 X: 「현장 폰에서」 대신 그 로봇의 「조종 시작」 (REQ-AUDIT-1508 2)
/** 로봇마다 결과 한 줄(모두 정지 결과 줄과 같은 꼴) */
export type FleetNote = { robot: string; name: string; text: string; tone: 'ok' | 'warn' | 'bad'; /** 재개 뒤 조종권을 쥔 채(「돌려주기」 단추) */ held?: true };
const OTHER: readonly string[] = ['request', 'cancel', 'recall', 'return'];
/** 지금 바로 조종권을 받을 수 있는가. 서버 lease_actions 'take'(s20 · 결정 81)가 오면 그 값 · 그 전에는 쥔 사람 없음 · 요청/취소/회수/돌려주기 아님 · 조종 권한.
 *  s20 이 합쳐지면 `la === 'take' || (r.owner === user.id && la === 'none' && !holderOf(r))` 로 줄임(조정 17:18) */
export const canTake = (user: User, r: Robot) => { const la = leaseNow(r); return la === 'take' || (!serverTakes() && !holderOf(r) && !OTHER.includes(la ?? 'none') && !driveBlock(user, r)); };   // 새 서버(serverTakes · D11b 6fed83ec)면 'take' 만
export const isReal = (r: Robot) => r.sim !== true && r.demo !== true;

/** 부를 때마다 rt 최신 프레임으로 판정. go = 재개할 로봇(take = 조종권을 받아서) · no = 빼는 로봇과 까닭. 단추의 수 = go 수 */
export function resumePlan(user: User, robots: Robot[], sent?: Record<string, number | null>) {
  const go: { r: Robot; take: boolean }[] = [], no: { r: Robot; why: string }[] = [];
  for (const r of robots) {
    const l = rt.get(r.id), s = l.state;
    // 이 묶음이 보낸 STOP 이 건 잠금 = 그 STOP 뒤 처음 받은 잠김 세대(rt stop.gen). 지금 세대가 더 새로우면(다른 화면 STOP · 에이전트가 올림) 빠짐(Codex 2bf41b7d P1)
    const ours = !sent || (sent[r.id] != null && l.stop?.n === sent[r.id] && !!l.stop.latched && l.stop.gen != null);
    if (!ours) no.push({ r, why: NOT_OURS });
    else if (sent && s?.stop_gen !== l.stop!.gen) no.push({ r, why: NEWER });
    else if (isReal(r) && s?.connection === 'ONLINE' && s.latched === true && stopReach(s) !== 'applied') no.push({ r, why: FIELD_PHONE });
    else if (!stopConfirmed(s)) no.push({ r, why: s?.connection !== 'ONLINE' ? '연결 끊김 · 상태 모름' : s.latched === false ? '잠기지 않음' : '정지 확인 전' });
    else if (l.lease) go.push({ r, take: false });
    else if (canTake(user, r)) go.push({ r, take: true });
    else no.push({ r, why: NEED_LEASE });
  }
  return { go, no };
}

/** 각 단계 답 기다림 상한 · 0 확인 간격(보냄은 rt keep 틱 하나 · 이 모듈은 보내지 않음) */
export const STEP_WAIT_MS = 5_000, ZERO_MS = 100;
/** 다시 돎 = 이 상태 · wait_reason 없음(app-lx 17:19) */
const GOING = new Set(['MOVING', 'AT_WAYPOINT', 'PERFORMING']);
/** resume 접수 뒤 다시 돎을 기다리는 상한 · 넘으면 확인만 멈추고 조종권 · 0 입력은 그대로(reviewer 17:46 낮음 2 · 조정 17:50) */
export const RUN_WAIT_MS = 10_000;
export const HELD = '재개함 · 조종권은 내가 쥔 채(임무 중) · 끝나면 돌려주기';
export const NO_RUN_HOLD = '재개 접수 · 다시 돎 확인 못 함 · 조종권은 쥔 채 · 상태 확인 뒤 돌려주기';
/** 풀린 뒤 resume 전에 0 입력을 이어 보낼 최소 시간(에이전트 _safe · app-lx 17:08) */
export const ZERO_HOLD_MS = 300;

export function resumeAll(go: { r: Robot; take: boolean }[], note: (n: FleetNote) => void) {
  for (const { r, take } of go) {
    try { resumeOne(r, take, note); } catch (e) { note({ robot: r.id, name: r.name, text: `재개 실패 · ${String(e)}`, tone: 'bad' }); }
  }
}

function resumeOne(r: Robot, take: boolean, note: (n: FleetNote) => void) {
  const id = r.id, stopN = rt.get(id).stop?.n ?? null, gen0 = rt.get(id).stop?.gen ?? null, fail0 = rt.get(id).fail?.seq ?? null;
  let hold = 0, end = false, gen = gen0, step: 'take' | 'unlock' | 'zero' | 'resume' | 'running' = take ? 'take' : 'unlock', lease = rt.get(id).lease, runId = '', beat = 0, wait = 0, z0 = 0;
  // 관제 탭은 조종 화면이 아니라 받은 lease 를 바로 돌려줌 → rt.keep = 이 차례(와 재개 뒤 쥔 채) 동안 조종 화면처럼 엶 + 화면이 없으면 rt 가 0 을 보냄(cmd = 조종권 심장 박동 · app-lx 18:04).
  // 0 · 입력을 보내는 곳은 로봇마다 rt 하나(화면이 열리면 그 화면 입력 고리) · 이 모듈은 cmd 를 보내지 않음(같은 lease 두 보냄 → seq 어긋남 · 0 과 움직임 번갈아)
  const unwatch = rt.keep(id);
  const arm = (why: string) => { clearTimeout(wait); wait = window.setTimeout(() => finish(why, 'warn'), STEP_WAIT_MS); };
  function finish(text: string, tone: FleetNote['tone']) {
    if (end) return; end = true; off(); clearTimeout(wait); clearTimeout(hold); clearTimeout(beat);
    if (take && rt.get(id).lease) rt.release(id);   // 받은 조종권은 성공 · 실패 모두 바로 돌려줌(lease.release)
    unwatch();
    note({ robot: id, name: r.name, text, tone });
  }
  // 재개 뒤: 조종권을 쥔 채(rt keep 틱이 0 을 이어 보냄) 확인 고리만 끝냄. 조종권이 사라지면(사람 「돌려주기」 · 서버 회수) keep 을 풂 = 0 도 끝
  function keep(text: string, tone: FleetNote['tone']) {
    if (end) return; end = true; off(); clearTimeout(wait); clearTimeout(hold); clearTimeout(beat);
    // 쥔 채 그 임무를 계속 지켜봄: 끝나면(COMPLETED · FAILED · CANCELED) 이 차례가 받은 조종권은 돌려줌(USER lease 는 서버가 임무 끝에 거두지 않음 · Codex 88f4c870 P2)
    const gone = rt.subscribe(() => {
      const l = rt.get(id), run = l.state?.run;
      if (take && l.lease === lease && run?.run_id === runId && RUN_END.has(run.status)) {   // 이 차례가 받은 그 lease 만(사람이 원래 쥔 것 · 그 뒤 새로 받은 것은 그대로 · reviewer F5)
      note({ robot: id, name: r.name, text: `임무 끝남(${run.status}) · 받은 조종권을 돌려줌`, tone: 'ok' }); rt.release(id); return; }
      if (!l.lease) { gone(); unwatch(); }
    });
    note({ robot: id, name: r.name, text, tone, held: true });
  }
  function unlock() {
    step = 'unlock'; arm('잠금 해제 확인 안 옴');
    if (gen != null && rt.get(id).state?.stop_gen !== gen) return finish(NEWER, 'warn');   // 이 STOP 이 건 세대만 풂(unlock 은 지금 stop_gen 을 실음)
    rt.unlock(id, (why) => { if (why) finish(`잠금 풀기 거절 · ${why}`, 'bad'); });
  }
  // 풀린 뒤 0 이 0.3 s 이어졌는지 본다(보냄은 rt). 마지막 보낸 cmd 가 0 이 아니면(화면 입력) 처음부터
  function zero() {
    if (end || step !== 'zero') return;
    const l = rt.get(id), c = rt.lastCmd(id);
    beat = window.setTimeout(zero, ZERO_MS);
    if (l.state?.latched !== false || !l.zeroed || c.at == null || !c.zero || rt.now() - c.at > ZERO_HOLD_MS) { z0 = 0; return; }
    if (!z0) z0 = c.at;   // 풀린 뒤 실제로 보낸 첫 0
    if (rt.now() - z0 >= ZERO_HOLD_MS) {   // 0 을 0.3 s 이상 보낸 뒤 resume
      clearTimeout(beat); step = 'resume'; arm('재개 답 안 옴');
      if (rt.run(id, 'resume', { run_id: runId }) === false) finish('잠금 풀림 · 재개를 보내지 못했습니다(조종권 · 연결)', 'bad');
    }
  }
  function check() {
    if (end) return;
    const l = rt.get(id);
    if (l.stop && l.stop.n !== stopN) return finish('STOP 으로 멈춤', 'warn');   // 새 STOP(받은 lease 가 stop 기록을 비우는 것은 새 STOP 이 아님)
    // 풀기 전: 지금 잠김 세대가 이 STOP(받을 때 넘김 STOP 이면 그 세대)보다 새로우면(다른 화면 STOP · 에이전트가 올림) 풀지 않음(Codex 2bf41b7d P1). 받는 중(take)에는 넘김 STOP 이 오므로 보지 않음
    if (step === 'unlock' && gen != null && l.state?.latched !== false && l.state?.stop_gen !== gen) return finish(NEWER, 'warn');
    if (step === 'running') {   // resume 접수 뒤(app-lx 17:19 · models.py RunStatus): 다시 돎 = 조종권 쥔 채 끝(반납 없음) · 임무 끝 = 반납
      const q = l.runReq, run = l.state?.run;
      // 전달 뒤 에이전트 거절(state.run_result REJECTED → rt runReq rejected) = 거절과 까닭(시간 넘김 아님 · Codex c856e6f4 P2)
      if (q?.op === 'resume' && q.run_id === runId && q.phase === 'rejected') return finish(`잠금 풀림 · 재개 거절 · ${runSay(q.code ?? '', r.name)}`, 'bad');
      if (run?.run_id !== runId) return;
      if (GOING.has(run.status) && !run.wait_reason) return keep(HELD, 'ok');   // USER lease 로 돎 · 반납 없음(app-lx 17:49)
      if (RUN_END.has(run.status)) return finish(`재개 접수 · 임무 끝남(${run.status})`, 'warn');
      // PAUSED 그대로(STOPPED_BY_USER · 배터리 등) = 조종권을 쥔 채 까닭만 알림 · PREPARING · WAIT_CONFIRM = 아직 · 둘 다 계속 지켜봄(반납하면 재개가 취소될 수 있음)
      if (run.status === 'PAUSED' && (run.wait_reason || run.fail_code)) { clearTimeout(wait); note({ robot: id, name: r.name, text: `재개 접수 · 멈춤 그대로 · ${run.wait_reason ?? run.fail_code} · 조종권은 쥔 채`, tone: 'warn' }); }
      return;
    }
    if (step === 'take') {
      // 받음 = 서버가 넘김 STOP(stop_ref)을 확인한 뒤에만 lease 를 줌(05-API §10.5). 그 STOP 이 올린 세대는 이 차례의 것 → 그 세대로 다시 맞춤(Codex 88f4c870 P1)
      if (l.lease) { lease = l.lease; const s = l.state; if (gen != null && s?.latched === true && s.stop_applied === true && s.stop_gen === gen + 1) gen = s.stop_gen; return unlock(); }   // 넘김 STOP 은 한 세대(+1) · 서버 STOP 적용 확인(stop_applied). 더 올랐거나 에이전트가 올린 잠금(stop_applied false)은 unlock() 에서 NEWER
      if (l.fail && l.fail.seq !== fail0) return finish(`조종권 받기 거절 · ${l.fail.text}`, 'bad');
      return;
    }
    if (l.lease !== lease) return finish('조종권이 바뀌어 재개는 보내지 않았습니다', 'warn');
    if (step === 'unlock') {
      if (l.state?.latched !== false) return;
      const run = l.state.run?.status === 'PAUSED' ? l.state.run : null;
      if (!run) return finish('잠금 풀림', 'ok');
      runId = run.run_id; step = 'zero'; arm('잠금 풀림 · 중립 확인 못 해 재개는 보내지 않았습니다');
      return zero();
    }
    if (step === 'resume') {
      const q = l.runReq;
      if (!q || q.op !== 'resume' || q.run_id !== runId || q.phase === 'sending') return;
      if (q.phase === 'rejected') return finish(`잠금 풀림 · 재개 거절 · ${runSay(q.code ?? '', r.name)}`, 'bad');
      step = 'running'; clearTimeout(wait);
      // 10 s 안에 다시 돎이 안 보이면: 확인(구독 · 타이머)만 멈춤 · 조종권 · 0 입력 그대로. rt.watch 는 조종권이 사라질 때까지 둠(풀면 leave = 반납)
      hold = window.setTimeout(() => keep(NO_RUN_HOLD, 'warn'), RUN_WAIT_MS); wait = window.setTimeout(() => { if (!end) note({ robot: id, name: r.name, text: '재개 접수 · 임무 실행 확인 기다리는 중 · 조종권은 쥔 채', tone: 'warn' }); }, STEP_WAIT_MS); return check();
    }
  }
  const off = rt.subscribe(check);
  if (take) { arm('조종권 받기 답 안 옴'); rt.take(id, false); } else unlock();
}
