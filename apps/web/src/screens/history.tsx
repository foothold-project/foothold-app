// 기록 탭·서랍 «최근 사건»·알림 종(01 LG-01·02·04·05, 02 F-LG·F-COM-03, 03 UX §5.5, 05 §8 · S2 /events·/notifications).
// 목록·범위·문장은 서버 값 그대로: 화면은 필터를 요청 매개변수로 넘길 뿐 다시 거르거나 문장을 짓지 않는다(운영 관리자 범위도 서버가 정함).
// 이 요청들이 실패·지연돼도 머리줄·STOP·조종 화면은 그대로다 · 오류는 이 칸 안에만 쓴다.
import { plainCodes, rawCodes } from '../rawcode';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { EmptyArt } from '../emptyart';
import type { Event as Ev, EventList, NotificationList, Notification, NotificationsRead } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import { idleSim, myRobots, simName, toRobots, type Robot, type Tone } from '../fake';
import { Chip, Line, inApp, type Ctx } from '../screens';
import './history.css';
import { Empty } from '../empty';
import { Clip } from './records';
import { RunReport } from './runreport';
import { later } from '../later';
import { langPref, useLang, type Lang } from '../lang';
import { enMessage } from '../evmsg';
import { actionName } from '../actioncopy';
import { TOAST_LEAVE_MS, TOAST_MS, isleLine, readLocalBell, useIslandFeed, useIslandRobots, useLocalBell, useToast } from '../proto/toasts';
import { latchNoteBody, latchNoteTitle } from '../stopcopy';
import { soundFor } from '../alertsound';
import { phoneNotifyNotes } from '../phonenotify';
import { RELOAD_MS, transient } from './field-settings';
// PC 기록 화면(시안 u8)은 기록 탭을 열 때 받는다(11-29 가볍게: 머리줄 알림 종 Bell 이 이 파일에 있어 관제 묶음에 실림)
const HistoryU8 = later(() => import('./historyu8').then((m) => m?.HistoryU8), ['history']);
import { PhoneHistory } from './phonehistory';

/** 분류 7종(02 F-LG-01) · '' = 전체 */
const KINDS: [Ev['category'] | '', string][] = [['', '전체'], ['RUN', '임무'], ['ROUTE', '이탈'], ['LINK', '연결'], ['LEASE', '조종권'], ['APPROVAL', '결재'], ['SAFETY', '안전'], ['ACCOUNT', '계정']];
export const KIND_NAME = Object.fromEntries(KINDS) as Record<string, string>;
const TONE: Record<string, Tone> = { INFO: 'ok', WARN: 'warn', ERROR: 'bad' };
/** 현지 날짜·시각 10/20 14:02(브라우저 시간대) */
export function when(at: string) {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.toTimeString().slice(0, 5)}`;
}
/** ISO 시각 → 마이크로초(서버는 µs 까지 보냄 · 24시간 경계를 서버와 같은 정밀도로 비교) */
const micros = (iso: string) => Date.parse(iso) * 1000 + Number((/\.(\d+)/.exec(iso)?.[1] ?? '').padEnd(6, '0').slice(3, 6));
/** 표시 시각 = 서버 문장 접두와 같은 규칙(event_messages.py): robot_at 이 있고 0 ≤ at − robot_at ≤ 24시간(양 끝 포함)이면 로봇 발생 시각, 아니면 서버가 받은 at.
 *  끊긴 동안 쌓였다가 늦게 온 사건도 CSV 문장과 같은 시각으로 보인다(10-20 조정 결정 A) */
export function stamp(e: Pick<Ev, 'at' | 'robot_at'>) {
  if (!e.robot_at) return e.at;
  const d = micros(e.at) - micros(e.robot_at);
  return d >= 0 && d <= 86_400_000_000 ? e.robot_at : e.at;
}
/** 서버 문장 맨 앞 «HH:MM » 시각 접두를 뗀다 · 시각은 stamp 의 현지 날짜·시각으로 따로 보인다(서버 접두는 시간대·날짜가 화면과 다를 수 있음, 10-20 조정 결정 B).
 *  그 밖에는 화면 말만 바꾼다(U5·U9): 시뮬 로봇 기본 이름의 16진 id → «시뮬 로봇 N», 빈 이유(서버 «확인되지 않음») → «이유 없음». CSV 는 서버 문장 그대로 */
export const sentence = (m: string) => m.replace(/^\d\d:\d\d /, '').replace(/시뮬 ([0-9a-f]{8})(?![0-9a-f])/g, (_, h: string) => simName(h)).replace(/이유: 확인되지 않음/g, '이유 없음');
/** 서버가 문장을 모르는 로봇 사건 코드(event_messages.py AGENT_EVENT «{robot}에서 사건 {code}이(가) 기록되었습니다.») → 한국어. 표에 없으면 «기타 사건» */
const AGENT_EVENT: Record<string, string> = {
  PHONE_LEASE_TAKEN: '폰에서 조종권을 받았습니다.', PHONE_LEASE_RELEASED: '폰 조종권을 반납했습니다.', PHONE_LEASE_REQUESTED: '폰에서 조종권을 요청했습니다.',
  PHONE_LEASE_ACCEPTED: '폰 조종권 요청이 받아들여졌습니다.', PHONE_LEASE_DECLINED: '폰 조종권 요청이 거절되었습니다.', PHONE_LEASE_TIMEOUT: '폰 조종권 요청 시간이 지났습니다.',
  PHONE_LEASE_CANCELED: '폰 조종권 요청이 취소되었습니다.', PHONE_LEASE_ACQUIRE_LIMIT: '폰 조종권 요청이 너무 잦아 거절했습니다.',
  // 임무 실행 보고(에이전트 scenario_run · contracts RunStarted · RunWaypoint*). 데모 · 시뮬 · 실기 로봇이 모두 보냄. 5195 GET /events 6000 건 중 AGENT_EVENT 의 93 %(W6 1130 u8_1 「기타 사건」)
  RUN_STARTED: '임무 실행을 시작했습니다.', RUN_WAYPOINT_ARRIVED: '임무 지점에 도착했습니다.', RUN_WAYPOINT_RECORDED: '임무 지점의 작업 결과를 기록했습니다.',
  RUN_WAYPOINT_SKIPPED: '임무 지점을 건너뛰었습니다.',
};
/** 그 문장이면 바꾼 글과 코드, 아니면 null */
export function told(m: string) {
  const x = /^(.*)에서 사건 (\S+)이\(가\) 기록되었습니다\.$/.exec(sentence(m));
  return x ? { text: `${x[1]}: ${AGENT_EVENT[x[2]] ?? '기타 사건'}`, code: x[2] } : null;
}
/** 알림 본문: 영어면 S8 message_code + message_params 로 지은 글(translate="no"), 아니면 서버 글(sentence). 제목은 사전(lang.en) */
/** 정지 잠금 알림(W184 · message_code STOP_LATCHED): 제목 · 본문을 message_params(robot · actor)로 짓는다 · 섬과 종 줄이 같은 꼴. 영어는 evmsg 문장을 첫 « · » 로 나눔. 로봇 이름이 없으면 null(서버 글 그대로) */
export function latchNote(x: Pick<Notification, 'message_code' | 'message_params'>, l: Lang): { robot: string; title: string; body: string } | null {
  const p = x.message_params, robot = p?.robot == null ? '' : String(p.robot);
  if (x.message_code !== 'STOP_LATCHED' || !robot) return null;
  const actor = p?.actor == null || p.actor === '' ? null : String(p.actor), t = l === 'en' ? enMessage(x.message_code, p) : null;
  if (!t) return { robot, title: latchNoteTitle(sentence(robot)), body: latchNoteBody(actor) };
  const i = t.indexOf(' · ');
  return { robot, title: t.slice(0, i), body: t.slice(i + 3) };
}
const noteSaid = (x: Notification, l: Lang) => {
  const t = l === 'en' ? enMessage(x.message_code, x.message_params) : null;
  const raw = rawCodes(x.body);
  return t != null ? <span data-bell-said translate="no">{t}</span> : <><span data-bell-said>{bodyBesides(x.title, plainCodes(sentence(x.body)))}</span>{raw.length > 0 && <details className="lbl" data-rawcode><summary>상세</summary><span className="mono">{raw.join(' · ')}</span></details>}</>;
};
/** 종 한 줄의 제목 · 본문(정지 잠금 알림은 섬과 같은 latchNote 꼴) */
const latchRow = (x: Notification, l: Lang) => { const n = latchNote(x, l);
  return <span className="fh-grow" style={WRAP}>{n ? <><b translate="no">{n.title}</b> <span data-bell-said translate="no">{n.body}</span></> : <><b>{x.title}</b> {noteSaid(x, l)}</>}</span>; };
/** 알림 본문에서 제목과 같은 말을 뺀다(W182 · 「관절 온도 경고 K-03 관절 온도 경고 · 61 °C.」 → 제목 「관절 온도 경고」 + 본문 「K-03 · 61 °C.」).
 *  본문 안에 제목 글이 그대로 있을 때만 그 한 곳을 빼고, 남은 빈칸 · 앞뒤 가운뎃점을 고른다. 없으면 본문 그대로 · 서버 글은 바꾸지 않음(보이는 것만) */
export function bodyBesides(title: string, body: string) {
  const t = title.trim();
  if (!t || !body.includes(t)) return body;
  return body.replace(t, ' ').replace(/\s+([·.,])/g, (_, p: string) => (p === '·' ? ' ·' : p)).replace(/\s{2,}/g, ' ')
    .replace(/^[\s·]+/, '').replace(/[\s·]+$/, '').replace(/(\s·)+/g, ' ·').trim();
}
/** 화면에 보일 사건 글. 동작 요청은 예전 기록에도 같은 안내를 쓰고, 영어는 message_code/params 로 옮긴다. */
export function evText(e: Ev, l: Lang = langPref()) {
  if (e.message_code === 'GO2_ACTION' || e.code === 'GO2_ACTION') {
    const old = /^(.*)님이 (.*) 동작 시험 (\w+)을 요청했습니다\. 실제 동작 완료 확인 아님\.$/.exec(sentence(e.message));
    const person = e.message_params?.person ?? old?.[1];
    const robot = e.message_params?.robot ?? old?.[2];
    const action = e.message_params?.action ?? e.data?.action ?? old?.[3];
    if (typeof person === 'string' && typeof robot === 'string') {
      if (l === 'en') return enMessage('GO2_ACTION', { person, robot: sentence(robot).replace('시뮬 로봇 ', 'Sim robot '), action: String(action ?? '') })!;
      const name = actionName(action);
      return `${person}님이 ${sentence(robot)}에 ${name ? `${name} 동작` : '동작'}을 요청했습니다. 동작이 끝났는지는 확인되지 않았습니다.`;
    }
  }
  const x = l === 'en' && e.message_code !== 'AGENT_EVENT' ? enMessage(e.message_code, e.message_params) : null;
  if (x != null) return x.replace(/시뮬 ([0-9a-f]{8})(?![0-9a-f])/g, (_, h: string) => simName(h).replace('시뮬 로봇', 'Sim robot'));
  return told(e.message)?.text ?? plainCodes(sentence(e.message));   // 원시 코드(LINK_DROP …) → 사람 말 · 코드는 상세에(rawcode.ts)
}
const WRAP = { minWidth: 0, overflowWrap: 'anywhere' } as const;
/** 등급 알약 = 기호 + 글(색만으로 구분 0): ■위험 · ▲주의 · ⓘ정보(옅은 알약, U8-10 시안 낱말). 분류는 회색 글.
 *  INFO 는 «정상»의 증거가 아니다: 서버는 심각도 없이 온 audit 을 INFO 로 저장한다(STOP_CONFIRM_FAILED · PHONE_LEASE_TIMEOUT 등). 실패류 코드면 «주의» */
export const SEV: Record<string, [Tone | 'info', string, string]> = { WARN: ['warn', '▲', '주의'], ERROR: ['bad', '■', '위험'], INFO: ['info', 'ⓘ', '정보'] };
export const FAILED = /_(FAILED|REJECTED|DENIED|TIMEOUT)$/;
export const sevOf = (e: Ev) => (e.severity === 'INFO' && FAILED.test(e.code ?? '') ? SEV.WARN : SEV[e.severity] ?? ['off', '?', '알 수 없음']);
const Sev = ({ e }: { e: Ev }) => {
  const x = sevOf(e);
  return <span className="hs-sev" data-tone={x[0]}><span aria-hidden="true">{x[1]}</span><span>{x[2]}</span></span>;
};
/** 분류: 작은 회색 글(색 없음 · 빨강은 오류·정지만 뜻하게) */
const Kind = ({ e }: { e: Ev }) => <span className="hs-kind" data-kind={e.category}>{KIND_NAME[e.category] ?? '기타'}</span>;
/** 서버가 저장한 문장. 서버가 모르는 로봇 사건이면 코드 원문은 접힌 상세에만 */
/** plain = 접지 않음(로봇 탭 점검 상세 · 팀장 20:03): 코드는 줄 아래 작은 글(Row code)에 이미 있어 「상세」 접힘을 두지 않음 */
const Said = ({ e, plain = false }: { e: Ev; plain?: boolean }) => { const t = told(e.message), l = useLang(), x = evText(e, l), raw = t ? [e.code || t.code] : rawCodes(e.message);
  return <><span className="fh-wide" translate={l === 'en' ? 'no' : undefined}>{x}</span>{raw.length > 0 && !plain && <details className="lbl" data-rawcode><summary>상세</summary><span className="mono">{raw.join(' · ')}</span></details>}</>; };
/** 사진 사건: PHOTO_STORED = 썸네일(누르면 원본 크기), 못 받으면 글로. PHOTO_STORE_FAILED = 사진 없음(성공처럼 보이지 않게). 이미지는 늦게 받아도 표·STOP 을 막지 않는다 */
function Photo({ e }: { e: Ev }) {
  const [big, setBig] = useState(false), [bad, setBad] = useState(false), id = e.data?.photo_id;
  if (e.code === 'PHOTO_STORE_FAILED') return <span className="fh-why" data-photo="failed">사진 저장 실패 · 사진 없음</span>;
  if (e.code !== 'PHOTO_STORED') return null;
  if (typeof id !== 'string' || !id || bad) return <span className="fh-why" data-photo="bad">사진을 불러오지 못함</span>;
  return <button type="button" className="hs-photo" data-photo={big ? 'big' : 'thumb'} aria-label={big ? '사진 작게 보기' : '사진 원본 보기'} aria-expanded={big} onClick={() => setBig(!big)}>
    <img src={api.photoUrl(id, !big)} alt="찍은 사진" loading="lazy" decoding="async" onError={() => setBad(true)} /></button>;
}
/** 묶음 범위 «10/30 17:27~17:30»(같은 날이면 뒤는 시각만). lo·hi = 묶인 사건 중 표시 시각(stamp)이 가장 이른·늦은 것 */
const span = (a: Ev, b: Ev) => { const x = when(stamp(a)), y = when(stamp(b)); return x.split(' ')[0] === y.split(' ')[0] ? `${x}~${y.split(' ')[1]}` : `${x}~${y}`; };
/** 한 줄 = 한 사건(서랍 «최근 사건»·«최근 문제»): 위 = 심각도 + 문장, 아래 = 시각 · 분류(· 묶은 수). 좁은 서랍에서도 문장이 시각 밑으로 떨어지지 않게 */
const Row = ({ e, n = 1, lo, hi, code = false }: { e: Ev; n?: number; lo?: Ev; hi?: Ev; code?: boolean }) => <li className="hs-item"><span className="hs-said"><Sev e={e} /><Said e={e} plain={code} /></span>
  <span className="lbl hs-meta"><span className="mono">{n > 1 && lo && hi ? span(lo, hi) : when(stamp(e))}</span> · <Kind e={e} />{n > 1 && <span data-repeat={n}> · {n}번</span>}
    {code && (e.code || told(e.message)?.code) && <> · <span className="mono" data-ev-code>{e.code || told(e.message)?.code}</span></>}</span></li>;
/** 사건의 로봇·사람 이름 · 화면이 아는 것만(로봇 목록·나·담당자). id 는 있는데 이름을 모르면 «이름 모름», 둘 다 없으면 빈 글 */
export const NAMELESS = '이름 모름';
export type Names = { who: (e: Ev) => string; robot: (e: Ev) => string; user: (e: Ev) => string; sim: (e: Ev) => boolean | undefined; demo: (e: Ev) => boolean };
export const namesOf = (c: Pick<Ctx, 'user' | 'robots'>): Names => {
  const find = (e: Ev) => c.robots.find((x) => x.id === e.robot_id);
  const robot = (e: Ev) => (!e.robot_id ? '' : find(e)?.name || NAMELESS);
  const user = (e: Ev) => (!e.user_id ? '' : (e.user_id === c.user.id ? c.user.name : c.robots.find((x) => x.owner === e.user_id)?.ownerName) || NAMELESS);
  // 데모 로봇은 실기와 같은 꼴(데모 = 실기 · 다듬기 36 H26): 「모의 실행」 표지는 데모가 아닌 시뮬 로봇에만
  const sim = (e: Ev) => { const r = find(e); return r ? !!r.sim && r.demo !== true : undefined; };
  return { robot, user, sim, demo: (e) => find(e)?.demo === true, who: (e) => [...new Set([robot(e), user(e)].filter(Boolean))].join(' · ') };
};
/** 한 번에 한 줄만 펼침(u8_4). 줄 어디를 눌러도 펼치고 접되, 줄 안 단추 · 링크 · 접힌 상세 · 사진 · 클립 영상 · 재생기 · 펼친 칸 안을 누른 것은 그 자리 일 */
function useOpen() {
  const [open, setOpen] = useState<string | null>(null), base = useId();
  const flip = (id: string) => setOpen((o) => (o === id ? null : id));
  return { open, id: (e: string) => `${base}-${e}`,
    row: (id: string) => (x: MouseEvent) => { if (!(x.target as Element).closest('a,button,summary,details,input,select,label,video,.rc-player,[data-detail]')) flip(id); },
    key: (id: string) => (x: KeyboardEvent) => { if (x.key === 'Enter' || x.key === ' ') { x.preventDefault(); flip(id); } } };
}
/** 줄의 시각 = 펼침 손잡이(키보드 초점 · aria-expanded, 화살 모양은 history.css). 누름은 줄로 올라가 줄이 펼친다 */
const Opener = ({ e, on, o, text }: { e: Ev; on: boolean; o: ReturnType<typeof useOpen>; text?: string }) => { const t = when(stamp(e));
  return <span role="button" tabIndex={0} className="hs-open" data-row-open aria-expanded={on} aria-controls={on ? o.id(e.id) : undefined} aria-label={`${t} 기록 자세히`} onKeyDown={o.key(e.id)}>
    {text ?? t}</span>; };
/** 현지 yyyy/mm/dd HH:MM:SS */
export const full = (at: string) => { const d = new Date(at), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${d.toTimeString().slice(0, 8)}`; };
export const NO_VALUE = '서버에 값 없음';
/** 펼친 한 줄(u8_4 시안 상세 중 서버 /events 응답에 있는 칸만). 시안의 진행 순서 · 어디서 · 걸린 시간은 서버가 주지 않아 짓지 않고 「값 없음」 글도 쓰지 않는다(W169) */
const Detail = ({ e, n, id }: { e: Ev; n: Names; id: string }) => { const r = n.robot(e), sim = n.sim(e);
  return <div className="hs-detail" id={id} data-detail>
    <dl className="hs-facts">
      <div><dt>로봇 시각</dt><dd className="mono">{e.robot_at ? full(e.robot_at) : NO_VALUE}</dd></div>
      <div><dt>서버가 받은 시각</dt><dd className="mono">{full(e.at)}</dd></div>
      <div><dt>등급</dt><dd><Sev e={e} /></dd></div>
      <div><dt>묶음</dt><dd>{KIND_NAME[e.category] ?? '기타'}</dd></div>
      <div><dt>로봇</dt><dd>{r ? `${r}${sim === undefined ? '' : sim ? ' · 시뮬' : ' · 실기'}` : '없음'}</dd></div>
      <div><dt>사람</dt><dd>{n.user(e) || '없음'}</dd></div>
      <div><dt>기록 코드</dt><dd className="mono">{e.code || NO_VALUE}</dd></div>
    </dl>
  </div>; };

/** 필터(기간은 날짜 칸 값 yyyy-mm-dd · 그날 0시부터 끝까지, 브라우저 시간대) */
export type Filter = { category: string; severity: string; robot: string; from: string; to: string;
  source?: 'sim_history'; simulation?: boolean; search?: string; clips?: boolean };
export const MODE_SWITCHES = 'MODE_SWITCHES';
// GO2_GAIT는 요청 기록이다. 이전 기록에서 쓰인 전환 사건 코드도 같은 묶음으로 찾는다.
const MODE_CODES = ['GO2_GAIT', 'GAIT_CHANGED', 'MODE_CHANGED'];
export const NONE: Filter = { category: '', severity: '', robot: '', from: '', to: '' };
/** 현지 오늘에서 n 일 전 yyyy-mm-dd */
export const back = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('sv'); };
/** 기간 빠른 단추: 오늘 포함 n 일(0 = 오늘만) */
export const QUICK: [string, number][] = [['오늘', 0], ['7 일', 6], ['14 일', 13], ['30 일', 29]];
/** S4의 날짜는 서울 기준으로 지난 날만 채운다. 일반 기록은 기존 현지 날짜를 쓴다. */
export function historyRange(daysBefore: number, source?: Filter['source'], now = new Date()) {
  if (!source) return { from: back(daysBefore), to: back(0) };
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const before = (n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  return { from: before(daysBefore + 1), to: before(1) };
}
/** 날짜 칸 값 + 시각 → ISO. 서버가 못 읽는 날짜(날짜 칸이 받는 다섯 자리 연도 등)는 null · toISOString 의 RangeError 를 렌더까지 올리지 않는다 */
function iso(day: string, time: string, source?: Filter['source']) {
  const d = /^\d{4}-\d\d-\d\d$/.test(day) ? new Date(`${day}T${time}${source ? '+09:00' : ''}`) : null;
  const s = d && !isNaN(d.getTime()) ? d.toISOString() : '';
  return /^\d{4}-/.test(s) ? s : null;   // UTC 로 옮기며 연도가 네 자리를 벗어나는 경계(0000·9999년 끝)도 거른다
}
/** 필터 → 요청 매개변수. 기간 날짜를 읽을 수 없으면 null(요청하지 않고 칸 안에 안내) */
export function params(f: Filter) {
  const q = new URLSearchParams(), from = f.from && iso(f.from, '00:00:00', f.source), to = f.to && iso(f.to, '23:59:59.999', f.source);
  if (from === null || to === null || (from && to && from > to)) return null;
  if (f.category === MODE_SWITCHES) {
    for (const code of MODE_CODES) q.append('code', code);
  } else if (f.category) q.set('category', f.category);
  if (f.severity) q.set('severity', f.severity);
  if (f.robot) q.set('robot_id', f.robot);
  if (f.source) q.set('source', f.source);
  if (f.simulation !== undefined) q.set('simulation', String(f.simulation));
  if (f.search?.trim()) q.set('q', f.search.trim());
  if (f.clips) q.set('has_clip', 'true');
  if (from) q.set('from', from);
  if (to) q.set('to', f.source ? to.replace(/Z$/, '999Z') : to);
  return q;
}
export const BAD_DAY = new ApiFail(0, 'BAD_DATE', '기간 날짜를 읽을 수 없습니다. yyyy/mm/dd 날짜(예: 2026/10/20)로 다시 쓰세요.');
// 받은 값 모양 검사 · 어긋난 응답이 화면(머리줄·STOP 포함)을 깨뜨리지 않게, 오류 한 줄로만 남긴다
const str = (v: unknown) => typeof v === 'string';
export const isEvent = (e: Ev) => !!e && str(e.id) && str(e.at) && str(e.message);
export const isEvents = (r: EventList) => !!r && Array.isArray(r.items) && r.items.every(isEvent) && (r.next_cursor === null || str(r.next_cursor));
const isNotes = (x: NotificationList) => !!x && Array.isArray(x.items) && Number.isInteger(x.unread_count)
  && x.items.every((n) => !!n && str(n.id) && str(n.title) && str(n.body) && str(n.link) && str(n.created_at));
export const shape = <T,>(ok: (x: T) => boolean) => (x: T) => { if (!ok(x)) throw new ApiFail(0, 'BAD_SHAPE', '받은 기록 형식이 맞지 않습니다. 잠시 뒤 다시 시도하세요.'); return x; };
/** 오류 = 무엇이 + 어떻게(U8). 404 = 범위 밖·없음(담당이 바뀐 로봇 등). 401 은 api 가 로그인 화면으로 보낸다 */
export const why = (e: ApiFail) => (e.status === 404 ? `${e.message} 로봇 담당이 바뀌었거나 지워졌을 수 있습니다. 필터를 바꿔 다시 보세요.` : e.message);

/** 서버 목록(최신순) + cursor 로 더 받기. 필터가 바뀌면 처음부터 · 앞 요청의 늦은 답은 버린다 */
/** off = 받지 않음(빈 목록 · 요청 0) · 폰 알림 목록(phonehistory.tsx)이 등급 칸을 고르지 않았을 때 */
/** page 를 주면 그 쪽만 서버 offset 으로 받는다(기록 탭 쪽 넘김 · 쪽수 = total ÷ limit · 조정 12/03 19:15). 안 주면 cursor 로 이어 받기 */
/** at = page 대신 서버 offset 을 그대로(기록 탭 묶기 쪽 넘김: 한 쪽에 실제로 쓴 원래 사건 수만큼 다음 쪽이 시작 · 팀장 22:30) */
export function useEvents(f: Filter, cancel: AbortSignal | undefined, limit: number, off = false, page?: number, at?: number) {
  const [items, setItems] = useState<Ev[]>([]), [next, setNext] = useState<string | null>(null), [busy, setBusy] = useState(true), [err, setErr] = useState<ApiFail | null>(null);
  const [total, setTotal] = useState<number | null>(null);   // 서버가 센 이 필터의 전체 수(cursor 없이 받을 때 · 옛 서버는 없음)
  const seq = useRef(0), retry = useRef<{ timer?: ReturnType<typeof setTimeout>; k: number }>({ k: 0 }), fkey = off ? 'off' : `${params(f)?.toString() ?? 'bad'}|${limit}`, key = page === undefined ? fkey : `${fkey}#${page}@${at ?? ''}`, counted = useRef('');
  const ask = () => { const q = params(f); if (q) { q.set('limit', String(limit)); const o = at ?? (page ? page * limit : 0); if (o) q.set('offset', String(o)); } return q; };
  const load = (cursor?: string) => {
    const n = ++seq.current, q = ask();
    clearTimeout(retry.current.timer);
    if (!cursor) { setItems([]); setNext(null); if (counted.current !== fkey) setTotal(null); }   // 다른 필터의 목록 · 수를 이 필터 결과처럼 보이지 않게(같은 필터 다른 쪽이면 수는 그대로)
    if (off) { setErr(null); setBusy(false); return; }
    if (!q) { setErr(BAD_DAY); setBusy(false); return; }
    if (cursor) { q.set('cursor', cursor); q.delete('offset'); }   // cursor 뒤에서 이어 받음(쪽 offset 을 다시 빼면 그만큼 건너뜀)
    setBusy(true); setErr(null);
    api.events(q, cancel).then(shape(isEvents)).then((r) => {
      if (n !== seq.current) return;
      retry.current.k = 0;
      setItems((old) => (cursor ? [...old, ...r.items] : r.items)); setNext(r.next_cursor); setBusy(false);
      if (!cursor) { setTotal(typeof r.total === 'number' ? r.total : null); counted.current = fkey; }
    }, (e: ApiFail) => {
      if (n !== seq.current || e.code === 'CANCELED') return; setErr(e); setBusy(false);   // 더 받기 실패면 받은 목록·cursor 그대로(다시 시도)
      // 서버 바쁨 (503 · 시간 초과 · 끊김) 이면 안내를 띄운 채 1·2·4·8·10 s 뒤 같은 쪽을 저절로 다시 받는다 (앱 공통 field-settings useLoad · 12/06 06:19 팀장 기록 탭)
      if (transient(e)) retry.current.timer = setTimeout(() => { if (n === seq.current) load(cursor); }, RELOAD_MS[Math.min(retry.current.k++, RELOAD_MS.length - 1)]);
    });
  };
  useEffect(() => { retry.current.k = 0; load(); return () => { seq.current++; clearTimeout(retry.current.timer); }; }, [key]);
  /** 목록을 비우지 않고 첫 쪽(쪽 넘김이면 그 쪽)만 다시 받아 같은 사건은 새 값으로 · 새 사건은 앞에 (클립이 막 생긴 줄 바꾸기 · 깜빡임 없음) */
  const refresh = () => {
    const n = seq.current, q = ask();
    if (off || !q) return;
    api.events(q, cancel).then(shape(isEvents)).then((r) => {
      if (n !== seq.current) return;
      setErr(null);   // 조용한 다시 읽기가 성공하면 앞서 실패한 안내도 걷음(납품 25: 성공 뒤에도 「받지 못했습니다」 가 남았음)
      if (page !== undefined) { setItems(r.items); setNext(r.next_cursor); if (typeof r.total === 'number') setTotal(r.total); return; }
      const got = new Map(r.items.map((x) => [x.id, x]));
      setItems((old) => { const have = new Set(old.map((x) => x.id)); return [...r.items.filter((x) => !have.has(x.id)), ...old.map((x) => got.get(x.id) ?? x)]; });
    }, () => {});   // 조용한 다시 읽기 실패는 지금 목록 그대로
  };
  return { items, next, total, busy, err, more: () => load(next ?? undefined), again: () => load(), refresh };
}

/** 기록 탭에 필요한 것만 · 로봇이 0대여도 계정·내 행동 기록과 알림 링크는 연다(LG-01·05) */
/** down = 서버 끊김 띠가 떠 있음(폰 기록 화면 · W162 · 폰 조종 화면 종 W161 과 같은 조건). PC 기록은 쓰지 않음 */
export type HistoryCtx = Pick<Ctx, 'user' | 'robots' | 'go' | 'phone' | 'cancel' | 'focus'> & { robot?: Robot; pick?: Ctx['pick']; historyOnly?: ReadonlySet<string>; down?: boolean };
/** 기록 탭(03 §5.5). PC = 시안 u8(historyu8.tsx), 폰 = 시안 u3_3 알림 목록(phonehistory.tsx · 머리줄에서 고른 로봇의 기록, 담당 로봇 0대면 서버가 주는 내 기록) */
export function History(c: HistoryCtx) {
  const [archive, setArchive] = useState<{ user: string; robots: Robot[] }>();
  const owner = c.user.id;
  useEffect(() => {
    let live = true;
    api.historyRobots(c.cancel).then(
      (rows) => { if (live) setArchive({ user: owner, robots: toRobots(rows) }); },
      () => { if (live) setArchive(undefined); },
    );
    return () => { live = false; };
  }, [owner, c.cancel]);
  const extra = archive?.user === owner ? archive.robots : [];
  const view = { ...c, robots: [...c.robots, ...extra], historyOnly: new Set(extra.map((robot) => robot.id)) };
  return c.phone ? <PhoneHistory {...view} /> : <HistoryU8 {...view} />;
}


/** 문제 사건: 오류·주의, 또는 INFO 로 저장된 실패류 코드(Sev 와 같은 기준) */
const trouble = (e: Ev) => e.severity === 'ERROR' || e.severity === 'WARN' || FAILED.test(e.code ?? '');
/** 서랍 «최근 사건»(03 §5.1) · 그 로봇의 최근 5개. 문제 사건(오류·주의·실패)은 늘 보이고, 5개 전체는 접는다.
 *  없거나 범위 밖(404)이면 칸을 숨긴다(U9 · 지어내지 않음), 못 받으면 접지 않고 보인다 */
/** open = 「최근 사건」 을 펼친 채로 · code = 줄마다 사건 코드(로봇 탭 상세 D20) */
/** merge = 펼친 목록 하나에 잇단 같은 사건(코드 · 문장 같음)을 한 줄 · 횟수로(로봇 탭 상세 · 팀장 12/02 B2 「같은 글 5 번 되풀이」). 따로 「최근 문제」 줄을 두지 않음 */
export function RecentEvents({ robot, cancel, open = false, code = false, merge = false, empty = null }: { robot: string; cancel?: AbortSignal; open?: boolean; code?: boolean; merge?: boolean; /** 받은 뒤 기록이 없을 때 보일 것(로봇 탭 점검 「최근 일 없음」 · 받는 중에는 없음) */ empty?: ReactNode }) {
  const ev = useEvents({ ...NONE, robot }, cancel, 5);
  if (ev.err && ev.err.status !== 404) return <Line k="최근 사건"><span className="fh-msg" role="alert">최근 사건을 받지 못했습니다. {ev.err.message}</span>
    {!ev.busy && <button type="button" className="btn" onClick={ev.more}>다시 시도</button>}</Line>;
  if (!ev.items.length) return ev.busy ? null : empty;
  // 잇달아 같은 문제(코드·문장 같음)는 한 줄로 묶는다(«10/30 17:27~17:30 · 안전 · 4번») · 서버 기록은 그대로, 표시만 · 낱낱은 아래 «최근 사건»에 그대로
  // 목록은 서버가 받은 순서라 늦게 온 사건의 표시 시각(stamp)은 뒤섞일 수 있다 · 범위는 묶인 것의 최소~최대
  const t = (x: Ev) => micros(stamp(x));
  const group = (items: Ev[]) => items.reduce<{ e: Ev; n: number; lo: Ev; hi: Ev }[]>((g, e) => {
    const p = g[g.length - 1];
    if (p && p.e.code === e.code && p.e.message === e.message) { p.n++; if (t(e) < t(p.lo)) p.lo = e; if (t(e) > t(p.hi)) p.hi = e; } else g.push({ e, n: 1, lo: e, hi: e });
    return g;
  }, []);
  if (merge) return <div data-events-more data-events-flat data-events-merged><Line k="최근 사건"><ul className="fh-list" style={{ flex: 1 }} aria-label="최근 사건">{group(ev.items).map((h) => <Row key={h.e.id} {...h} code={code} />)}</ul></Line></div>;
  const hot = group(ev.items.filter(trouble));
  return <>
    {hot.length > 0 && <Line k="최근 문제"><ul className="fh-list" style={{ flex: 1 }} aria-label="최근 문제" data-recent-trouble>{hot.map((h) => <Row key={h.e.id} {...h} code={code} />)}</ul></Line>}
    {open ? <div data-events-more data-events-flat><Line k="최근 사건"><ul className="fh-list" style={{ flex: 1 }} aria-label="최근 사건">{ev.items.map((e) => <Row key={e.id} e={e} code={code} />)}</ul></Line></div>   /* open = 접지 않고 바로(로봇 탭 점검 상세 · 팀장 20:03) */
    : <details className="fh-fold" data-events-more><summary>최근 사건 {ev.items.length}건</summary>
      <Line k="최근 사건"><ul className="fh-list" style={{ flex: 1 }} aria-label="최근 사건">{ev.items.map((e) => <Row key={e.id} e={e} code={code} />)}</ul></Line></details>}
  </>;
}

/** 알림을 다시 받는 간격 · 푸시·실시간 알림 배송은 아직 없다(S2 범위 밖) */
export const BELL_MS = 15_000;
/** 알림 종(F-COM-03, PC 머리줄): 안 읽은 수 배지 + 펼치면 최근 20개. 누르면 읽음 처리하고 그 기록으로 간다.
 *  못 받으면 이전 값 그대로 · 실패 글은 펼친 칸 안에만 */
/** face = 종 겉모양을 바꿀 때(PC 시안 머리줄 · proto/bar BellFace), pop = 펼친 칸에 더할 class(시안 틀 밖 옛 색 변수 .fh · 테마) — 받기 · 읽음 · 차림 동작은 그대로 */
/** PC 머리줄 종 칸에 보이는 최근 알림 수. 무대(1920 × 1080) 안 칸 높이 640 에 스크롤 없이 들어가는 수, 나머지는 기록 탭에서 */
const BELL_TOP = 5;
/** 폰 조종 화면 종(route 있음 · 가로 430 높이): 칸(60vh) 안에 굴림 없이 들어가는 수. 「기록에서 모두 보기」 는 머리 줄(알림 · 모두 읽음 사이)에 둬 늘 보인다(W182 · 5195 흐름 50 사진: 아래에 두면 칸 밖으로 밀려 눌리지 않음) */
const BELL_TOP_PHONE = 3;
/** route = 알림 주소를 그 화면이 갈 곳으로(폰 조종 화면: 폰 경로 · 조종 중이면 남고 까닭). 없으면 서버 주소 그대로 */
export type BellRoute = (link: string) => { go?: string; why?: string };
/** down = 서버 끊김 띠가 떠 있음(폰 조종 화면 · W161): 그동안 칸 안 오류 · 빈 · 불러오는 중 글을 쓰지 않고 받아 둔 목록 그대로(띠 한 곳이 안내). 복귀하면 곧바로 다시 받음 · 「모두 읽음」 · 낱 알림 줄은 그동안 비활성(회색 · 읽음 POST 0 · W163 · W169). PC 머리 종도 받음(W169) · 빈 목록은 글 없이 그림만(W169) */
export function Bell({ cancel, face, pop, route, down = false, isleNames }: { cancel?: AbortSignal; face?: (unread: number) => ReactNode; pop?: string; route?: BellRoute; down?: boolean; /** 섬이 열린 로봇 이름(W189): 다른 로봇의 잠금 알림은 그 섬 줄이 아니라 머리줄 가운데 섬으로 */ isleNames?: string[] }) {
  const [list, setList] = useState<NotificationList | null>(null), [err, setErr] = useState(''), [why, setWhy] = useState<{ id: string; text: string } | null>(null);   // why = 못 연 알림 id · 까닭(그 줄 아래)
  const whyEl = useRef<HTMLParagraphElement>(null), lang = useLang();
  // 새 정지 잠금 알림(W184): 처음 받은 목록 뒤에 새로 들어온 것만 섬에 한 번(TOAST_MS 펼친 뒤 올라가 사라짐). 끄는 설정 없음.
  //  섬 자리는 있던 길 그대로: 로봇 탭(로봇 섬이 열림 · PC) = 로봇 섬 줄(useIslandFeed), 그 밖 = 머리줄 가운데 섬 · 폰 띠(useToast)
  const seen = useRef<Set<string> | null>(null), [fresh, setFresh] = useState<Notification | null>(null);
  useEffect(() => { if (!fresh) return undefined; const t = setTimeout(() => setFresh(null), TOAST_MS + TOAST_LEAVE_MS); return () => clearTimeout(t); }, [fresh]);
  const fn = fresh && latchNote(fresh, lang), isleOn = useIslandRobots().length > 0 && !route && (!isleNames || (!!fn && isleNames.includes(fn.robot)));   // W189: K-09 섬에 늦게 온 K-03 잠금 알림이 붙지 않게
  const latchEl = fn ? <span key={`latch-${fresh!.id}`} data-latch-note={fn.robot} translate="no">{`${fn.title} · ${fn.body}`}</span> : null;
  useToast(`latch-${fresh?.id ?? ''}`, latchEl && !isleOn ? isleLine(latchEl) : null);
  useIslandFeed('latch-note', latchEl && isleOn ? [latchEl] : null);
  useEffect(() => { whyEl.current?.scrollIntoView?.({ block: 'nearest' }); }, [why]);   // 고른 때(why 가 새로 정해질 때)만 한 번 — 갱신으로 다시 그려도 끌지 않음
  const ALL = '#all';   // 「기록에서 모두 보기」 까닭 줄 열쇠(알림 id 와 겹치지 않음)
  const box = useRef<HTMLDetailsElement>(null), get = useRef(() => {});
  // 한 번에 한 요청: 앞 요청이 끝나야(제한시간은 api) 다음을 BELL_MS 뒤에 예약 · 느린 정상 답도 버리지 않고, 요청이 쌓여 STOP 과 연결을 다투지 않게.
  // 진행 중에 읽음이 끝나면 그 요청 뒤 한 번 더 받는다. 화면을 떠나거나 로그인 세션이 끝나면 진행 중 요청을 거둔다
  useEffect(() => {
    const stop = new AbortController(), off = () => stop.abort();
    let timer: ReturnType<typeof setTimeout> | undefined, busy = false, again = false;
    get.current = () => {
      clearTimeout(timer);
      if (busy) { again = true; return; }
      busy = true;
      api.notifications(stop.signal).then(shape(isNotes)).then((x) => {
        const was = seen.current, n = was && x.items.find((i) => !was.has(i.id) && !i.read_at && latchNote(i, 'ko'));
        seen.current = new Set(x.items.map((i) => i.id)); if (n) setFresh(n);
        if (was) void soundFor(x.items.filter((i) => !was.has(i.id) && !i.read_at), stop.signal);   // 경고 · 위험 소리(설정 alert_sound · REMAINING 6)
        if (was) phoneNotifyNotes(x.items.filter((i) => !was.has(i.id) && !i.read_at));   // 폰 앱 로컬 알림(경고 · 주의 · 임무 끝 · 12/05) · 앱 껍데기 밖은 아무것도 안 함
        setList(x); setErr(''); },
        (e: ApiFail) => { if (e.code !== 'CANCELED') setErr(`알림을 받지 못했습니다. ${e.message}`); })
        .finally(() => {
          busy = false;
          if (stop.signal.aborted) return;
          if (again) { again = false; get.current(); } else timer = setTimeout(get.current, BELL_MS);
        });
    };
    cancel?.addEventListener('abort', off);
    if (cancel?.aborted) stop.abort();
    get.current();
    return () => { stop.abort(); clearTimeout(timer); cancel?.removeEventListener('abort', off); };
  }, []);
  const wasDown = useRef(down);
  useEffect(() => { if (wasDown.current && !down) get.current(); wasDown.current = down; }, [down]);
  // 열린 창은 바깥 누름 · 주소(탭) 바뀜에 닫는다 · 탭을 옮겨도 남아 본문을 가리지 않게. Esc 는 아래 onKeyDown(초점은 종으로)
  useEffect(() => {
    const shut = () => { if (box.current) box.current.open = false; };
    const out = (e: Event) => { if (box.current?.open && !box.current.contains(e.target as Node)) shut(); };
    addEventListener('pointerdown', out); addEventListener('hashchange', shut);
    return () => { removeEventListener('pointerdown', out); removeEventListener('hashchange', shut); };
  }, []);
  const read = (p: NotificationsRead) => api.readNotifications(p, cancel).then(() => get.current(), (e: ApiFail) => { if (e.code !== 'CANCELED') setErr(`읽음으로 바꾸지 못했습니다. ${e.message}`); });
  const open = (x: Notification) => {
    if (!x.read_at) read({ ids: [x.id] });
    const to = route ? route(x.link) : { go: x.link.startsWith('#/') ? x.link : undefined };
    setWhy(to.why ? { id: x.id, text: to.why } : null);
    if (!to.why && box.current) box.current.open = false;   // 못 여는 까닭이 있으면 창을 연 채 그 한 줄
    if (to.go) location.hash = to.go;
  };
  // 섬 알림이 종에 남긴 것(넘기기 완료 등 · W111): 서버 목록 위에 · 안 읽은 수에 더함 · 「모두 읽음」 이 함께 읽음
  const local = useLocalBell(), localNew = local.filter((x) => !x.read).length;
  const unread = (list?.unread_count ?? 0) + localNew;
  const ph = !!route, top = ph ? BELL_TOP_PHONE : BELL_TOP;   // route = 폰 조종 화면 종(App u1 · PC 머리 종은 route 없음)
  const allEl = face && list && list.items.length > top && <a className="ap-bell-all" href="#/history" onClick={(e) => {   // 낱 알림과 같은 막기(조종 중 이탈 · Codex P2-6): 못 가면 창을 연 채 까닭 한 줄
        const to = route ? route('#/history') : { go: '#/history' };
        if (to.why) { e.preventDefault(); setWhy({ id: ALL, text: to.why }); return; }
        setWhy(null); if (box.current) box.current.open = false;
        if (to.go && to.go !== '#/history') { e.preventDefault(); location.hash = to.go; }
      }} data-bell-all>{ph ? '기록에서 모두 보기' : <>최근 {BELL_TOP} 건만 보입니다 · 기록에서 모두 보기</>}</a>;
  const allWhy = face && why?.id === ALL && <p className="lv-note" role="status" data-bell-all-why>{why.text}</p>;
  return <details ref={box} className={face ? 'ap-bell' : 'fh-more'} data-bell onKeyDown={(e) => { if (e.key === 'Escape' && box.current?.open) { box.current.open = false; box.current.querySelector('summary')?.focus(); } }}>
    <summary aria-label={list ? `알림 안 읽음 ${unread}건` : '알림'}>{face ? face(unread) : <><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" /></svg>{unread > 0 && <span className="fh-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}</>}</summary>
    <div className={pop ? `card ${pop}` : 'card'} style={{ whiteSpace: 'normal', width: 'min(360px, 80vw)', maxHeight: '60vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }} aria-label="알림 목록">
      <div className="fh-row"><b className="fh-grow">알림</b>{ph && allEl}<button type="button" className="btn" disabled={!unread || down} onClick={() => { readLocalBell(); if (list?.unread_count) read({ all: true }); }}>모두 읽음</button></div>
      {ph && allWhy}
      {err && !down && <div className="fh-row"><p className="fh-msg" role="alert">{err}</p><button type="button" className="btn" onClick={() => get.current()}>다시 시도</button></div>}
      {!!local.length && <ul className="fh-list" data-bell-local>{local.map((x) => <li key={x.id}><button type="button" data-unread={!x.read || undefined} onClick={readLocalBell}>
        {!x.read && <Chip tone="ok" text="새 알림" />}<span className="fh-grow" style={WRAP}><b>{x.title}</b> {x.sub}</span><span className="lbl">{when(new Date(x.at).toISOString())}</span></button></li>)}</ul>}
      {list && !list.items.length && !local.length && !down && <div data-bell-empty style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '6px 0 10px' }}><EmptyArt kind="alerts" w={168} /></div>}
      {!list && !err && !down && <p className="lv-note" role="status">알림을 불러오는 중…</p>}
      {!!list?.items.length && <ul className="fh-list">{(face ? list.items.slice(0, top) : list.items).map((x) => <li key={x.id}><button type="button" disabled={down} onClick={() => open(x)} data-unread={!x.read_at || undefined}>
        {!x.read_at && <Chip tone="ok" text="새 알림" />}{latchRow(x, lang)}<span className="lbl">{when(x.created_at)}</span></button>
        {why?.id === x.id && <p className="lv-note" role="status" data-bell-why ref={whyEl}>{why.text}</p>}</li>)}</ul>}
      {!ph && allEl}
      {!ph && allWhy}
    </div>
  </details>;
}
