// 로봇 자세 · 동작 단추 일곱과 손잡이 → 명령 낱말 규칙(PC 로봇 탭 screens/u4/robotu4.tsx · 폰 실기 조종 drive.tsx 가 함께 쓴다).
// 보내기는 rt.action(서버 길 하나) · 막음은 actiontrial 표(FACTORY_OFF 순정 확인 전 · LOWLEVEL 저수준 중 되는 것). 화면마다 다른 것은 꼴과 앞 조건(조종권 · 연결)뿐
import { useEffect, useState, type ReactNode } from 'react';
import type { ScreenAction } from '../../contracts/ts';
import type { Tok } from './serverdrive';
import { ASK_APPROVAL, SITTING_TEXT, type DupInspect, type Live } from './rt';
import { ACTION_NAMES, FACTORY_OFF, LOWLEVEL } from './screens/actiontrial';
import { eulReul } from './fake';

/** 자세 · 동작 단추 일곱(시안 순서 · 글 · 리모컨 조합 글 그대로) → 계약 ScreenAction 이름 */
export const ACTS: [ScreenAction['action'], string, string, ReactNode][] = [
  ['Sit', '앉기', 'R1+B', <><path d="M8 20v-6l-2-4 4-2 4 2v4h4v6" /><circle cx="10" cy="5" r="2" /></>],
  ['StandUp', '일어서기', 'START 중 안 됨', <><circle cx="12" cy="4.5" r="2" /><path d="M12 7v7M8 10h8M9 21l3-7 3 7" /></>],
  ['StandDown', '엎드리기', 'L2+A', <><path d="M3 18h18M6 14h12l-2-4H8z" /><path d="M12 3v5M9.5 6L12 8.5 14.5 6" /></>],
  ['Stretch', '기지개', 'R2+A', <><path d="M3 16c3-6 6-6 9-3s6 3 9-3" /><path d="M4 20h4M16 20h4" /></>],
  ['Hello', '악수', 'R2+B', <><path d="M7 11l3-3 4 1 3-2 3 3-6 6-3-2-2 1z" /><path d="M4 13l3-2" /></>],
  ['Heart', '하트', 'R2+Y', <path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" />],
  ['Greet', '인사', 'L1+A', <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a5 5 0 0 1-4-2l-2.5-3.5a1.5 1.5 0 0 1 2.4-1.8L8 14" />],
];

/** 하트 · 인사 「앉은 자세」 한 줄(정의는 actiontrial · 동작 시험도 씀) */
export { SIM_POSE_MS, SIM_POSE_NOTE, simPoseNote, useSimPoseNote } from './screens/actiontrial';

/** 시안 일어서기 「START 중 안 됨」 까닭 글 그대로 */
export const STANDUP_WHY = 'START 에서는 일어서기를 보낼 수 없습니다 · 앉은 뒤 「앉기」 를 다시 누르면 일어납니다';

/** 손잡이(팀장 11-28 17:33 · 키보드와 같은 배치): 왼쪽 = 이동(위 앞 · 아래 뒤 · 왼 · 오른 옆걸음), 오른쪽 = 돌기(왼 · 오른).
 *  한 손잡이는 큰 축 하나만 보낸다(대각은 더 크게 민 쪽). 문턱 0.3 아래는 0. 두 손잡이 조합 · 상한은 serverdrive 명령표가 판단 */
export function stickTok(side: 'L' | 'R', x: number, y: number): Tok[] {
  const on = (u: number) => shape(u, REAL_DEAD, 1, 1);   // 실기 = 켜짐/꺼짐(표 값) — 같은 문턱 식의 lo = hi = 1
  if (side === 'R') return on(-x) > 0 ? ['rotl'] : on(-x) < 0 ? ['rotr'] : [];
  if (Math.abs(y) >= Math.abs(x)) return on(-y) > 0 ? ['up'] : on(-y) < 0 ? ['down'] : [];
  return on(-x) > 0 ? ['left'] : on(-x) < 0 ? ['right'] : [];
}
/** 실기 손잡이 문턱(표 값 켜짐/꺼짐) */
export const REAL_DEAD = 0.3;
/** 문턱 · 최소값 대응(데모 · 실기 같은 식 · app-lx 11-28 22:59): |u| ≤ dead 는 0, 넘으면 부호 × [lo, hi] 에 curve(0..1) 대응(기본 직선). 실기 표 값은 lo = hi */
export function shape(u: number, dead: number, lo: number, hi: number, curve: (a: number) => number = (a) => a) {
  const a = Math.min(Math.abs(u), 1);
  if (a <= dead || hi <= 0) return 0;
  return Math.sign(u) * (lo + curve((a - dead) / (1 - dead)) * (hi - lo));
}

/** 앉기 · 엎드리기 뒤 쉬는 자세(웹이 마지막으로 접수받은 것 · 서버 posture 에 앉음이 없을 때 쓴다) */
export type RestPose = 'Sit' | 'StandDown' | null;
/** 지금 자세: 앉음 = 서버 SITTING 또는 앉기 접수 뒤(서버가 아직 UNKNOWN · 바뀌는 중 · 보고 없음일 때만), 엎드림 = 서버 LYING(보고가 없으면 엎드리기 접수 뒤).
 *  서버가 STANDING · LYING · SITTING 을 알리면 탭 기억보다 서버가 이김(043a4349 · 기억은 배포 전 서버 · 실기 순정 앉음 UNKNOWN 의 대신) */
const MEASURED = new Set(['STANDING', 'LYING', 'SITTING']);
export const restOf = (posture: string | null | undefined, rest: RestPose) => ({
  sitting: posture === 'SITTING' || (rest === 'Sit' && !MEASURED.has(posture ?? '')),
  lying: posture ? posture === 'LYING' : rest === 'StandDown',
});
export const REAL_LYING_WHY = '실기 엎드림 뒤 서기: 아직 서버가 막음 (START 저수준 중)';
export const STANDING_ALREADY = '이미 서 있습니다.';
/** 앉아 있는 동안 RiseSit 밖 모두를 막은 까닭(서버 WRONG_POSTURE 글과 같음) */
export const ACT_SITTING = SITTING_TEXT;
/** 「일어서기」 · 엎드린 뒤 다시 누른 「엎드리기」 가 보낼 명령(팀장 11/30 01:12 「L2+A 하면 엎드리기, 한 번 더 누르면 서기」 · app-lx 01:15 · 01:17 서버 기준).
 *  시뮬 · 데모 · 실기 같은 규칙: 앉음 → RiseSit, 엎드림 → StandUp. 실기 START(저수준)에서 엎드림 뒤 StandUp 만 서버가 막아 null(그때만 비활성 · REAL_LYING_WHY).
 *  서 있으면 null(서버 WRONG_POSTURE: StandUp 은 엎드림에서만). 자세 보고가 없으면(실기 순정) StandUp 을 보내고 서버가 판단. START 의 stand-from-fall 정책 명령은 아직 없음(정책 연결 대기) */
export function standCmd(realLow: boolean, posture: string | null | undefined, rest: RestPose): { cmd: ScreenAction['action'] | null; why: string } {
  const { sitting, lying } = restOf(posture, rest);
  if (sitting) return { cmd: 'RiseSit', why: '' };
  if (lying) return realLow ? { cmd: null, why: REAL_LYING_WHY } : { cmd: 'StandUp', why: '' };
  if (realLow) return { cmd: null, why: STANDUP_WHY };
  return posture == null ? { cmd: 'StandUp', why: '' } : { cmd: null, why: STANDING_ALREADY };
}
const GESTURE = new Set<ScreenAction['action']>(['Sit', 'Stretch', 'Hello', 'Heart', 'Greet']);
/** 자세 단추 규칙 한 벌(PC 로봇 탭 robotu4 · 폰 조종 drive 같이 씀): 쉬는 자세 기억 · 엎드리기 ↔ 일어서기 토글 · 앉은 뒤 RiseSit · 앉은 채 몸짓 막음.
 *  realLow = 실기 START(저수준) — 엎드림 뒤 서기만 막음(StandDown 을 다시 보내 서지 않음 · app-lx 01:21) */
/** 쉬는 자세 기억 자리(로봇마다 · 탭 안에서 새로 고침해도 남음 · app-lx 03:15 「앉은 채 새로 고침하면 일어서기가 UNKNOWN 에 막힘」). 저장소가 막히면 기억 없이 동작 */
export const REST_KEY = (id: string) => `foothold.rest.${id}`;
const readRest = (id?: string): RestPose => { if (!id) return null; try { const v = sessionStorage.getItem(REST_KEY(id)); return v === 'Sit' || v === 'StandDown' ? v : null; } catch { return null; } };
const writeRest = (id: string | undefined, v: RestPose) => { if (!id) return; try { if (v) sessionStorage.setItem(REST_KEY(id), v); else sessionStorage.removeItem(REST_KEY(id)); } catch { /* 막힘: 화면 기억만 */ } };
export function usePoseActs(realLow: boolean, posture: string | null | undefined, robotId?: string) {
  const [held, setHeld] = useState<{ id?: string; rest: RestPose }>(() => ({ id: robotId, rest: readRest(robotId) }));
  // 로봇을 바꾸면 그 로봇의 기억으로(앞 로봇의 앉음을 옮기지 않음)
  const rest = held.id === robotId ? held.rest : readRest(robotId);
  if (held.id !== robotId) setHeld({ id: robotId, rest });
  const setRest = (f: (r: RestPose) => RestPose) => { const v = f(rest); writeRest(robotId, v); setHeld({ id: robotId, rest: v }); };
  const st = standCmd(realLow, posture, rest), up = st.cmd, { sitting, lying } = restOf(posture, rest);
  /** 일어서기 · 엎드린 뒤 엎드리기(단추 이름도 「일어서기」) */
  const standish = (name: ScreenAction['action']) => name === 'StandUp' || (name === 'StandDown' && lying);
  return {
    up, lying, standish,
    /** 단추 글: 엎드린 뒤 「엎드리기」 = 「일어서기」 */
    label: (name: ScreenAction['action'], t: string) => (name === 'StandDown' && lying ? '일어서기' : t),
    /** 엎드린 동안 따로 둔 「일어서기」(StandUp) 칸은 숨김: L2+A 칸이 「일어서기」 가 되어 같은 명령(up)을 보내 두 단추가 같은 글 · 같은 동작이었음(실서버 live-0953 폰 K-04) */
    hidden: (name: ScreenAction['action']) => name === 'StandUp' && lying,
    /** 누른 단추 → 보낼 명령(null = 보낼 길 없음 · why) */
    sendOf: (name: ScreenAction['action']) => (standish(name) ? up : name),
    why: st.why,
    /** 일어설 길이 없을 때 · 앉은 채 몸짓(서버 WRONG_POSTURE)을 화면이 먼저 막는 까닭 */
    restWhy: (name: ScreenAction['action']) => (standish(name) ? (up ? '' : st.why) : sitting && GESTURE.has(name) ? ACT_SITTING : ''),
    /** 자세 보고 막음(postureWhy): 엎드린 뒤 엎드리기는 일어서기로 봄. 앉기 접수 뒤 UNKNOWN(시뮬 4d39d467 · 실기 순정 앉음 보고) 이면 일어서기(RiseSit)만 엶 (app-lx 11/30 01:47) */
    poseWhy: (name: ScreenAction['action']) => (standish(name) && up === 'RiseSit' && (posture === 'UNKNOWN' || posture === 'SITTING') ? '' : postureWhy(standish(name) ? 'StandUp' : name, posture)),
    /** 서버 접수 뒤 쉬는 자세 기억 */
    sent: (name: ScreenAction['action']) => setRest((r) => (standish(name) ? null : name === 'Sit' || name === 'StandDown' ? name : r)),
  };
}
/** 지금 누를 수 없는 동작(일어서기는 저수준 중 일어설 길(standCmd)이 없을 때만 막힘 · canStand 를 안 주면 옛 규칙: 저수준이면 막음) */
export const actOff = (name: ScreenAction['action'], lowlevel: boolean, canStand = false) => name === 'StandUp' ? lowlevel && !canStand : lowlevel ? !LOWLEVEL.has(name) : FACTORY_OFF.has(name);
/** 막은 까닭 한 줄(없으면 '') · 앞 조건(조종권 · 연결)은 부르는 화면이 먼저 본다 */
export function actWhy(name: ScreenAction['action'], lowlevel: boolean, canStand = false) {
  if (name === 'StandUp' && lowlevel) return canStand ? '' : STANDUP_WHY;
  if (lowlevel ? !LOWLEVEL.has(name) : FACTORY_OFF.has(name)) return `${ACTION_NAMES[name]}: ${lowlevel ? '저수준 제어 중에는 쓸 수 없음' : '순정 번호 확인 전'}`;
  return '';
}

/** 요청자 한 줄(폰 조종 · PC 로봇 탭 같은 글 · D11 A): 취소 중 → 넘겨받는 중 → 요청 · 남은 초 → 재요청 제한. 없으면 '' */
export const BUSY_TEXT = { take: '로봇 정지를 확인한 뒤 조종권을 받습니다.', give: '조종권을 넘기는 중입니다. 로봇 정지를 확인하고 있습니다.' };
const secsOf = (until: number, now: number) => Math.max(0, Math.ceil((until - now) / 1000));
export function requestLine(l: Pick<Live, 'outgoing' | 'busy' | 'cooldown' | 'holder'>, now: number) {
  return l.outgoing?.canceling ? '요청을 취소하는 중입니다.'
    : l.busy ? BUSY_TEXT[l.busy]
    : l.outgoing ? `${ASK_APPROVAL}. (${secsOf(l.outgoing.until, now)}초)`
    : l.cooldown > now ? `${secsOf(l.cooldown, now)}초 뒤 다시 요청할 수 있습니다.` : '';
}

/** 동작을 화면이 먼저 막는 까닭(lead 06:57 · PC 로봇 탭 · 폰 조종 같은 글 · 같은 차례: 조종권 → 연결 → 자세 → 동작별).
 *  자세: 엎드림이면 일어서기만, 앉음(SITTING)이면 RiseSit 만, 바뀌는 중 · UNKNOWN 이면 모두. 보고가 없으면(null) 막지 않고 서버가 판단 */
export const ACT_NEED_LEASE = '조종 시작 후 사용할 수 있습니다.', ACT_OFFLINE = '로봇과 서버 연결을 확인하세요.';
export const ACT_LYING = '엎드린 자세라 일어서기만 할 수 있습니다.', ACT_POSE_UNKNOWN = '자세가 바뀌는 중이거나 알 수 없어 동작을 막았습니다.';
export const postureWhy = (name: ScreenAction['action'], posture: string | null | undefined) =>
  posture === 'SITTING' ? (name === 'RiseSit' ? '' : ACT_SITTING) : posture === 'LYING' && name !== 'StandUp' ? ACT_LYING : posture === 'UNKNOWN' || posture === 'TRANSITIONING' ? ACT_POSE_UNKNOWN : '';

/** 「다시 시작」 확인 창 글(시안 u4_10 · 폰 실기 조종 u1 도 같은 글). 일어서기 = 잠금 해제(rt.unlock) 한 번 */
/** 이름이 한글로 끝나지 않으면 조사 앞 한 칸(시안 u4_10 · u1 「K-01 을 일으킬까요?」 · W98) */
export const RESTART_ASK = (name: string) => `${name}${/[가-힣]$/.test(name) ? '' : ' '}${eulReul(name)} 일으킬까요?`;
export const RESTART_TEXT = '그 자리에서 일어선 뒤 조종과 동작이 다시 켜집니다. 주변에 사람이 없는지 보세요.';
/** 폰 u1_6 은 시안 글 「스틱과 동작」(폰은 화면 스틱 · PC u4_10 은 「조종과 동작」 · GATE 208d5a68) */
export const RESTART_TEXT_PHONE = '그 자리에서 일어선 뒤 스틱과 동작이 다시 켜집니다. 주변에 사람이 없는지 보세요.';

/** 「다시 시작」 창이 묶이는 값: 연 때의 stop_gen · 조종권(lease). mine = 지금 내 조종권이고 연결이 열림 */
export type RestartNow = { mine: boolean; latched: boolean | null | undefined; gen: number | null | undefined; lease: string | null | undefined };
const same = (k: Pick<RestartNow, 'gen' | 'lease'> | null, c: RestartNow) => !!k && c.mine && c.latched !== false && c.gen === k.gen && c.lease === k.lease;
/** 「다시 시작」 확인 창 열림(reviewer H1): 연 때의 stop_gen · 조종권에 묶는다. 잠금 풀림 · stop_gen 바뀜 · 조종권 바뀜 · 연결 끊김이면 열림 자체를 닫고,
 *  「일어서기」 는 누르는 순간 저장소 값(now)으로 다시 봐서 같을 때만 unlock 을 보낸다 — 다른 곳에서 풀린 뒤 새 STOP 에 창이 저절로 다시 뜨지 않게.
 *  now 는 그리는 값이 아니라 저장소에서 바로 읽는 함수(서버 경유 rt.get · 직결 sim.get) */
export function useRestartAsk(now: () => RestartNow) {
  const [at, setAt] = useState<Pick<RestartNow, 'gen' | 'lease'> | null>(null);
  const live = same(at, now());
  useEffect(() => { if (at && !live) setAt(null); }, [at, live]);
  return {
    live,
    open: () => { const n = now(); setAt({ gen: n.gen, lease: n.lease }); },
    close: () => setAt(null),
    go: (unlock: () => void) => { const k = at; setAt(null); if (same(k, now())) unlock(); },
  };
}

/** 직결 조종 화면(simdrive · realdrive · PC 시뮬 탭 · 임무 실행 칸)의 「다시 시작」 확인 창 · 꼴은 .dv-ask(drive.css), 글은 u4_10 그대로.
 *  inline = 화면 위에 띄우지 않고 그 자리 줄에(PC 시뮬 탭 · 임무 실행 칸처럼 조종 판이 없는 곳) */
export function RestartAskBox({ name, cancel, go, inline }: { name: string; cancel: () => void; go: () => void; inline?: boolean }) {
  return <div className="dv-ask" role="dialog" aria-labelledby="restart-ask-t" data-restart-ask style={inline ? { position: 'static', transform: 'none', width: 'auto' } : undefined}>
    <b id="restart-ask-t">{RESTART_ASK(name)}</b><p>{RESTART_TEXT}</p>
    <div className="fh-row"><button type="button" className="btn" onClick={cancel}>취소</button>
      <button type="button" className="btn pri" data-restart-go onClick={go}>일어서기</button></div>
  </div>;
}

/** 중복 점검 확인(u9_8 · 서버 RUN_DUPLICATE_INSPECTION): 제목 · 지난 점검 끝 · 겹치지 않는 시각(이 기기 시각 HH:MM). 글 마디마다 한 덩이(영어 규칙 lang.en) */
const hhmm = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '--:--' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
export const dupText = (d: DupInspect) => ({ title: `같은 시나리오를 ${d.dup_inspect_min}분 안에 다시 점검합니다`, last: `지난 점검이 끝난 시각 ${hhmm(d.last_ended_at)}`, allowed: `겹치지 않고 시작할 수 있는 시각 ${hhmm(d.allowed_at)}` });
/** 임무 실행 칸(RunCtl)의 중복 점검 확인 창 · 꼴은 「다시 시작」 창(.dv-ask inline) 그대로. 취소 = 아무것도 보내지 않음 */
export function DupAskBox({ dup, cancel, go }: { dup: DupInspect; cancel: () => void; go: () => void }) {
  const t = dupText(dup);
  return <div className="dv-ask" role="alertdialog" aria-labelledby="dup-ask-t" data-dup-ask style={{ position: 'static', transform: 'none', width: 'auto' }}>
    <b id="dup-ask-t">{t.title}</b><p data-dup-last>{t.last}</p><p data-dup-allowed>{t.allowed}</p>
    <div className="fh-row"><button type="button" className="btn" data-dup-cancel onClick={cancel}>취소</button>
      <button type="button" className="btn pri" data-dup-go onClick={go}>그래도 시작</button></div>
  </div>;
}
