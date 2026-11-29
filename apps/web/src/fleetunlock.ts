// 결정 78(조정 16:53 · 16:54): 관제 「모두 정지」 뒤 같은 자리 「모두 재개 (N 대)」. 확인 창 없음(lead 11/28 05:31 · 시뮬 · 데모만)
// 그 누름이 멈춘 로봇 전부 · 시뮬 · 데모 · 실기 같은 규칙(lead 17:13 · 조정 17:14). 예외는 STOP 확인이 안 된 실기(stop_applied false · null · LTE 중계 등)뿐 = 빼고 현장 폰 줄. 조종권: 이미 쥠 = 그대로 · 바로 받을 수 있음 = 받아서 하고 재개 확인 뒤 바로 반납 · 그 밖 = 「조종권 필요」 줄
// 계약 LeaseAction 에 'take' 값이 없음(rt.ts LeaseAction): 「바로 받을 수 있음」 = 쥔 사람 없음 · 서버 lease_actions 가 요청 · 취소 · 회수 · 돌려주기가 아님 · 조종 권한(driveBlock) 있음
// 로봇마다: (take) → unlock → 풀림 보고 → 0 입력 10 Hz 를 0.3 s 이상(에이전트 규칙) → resume → 답 + lease 프레임 holder RUN → 반납(그 전에 돌려주면 재개가 취소됨 · app-lx 17:08 · Codex c856e6f4 P1).
// 한 대가 실패하면 그 로봇만 멈추고 받은 조종권을 돌려줌 · 나머지는 그대로
import { RUN_END, driveBlock, type Robot, type User } from './fake';
import { holderOf, leaseNow, rt, runSay, stopReach } from './rt';
import { stopConfirmed } from './serverdrive';

export const NEED_LEASE = '조종권 필요 · 로봇 탭에서 재개';
export const NOT_OURS = '이 모두 정지가 건 잠금이 아님 · 모두 재개에서 빠짐';
export const FIELD_PHONE = '현장 폰에서 정지 · 잠금 풀기';
/** 로봇마다 결과 한 줄(모두 정지 결과 줄과 같은 꼴) */
export type FleetNote = { robot: string; name: string; text: string; tone: 'ok' | 'warn' | 'bad' };
const OTHER: readonly string[] = ['request', 'cancel', 'recall', 'return'];
/** 지금 바로 조종권을 받을 수 있는가. 서버 lease_actions 'take'(s20 · 결정 81)가 오면 그 값 · 그 전에는 쥔 사람 없음 · 요청/취소/회수/돌려주기 아님 · 조종 권한.
 *  s20 이 합쳐지면 `la === 'take' || (r.owner === user.id && la === 'none' && !holderOf(r))` 로 줄임(조정 17:18) */
export const canTake = (user: User, r: Robot) => { const la = leaseNow(r); return la === 'take' || (!holderOf(r) && !OTHER.includes(la ?? 'none') && !driveBlock(user, r)); };
export const isReal = (r: Robot) => r.sim !== true && r.demo !== true;

/** 부를 때마다 rt 최신 프레임으로 판정. go = 재개할 로봇(take = 조종권을 받아서) · no = 빼는 로봇과 까닭. 단추의 수 = go 수 */
export function resumePlan(user: User, robots: Robot[], sent?: Record<string, number | null>) {
  const go: { r: Robot; take: boolean }[] = [], no: { r: Robot; why: string }[] = [];
  for (const r of robots) {
    const l = rt.get(r.id), s = l.state;
    const ours = !sent || (sent[r.id] != null && l.stop?.n === sent[r.id] && !!l.stop.latched);   // 이 묶음이 보낸 STOP 이 건 잠금(새 세대 잠김을 이 소켓에서 받음)
    if (!ours) no.push({ r, why: NOT_OURS });
    else if (isReal(r) && s?.connection === 'ONLINE' && s.latched === true && stopReach(s) !== 'applied') no.push({ r, why: FIELD_PHONE });
    else if (!stopConfirmed(s)) no.push({ r, why: s?.connection !== 'ONLINE' ? '연결 끊김 · 상태 모름' : s.latched === false ? '잠기지 않음' : '정지 확인 전' });
    else if (l.lease) go.push({ r, take: false });
    else if (canTake(user, r)) go.push({ r, take: true });
    else no.push({ r, why: NEED_LEASE });
  }
  return { go, no };
}

/** 각 단계 답 기다림 상한 · 0 입력 간격(약 10 Hz) */
export const STEP_WAIT_MS = 5_000, ZERO_MS = 100;
/** 풀린 뒤 resume 전에 0 입력을 이어 보낼 최소 시간(에이전트 _safe · app-lx 17:08) */
export const ZERO_HOLD_MS = 300;

export function resumeAll(go: { r: Robot; take: boolean }[], note: (n: FleetNote) => void) {
  for (const { r, take } of go) {
    try { resumeOne(r, take, note); } catch (e) { note({ robot: r.id, name: r.name, text: `재개 실패 · ${String(e)}`, tone: 'bad' }); }
  }
}

function resumeOne(r: Robot, take: boolean, note: (n: FleetNote) => void) {
  const id = r.id, stopN = rt.get(id).stop?.n ?? null, fail0 = rt.get(id).fail?.seq ?? null;
  let end = false, step: 'take' | 'unlock' | 'zero' | 'resume' | 'running' = take ? 'take' : 'unlock', lease = rt.get(id).lease, runId = '', beat = 0, wait = 0, z0 = 0;
  const unwatch = rt.watch(id);   // 관제 탭은 조종 화면이 아니라 받은 lease 를 바로 돌려줌(rt watch · active) → 이 차례 동안만 조종 화면처럼 엶
  const arm = (why: string) => { clearTimeout(wait); wait = window.setTimeout(() => finish(why, 'warn'), STEP_WAIT_MS); };
  function finish(text: string, tone: FleetNote['tone']) {
    if (end) return; end = true; off(); clearTimeout(wait); clearInterval(beat);
    if (take && rt.get(id).lease) rt.release(id);   // 받은 조종권은 성공 · 실패 모두 바로 돌려줌(lease.release)
    unwatch();
    note({ robot: id, name: r.name, text, tone });
  }
  function unlock() {
    step = 'unlock'; arm('잠금 해제 확인 안 옴');
    rt.unlock(id, (why) => { if (why) finish(`잠금 풀기 거절 · ${why}`, 'bad'); });
  }
  function zero() {
    if (end) return;
    rt.cmd(id, [0, 0]);
    const l = rt.get(id);
    if (step !== 'zero' || l.state?.latched !== false || !l.zeroed) return;
    if (!z0) z0 = rt.now();   // 풀린 뒤 실제로 보낸 첫 0
    if (rt.now() - z0 >= ZERO_HOLD_MS) {   // 0 을 0.3 s 이상 보낸 뒤 · 마지막 0 바로 다음 resume
      step = 'resume'; arm('재개 답 안 옴'); clearInterval(beat);   // resume 뒤에는 0 을 더 보내지 않음(임무 주행과 겹치지 않게)
      if (rt.run(id, 'resume', { run_id: runId }) === false) finish('잠금 풀림 · 재개를 보내지 못했습니다(조종권 · 연결)', 'bad');
    }
  }
  function check() {
    if (end) return;
    const l = rt.get(id);
    if (l.stop && l.stop.n !== stopN) return finish('STOP 으로 멈춤', 'warn');   // 새 STOP(받은 lease 가 stop 기록을 비우는 것은 새 STOP 이 아님)
    if (step === 'running') {   // resume 접수 뒤(app-lx 17:19 · models.py RunStatus): 다시 돎을 본 뒤에만 반납 · 그 사이 조종권이 임무로 넘어가도 괜찮음
      const q = l.runReq, run = l.state?.run;
      // 전달 뒤 에이전트 거절(state.run_result REJECTED → rt runReq rejected) = 거절과 까닭(시간 넘김 아님 · Codex c856e6f4 P2)
      if (q?.op === 'resume' && q.run_id === runId && q.phase === 'rejected') return finish(`잠금 풀림 · 재개 거절 · ${runSay(q.code ?? '', r.name)}`, 'bad');
      // 반납 = 서버 lease 프레임이 holder RUN(임무가 조종권을 쥠)을 알린 뒤에만. 그 전에 돌려주면 lease null → STOP 이 되어 재개가 취소됨(Codex c856e6f4 P1 · app-lx 17:31)
      if (l.holder?.type === 'RUN') return finish('재개함', 'ok');
      if (run?.run_id !== runId) return;
      if (RUN_END.has(run.status)) return finish(`재개 접수 · 임무 끝남(${run.status})`, 'warn');
      // PAUSED 그대로(STOPPED_BY_USER · 배터리 등) = 조종권을 쥔 채 까닭만 알림 · PREPARING · WAIT_CONFIRM = 아직 · 둘 다 계속 지켜봄(반납하면 재개가 취소될 수 있음)
      if (run.status === 'PAUSED' && (run.wait_reason || run.fail_code)) { clearTimeout(wait); note({ robot: id, name: r.name, text: `재개 접수 · 멈춤 그대로 · ${run.wait_reason ?? run.fail_code} · 조종권은 쥔 채`, tone: 'warn' }); }
      return;
    }
    if (step === 'take') {
      if (l.lease) { lease = l.lease; return unlock(); }
      if (l.fail && l.fail.seq !== fail0) return finish(`조종권 받기 거절 · ${l.fail.text}`, 'bad');
      return;
    }
    if (l.lease !== lease) return finish('조종권이 바뀌어 재개는 보내지 않았습니다', 'warn');
    if (step === 'unlock') {
      if (l.state?.latched !== false) return;
      const run = l.state.run?.status === 'PAUSED' ? l.state.run : null;
      if (!run) return finish('잠금 풀림', 'ok');
      runId = run.run_id; step = 'zero'; arm('잠금 풀림 · 중립 확인 못 해 재개는 보내지 않았습니다');
      beat = window.setInterval(zero, ZERO_MS); return zero();
    }
    if (step === 'resume') {
      const q = l.runReq;
      if (!q || q.op !== 'resume' || q.run_id !== runId || q.phase === 'sending') return;
      if (q.phase === 'rejected') return finish(`잠금 풀림 · 재개 거절 · ${runSay(q.code ?? '', r.name)}`, 'bad');
      step = 'running'; clearTimeout(wait); wait = window.setTimeout(() => { if (!end) note({ robot: id, name: r.name, text: '재개 접수 · 임무 실행 확인 기다리는 중 · 조종권은 쥔 채', tone: 'warn' }); }, STEP_WAIT_MS); return check();
    }
  }
  const off = rt.subscribe(check);
  if (take) { arm('조종권 받기 답 안 옴'); rt.take(id, false); } else unlock();
}
