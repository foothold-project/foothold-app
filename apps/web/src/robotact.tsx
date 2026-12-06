// 로봇 자세 · 동작 단추 일곱과 손잡이 → 명령 낱말 규칙(PC 로봇 탭 screens/u4/robotu4.tsx · 폰 실기 조종 drive.tsx 가 함께 쓴다).
// 보내기는 rt.action(서버 길 하나). 걷기 모드 · 제어(순정 · 저수준) · 자세로는 막지 않음(팀장 12/01 00:09 · 할 수 있는지는 로봇 쪽이 판단 · 거절은 서버 답 글). 화면마다 다른 것은 꼴과 앞 조건(조종권 · 연결)뿐
import { useEffect, useState, type ReactNode } from 'react';
import type { ScreenAction } from '../../contracts/ts';
import type { Tok } from './serverdrive';
import { ASK_APPROVAL, type DupInspect, type Live } from './rt';
import { eulReul } from './fake';

/** 자세 · 동작 단추 일곱(시안 순서 · 글 · 리모컨 조합 글 그대로) → 계약 ScreenAction 이름.
 *  일어서기(StandUp) = L2+A(팀장 12/02 15:20 「일어서기 단추는 L2+A 인데 안 적혀 있다」 · 리모컨 L2+A 가 엎드리기 · 서기를 오감 · 옛 W186 빈 글을 대신함) · 앉은 뒤 일어서기(RiseSit)만 R1+B */
export const ACTS: [ScreenAction['action'], string, string, ReactNode][] = [
  ['Sit', '앉기', 'R1+B', <><path d="M8 20v-6l-2-4 4-2 4 2v4h4v6" /><circle cx="10" cy="5" r="2" /></>],
  ['StandUp', '일어서기', 'L2+A', <><circle cx="12" cy="4.5" r="2" /><path d="M12 7v7M8 10h8M9 21l3-7 3 7" /></>],
  ['StandDown', '엎드리기', 'L2+A', <><path d="M3 18h18M6 14h12l-2-4H8z" /><path d="M12 3v5M9.5 6L12 8.5 14.5 6" /></>],
  ['Stretch', '기지개', 'R2+A', <><path d="M3 16c3-6 6-6 9-3s6 3 9-3" /><path d="M4 20h4M16 20h4" /></>],
  ['Hello', '악수', 'R2+B', <><path d="M7 11l3-3 4 1 3-2 3 3-6 6-3-2-2 1z" /><path d="M4 13l3-2" /></>],
  ['Heart', '하트', 'R2+Y', <path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" />],
  ['Greet', '인사', 'L1+A', <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a5 5 0 0 1-4-2l-2.5-3.5a1.5 1.5 0 0 1 2.4-1.8L8 14" />],
];

/** 손잡이(팀장 11-28 17:33 · 키보드와 같은 배치): 왼쪽 = 이동(위 앞 · 아래 뒤 · 왼 · 오른 옆걸음), 오른쪽 = 돌기(왼 · 오른).
 *  왼쪽 대각선은 앞뒤 · 옆 두 축 함께(팀장 12/05 19:46 · 시뮬과 같게 · 명령표 left+up 등). 축마다 문턱 0.3 아래는 0. 두 손잡이 조합 · 상한은 serverdrive 명령표가 판단 */
export function stickTok(side: 'L' | 'R', x: number, y: number): Tok[] {
  const on = (u: number) => shape(u, REAL_DEAD, 1, 1);   // 실기 = 켜짐/꺼짐(표 값) — 같은 문턱 식의 lo = hi = 1
  if (side === 'R') return on(-x) > 0 ? ['rotl'] : on(-x) < 0 ? ['rotr'] : [];
  const f = on(-y), s = on(-x);
  return [...(f > 0 ? ['up'] : f < 0 ? ['down'] : []), ...(s > 0 ? ['left'] : s < 0 ? ['right'] : [])] as Tok[];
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
/** 「일어서기」 · 엎드린 뒤 다시 누른 「엎드리기」 가 보낼 명령(팀장 11/30 01:12 「L2+A 하면 엎드리기, 한 번 더 누르면 서기」): 앉음 → RiseSit, 그 밖 → StandUp.
 *  모드 · 제어 · 자세로 막지 않음(팀장 12/01 00:09): 서 있을 때 · START 중에도 보내고 로봇 쪽이 판단(거절은 서버 답 글) */
export const standCmd = (posture: string | null | undefined, rest: RestPose): ScreenAction['action'] => (restOf(posture, rest).sitting ? 'RiseSit' : 'StandUp');
/** 자세 단추 규칙 한 벌(PC 로봇 탭 robotu4 · 폰 조종 drive 같이 씀): 쉬는 자세 기억 · 엎드리기 ↔ 일어서기 토글 · 앉은 뒤 RiseSit. 막음 없음 */
/** 쉬는 자세 기억 자리(로봇마다 · 탭 안에서 새로 고침해도 남음 · app-lx 03:15 「앉은 채 새로 고침하면 일어서기가 UNKNOWN 에 막힘」). 저장소가 막히면 기억 없이 동작 */
export const REST_KEY = (id: string) => `foothold.rest.${id}`;
export const readRest = (id?: string): RestPose => { if (!id) return null; try { const v = sessionStorage.getItem(REST_KEY(id)); return v === 'Sit' || v === 'StandDown' ? v : null; } catch { return null; } };
export const writeRest = (id: string | undefined, v: RestPose) => { if (!id) return; try { if (v) sessionStorage.setItem(REST_KEY(id), v); else sessionStorage.removeItem(REST_KEY(id)); } catch { /* 막힘: 화면 기억만 */ } };
export function usePoseActs(posture: string | null | undefined, robotId?: string) {
  const [held, setHeld] = useState<{ id?: string; rest: RestPose }>(() => ({ id: robotId, rest: readRest(robotId) }));
  // 로봇을 바꾸면 그 로봇의 기억으로(앞 로봇의 앉음을 옮기지 않음)
  const rest = held.id === robotId ? held.rest : readRest(robotId);
  if (held.id !== robotId) setHeld({ id: robotId, rest });
  const setRest = (f: (r: RestPose) => RestPose) => { const v = f(rest); writeRest(robotId, v); setHeld({ id: robotId, rest: v }); };
  const up = standCmd(posture, rest), { lying, sitting } = restOf(posture, rest);
  /** 일어서기 · 엎드린 뒤 엎드리기(단추 이름도 「일어서기」) · 앉은 뒤 다시 누른 앉기(팀장 12/06 05:46 조종 행렬 「앉은 상태에서 앉기 다시 누름 = 일어섬」.
   *  순정 SDK Sit 은 앉은 몸에 다시 보내도 서지 않아, 엎드리기 토글과 같이 RiseSit 을 보낸다. START 실행기는 Sit · RiseSit 이 같은 R1+B 라 같은 결과) */
  const standish = (name: ScreenAction['action']) => name === 'StandUp' || (name === 'StandDown' && lying) || (name === 'Sit' && sitting);
  return {
    up, lying, standish,
    /** 단추 글: 엎드린 뒤 「엎드리기」 = 「일어서기」 */
    label: (name: ScreenAction['action'], t: string) => (name === 'StandDown' && lying ? '일어서기' : t),
    /** 엎드린 동안 따로 둔 「일어서기」(StandUp) 칸은 숨김: L2+A 칸이 「일어서기」 가 되어 같은 명령(up)을 보내 두 단추가 같은 글 · 같은 동작이었음(실서버 live-0953 폰 K-04) */
    hidden: (name: ScreenAction['action']) => name === 'StandUp' && lying,
    /** 누른 단추 → 보낼 명령 */
    sendOf: (name: ScreenAction['action']) => (standish(name) ? up : name),
    /** 서버 접수 뒤 쉬는 자세 기억 */
    sent: (name: ScreenAction['action']) => setRest((r) => (standish(name) ? null : name === 'Sit' || name === 'StandDown' ? name : r)),
    /** 에이전트가 앉기 · 엎드리기를 거절 · 실패 · 멈춤으로 끝내면 접수 때 적은 쉬는 자세 기억을 지움(Codex 12/06 17:3x: Sit MOVING · 자세 UNKNOWN 뒤
     *  다시 누른 「앉기」 가 RiseSit 을 보냄). 서버가 SITTING · LYING 을 알리면 그쪽이 이김은 그대로 */
    failed: (name: string | undefined, status: string | undefined) => {
      if ((name === 'Sit' || name === 'StandDown') && (status === 'REJECTED' || status === 'FAILED' || status === 'STOPPED')) setRest((r) => (r === name ? null : r));
    },
  };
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

/** 동작을 화면이 먼저 막는 까닭(PC 로봇 탭 · 폰 조종 같은 글 · 같은 차례: 조종권 → 연결). 모드 · 제어 · 자세는 보지 않음(팀장 12/01 00:09) */
export const ACT_NEED_LEASE = '조종 시작 후 사용할 수 있습니다.', ACT_OFFLINE = '로봇과 서버 연결을 확인하세요.';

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
/** plain · primary: 놓인 화면의 단추 꼴 (기록 보고서 = 시안 btns · btnp). 없으면 옛 조종 화면 btn */
export function RestartAskBox({ name, cancel, go, inline, plain = 'btn', primary = 'btn pri' }: { name: string; cancel: () => void; go: () => void; inline?: boolean; plain?: string; primary?: string }) {
  return <div className="dv-ask" role="dialog" aria-labelledby="restart-ask-t" data-restart-ask style={inline ? { position: 'static', transform: 'none', width: 'auto' } : undefined}>
    <b id="restart-ask-t">{RESTART_ASK(name)}</b><p>{RESTART_TEXT}</p>
    <div className="fh-row"><button type="button" className={plain} onClick={cancel}>취소</button>
      <button type="button" className={primary} data-restart-go onClick={go}>일어서기</button></div>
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
