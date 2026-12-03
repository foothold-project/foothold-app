/** 폰 기록 탭 = 시안 u3_3 알림 목록 (proto/screens/u3_3_list.html). 마크업은 시안 body 를 옮긴 것(태그 · class · 순서 · 인라인 style 그대로), 단추 div · span 은 button.
 *  자료는 PC 기록 탭과 같은 서버 /events(머리줄에서 고른 로봇 · 담당 로봇 0대면 서버가 주는 내 기록). 등급 칸(전체 · 위험 · 주의 · 정보)은 서버 severity 매개변수로 거른다.
 *  칸의 수는 받은 첫 쪽(최대 50건)의 서버 등급 수, 더 있으면 «+». 타일 색은 기록 표의 등급 알약과 같은 기준(sevOf: 정보로 저장된 실패 코드는 주의).
 *  앱 머리줄(내 로봇 · 연결 · 메뉴 · STOP)은 시안에 없어 이 화면에서 숨긴다(u33.app.css · Space 정지는 그대로). ‹ 가 조종 화면으로.
 *  타일: 안 읽은 점 = 알림(/notifications) 중 이 사건의 안 읽은 것, 아이콘 = 사건 코드(넘어짐 · 온도 · 배터리 · 모드) · 없으면 분류, 둘째 줄 = 로봇 · 사람 · 모드(값 있을 때).
 *  오른쪽 칸(고른 알림)은 서버에 있는 값만: 등급 · 문장 · 로봇 · 시각 · 분류, 클립(records.clips) · 사진, 자리 · 받은 사람(data.recipients) 줄은 값이 없으면 그 줄을 뺌(W169).
 *  시안 「지도에서 보기」(시안 갈 곳 u1_1_walking = 그 로봇 조종 화면의 지도): 사건에 로봇과 지도 · 자리 값(floor_id · map_version_id · pose)이 있으면 #/drive/<로봇 id>.
 *  run_id 가 있으면 «실행 기록 보기»(기록 표와 같은 RunReport)는 시안 밖이라 그 위 작은 둘째 단추로.
 *  시안 밖(같은 결로 새로 그림): 불러오는 중 · 오류, 기록 0 건 칸(그림 · 할 일 단추만 · 글 없음 W169), «더 보기» · «다시 시도»(시안 .sbtn). 영상 없는 알림은 영상 칸을 그리지 않음(W169).
 *  서버 끊김(c.down · W162): 띠 한 곳이 안내하므로 목록 칸의 불러오는 중 · 오류 · 다시 시도 · 빈 글은 쓰지 않고 받아 둔 목록 그대로(등급 칸은 받아 둔 전체에서 거름 · W166). 복귀하면 곧바로 한 번 다시 받음 · 「더 보기」 는 그동안 회색 · 비활성(다음 쪽 GET 0 · W169) */
import { useEffect, useRef, useState } from 'react';
import type { Event as Ev, EventClip, JointLogReplay } from '../../../contracts/ts';
import '../proto/ui.pv.css';
import '../proto/light.pv.css';
import './u33.css';
import './u33.app.css';
import { api, records, type ApiFail } from '../api';
import { useTheme } from '../theme';
import { KIND_NAME, NONE, isEvent, namesOf, evText, sevOf, shape, stamp, useEvents, why, type Filter, type HistoryCtx } from './history';
import { CLIP_EXPIRED, clipEvent, fail, mediaExpired, playable, reason } from './records';
import { RunReport } from './runreport';
import { JointReplay } from './simhistory';
import { GAITS } from '../gait';
import { PHONE_V4 } from '../menu';
import { P4Head } from './phonev4';
/** #19: 「사람 · 계정」 을 한 글로 이으면 영어 사전이 통째로 못 찾아 한국어로 남음 → 칸마다 따로(각각 번역) */
const dots = (xs: (string | null | undefined)[]) => xs.filter((x): x is string => !!x).flatMap((x, i) => (i ? [' · ', <span key={i}>{x}</span>] : [<span key={i}>{x}</span>]));

type Grade = '' | 'ERROR' | 'WARN' | 'INFO';
/** 시안 seg 칸: 이름 · 점 색 (전체는 점 없음) */
const SEG: [Grade, string, string?][] = [['', '전체'], ['ERROR', '위험', '#e04a2f'], ['WARN', '주의', '#d9a21f'], ['INFO', '정보', '#5e6662']];
/** 시안 타일 · 아이콘 칸 · 오른쪽 칸 표지 색(위험 = r-fall · r-temp, 주의 = r-route · r-bat, 정보 = r-mode) */
const TONE = {
  bad: { tile: { background: 'rgba(224,74,47,.07)', borderColor: 'rgba(224,74,47,.38)' }, ico: { background: 'rgba(224,74,47,.12)', color: '#b8361f' }, tag: '#e04a2f' },
  warn: { tile: { background: 'rgba(217,162,31,.09)', borderColor: 'rgba(217,162,31,.50)' }, ico: { background: 'rgba(217,162,31,.16)', color: '#d9a21f' }, tag: '#d9a21f' },
  info: { tile: { background: 'rgba(93,101,115,.05)', borderColor: 'rgba(93,101,115,.22)' }, ico: { background: 'rgba(93,101,115,.12)', color: '#5e6662' }, tag: '#5e6662' },
};
const toneOf = (e: Ev) => { const t = sevOf(e)[0]; return t === 'bad' || t === 'warn' ? t : 'info'; };
/** 고른 타일 테(시안 첫 타일) */
const PICKED = '0 0 0 2px rgba(22,25,31,.75),0 6px 16px rgba(20,30,50,.12)';
/** 어둠 테마의 고른 타일 테(시안 밖 · 어둠 바탕에서 보이게 흰 테) */
const PICKED_DK = '0 0 0 2px rgba(255,255,255,.8),0 6px 16px rgba(0,0,0,.4)';
/** 분류 아이콘(lucide ISC 선, 시안 .ic 17 px 꼴): 임무 = 시안 r-route 의 route · 이탈 triangle-alert · 연결 wifi · 조종권 key-round · 결재 file-check · 안전 shield · 계정 user · 기타 info */
const PATH: Record<string, JSX.Element> = {
  RUN: <><circle cx="6" cy="19" r="3" /><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" /><circle cx="18" cy="5" r="3" /></>,
  ROUTE: <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4M12 17h.01" /></>,
  LINK: <path d="M12 20h.01M2 8.82a15 15 0 0 1 20 0M5 12.859a10 10 0 0 1 14 0M8.5 16.429a5 5 0 0 1 7 0" />,
  LEASE: <><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></>,
  APPROVAL: <><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4M9 15l2 2 4-4" /></>,
  SAFETY: <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />,
  ACCOUNT: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
};
const OTHER = <><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></>;
/** 시안 타일 아이콘(r-fall · r-route · r-temp · r-bat · r-mode): 사건 코드로 고르고, 맞는 것이 없으면 분류 아이콘 */
const KIND_IC: [RegExp, JSX.Element][] = [
  [/FALL/, <><path d="M4 19h16" /><path d="M6 15l4-3 3 2 5-4" /><path d="M16 6l2 4-4 .5" /></>],
  [/TEMP|THERMAL|OVERHEAT|HOT/, <path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" />],
  [/BATT/, <><path d="M10 14v-4" /><path d="M22 14v-4" /><path d="M6 14v-4" /><rect x="2" y="6" width="16" height="12" rx="2" /></>],
  [/MODE|GAIT/, <><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" /><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" /><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" /></>],
];
export const iconOf = (e: Ev) => KIND_IC.find(([re]) => re.test(e.code ?? ''))?.[1] ?? (e.category === 'ROUTE' ? PATH.RUN : PATH[e.category]) ?? OTHER;
/** 사건 data 의 걷기 모드(gait 값이 있을 때만) → 「START Mode 중」 */
const modeOf = (e: Ev) => { const g = GAITS.find((x) => x.g === e.data?.gait); return g ? `${g.name} Mode 중` : ''; };
/** 서버 문장 앞 로봇 이름은 둘째 줄에 있으니 제목에서 뗀다(시안 타일 제목 = 일어난 일) */
const titleOf = (e: Ev, robot: string) => { const t = said(e); return robot && t.startsWith(`${robot} `) ? t.slice(robot.length + 1) : t; };
const Ic = ({ s, children }: { s: number; children: JSX.Element }) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${s}px`, height: `${s}px` }} aria-hidden="true">{children}</svg>;

/** 서버 문장(시각 접두 뗌 · 모르는 로봇 사건 코드는 한국어) */
const said = (e: Ev) => evText(e);
/** 타일 오른쪽 시각: 오늘이면 시안처럼 HH:MM, 아니면 M/D */
function clock(e: Ev) {
  const d = new Date(stamp(e)), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toTimeString().slice(0, 5) : `${d.getMonth() + 1}/${d.getDate()}`;
}
const full = (e: Ev) => { const d = new Date(stamp(e)); return `${d.getMonth() + 1}/${d.getDate()} ${d.toTimeString().slice(0, 5)}`; };

export function PhoneHistory(c: HistoryCtx) {
  const light = useTheme()[1], n = namesOf(c), down = !!c.down;
  // 복귀(down 참 → 거짓) 차례: 목록 · 안 읽음 · 알림에서 연 사건을 한 번 다시 받는다(W161 Bell 과 같은 결)
  const [back, setBack] = useState(0), wasDown = useRef(down);
  useEffect(() => { if (wasDown.current && !down) setBack((x) => x + 1); wasDown.current = down; }, [down]);
  const [g, setG] = useState<Grade>('');
  const robot = c.robot?.id ?? '';
  const filter: Filter = { ...NONE, robot };
  // 안 읽은 점: 내 알림 중 이 사건을 가리키는 안 읽은 것(읽음 표시는 알림 종 몫 · 여기서는 보기만)
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    api.notifications(c.cancel).then((r) => { if (live) setUnread(new Set(r.items.filter((x) => !x.read_at && x.event_id).map((x) => x.event_id!))); }, () => {});
    return () => { live = false; };
  }, [c.cancel, back]);
  const all = useEvents(filter, c.cancel, 50), one = useEvents({ ...filter, severity: g }, c.cancel, 50, !g);
  // 끊긴 동안 등급 칸 = 받아 둔 전체 목록에서 그 등급만(서버 답을 기다리지 않음 · W166). 복귀하면 그 칸을 서버로 다시 받는다(아래 back)
  const ev = !g ? all : down ? { ...all, items: all.items.filter((e) => e.severity === g), busy: false, err: null } : one;
  useEffect(() => { if (!back) return; all.again(); if (g) one.again(); }, [back]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 알림에서 연 사건(#/history?event_id=…): 목록에 없어도 오른쪽 칸에. 범위 밖 · 없음이면 그렇게 쓴다
  const [focused, setFocused] = useState<Ev | null>(null), [focusErr, setFocusErr] = useState('');
  useEffect(() => {
    if (!c.focus || (back && focused)) return;
    setFocusErr('');
    api.event(c.focus, c.cancel).then(shape(isEvent)).then(setFocused, (x: ApiFail) => {
      if (x.code !== 'CANCELED') setFocusErr(x.status === 404 ? '이 기록을 볼 수 없습니다. 담당이 바뀌었거나 지워진 로봇의 기록일 수 있습니다.' : `기록을 받지 못했습니다. ${x.message}`);
    });
  }, [c.focus, back]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [pick, setPick] = useState<string | null>(c.focus ?? null);
  const shown = ev.items.find((e) => e.id === pick) ?? (focused && focused.id === pick ? focused : undefined) ?? ev.items[0];
  const [runOf, setRunOf] = useState<{ id: string; robotId?: string; from: HTMLElement } | null>(null);
  const g2 = light ? 'g' : 'g dk';   // 어둠 테마 = 어둠 유리(ui.pv.css .g.dk) · 시안 u3_3 은 밝은 판뿐이라 시안 밖
  const count = (k: Grade) => `${k ? all.items.filter((e) => e.severity === k).length : all.items.length}${all.next ? '+' : ''}`;
  // 4 판(시안 hist): 한 페이지 · 머리줄 오른쪽 등급 칸 · 왼쪽 목록 372 px · 오른쪽 고른 기록. 값 · 요청은 위와 같다
  if (PHONE_V4.on) return <section className={`p4 p4-hist${light ? ' L' : ' D'}`} aria-label="기록" data-u33>
    <P4Head back={() => c.go('home')} label="홈으로" title={<h1>기록</h1>} right={<div className="p4-seg" role="group" aria-label="등급">{SEG.map(([k, name, dot]) =>
      <button key={name} type="button" className={g === k ? 'on' : undefined} aria-pressed={g === k} onClick={() => setG(k)}>{dot && g === k && <i style={{ background: dot }} />}{name}<small>{all.busy ? '' : count(k)}</small></button>)}</div>} />
    <div className="p4-body p4-split">
      <div className="p4-hl" aria-label="사건">
        {ev.items.map((e) => { const t = toneOf(e), on = e.id === shown?.id, who = n.robot(e), fresh = unread.has(e.id);
          return <button key={e.id} type="button" className={`p4-hr${on ? ' on' : ''}`} aria-pressed={on} data-tile data-tone={t} onClick={() => setPick(e.id)}>
            <span className={`p4-tag p4-sev ${t}`}>{sevOf(e)[2]}</span>
            <div className="p4-hrt"><b data-tile-title>{titleOf(e, who)}</b><small data-tile-sub>{dots([who, n.who(e), modeOf(e)]).length ? dots([who, n.who(e), modeOf(e)]) : KIND_NAME[e.category] ?? '기타'}</small></div>
            {fresh && <i className="p4-new" role="img" aria-label="안 읽음" data-tile-new />}
            <span className="p4-mu p4-small b" data-tile-time>{clock(e)}</span></button>; })}
        {ev.busy && !down && <p className="u33-say" role="status">기록을 불러오는 중…</p>}
        {ev.err && !down && <p className="u33-say" role="alert">기록을 받지 못했습니다. {why(ev.err)}</p>}
        {!ev.busy && (ev.next || (ev.err && !down)) && <button type="button" className="p4-btns u33-more" disabled={down} onClick={ev.more}>{ev.err && !down ? '다시 시도' : '더 보기'}</button>}
      </div>
      <div className="p4-vl" />
      <div className="p4-hd2 det" aria-label={shown && shown.id === focused?.id ? '알림에서 연 기록' : '고른 알림'}>
        {/* 실행 기록은 오른쪽 칸 안에서 연다 (칸 밖에 두면 목록 판 뒤로 깔려 겹침 · 격리 12/04) */}
        {runOf ? <RunReport key={runOf.id} id={runOf.id} cancel={c.cancel} close={() => { runOf.from.focus(); setRunOf(null); }} robotId={runOf.robotId} robots={c.robots} user={c.user} />
          : shown ? <Picked key={shown.id} e={shown} who={n.robot(shown)} by={n.user(shown)} to={sentTo(shown, c)} cancel={c.cancel} run={(id, from) => setRunOf({ id, robotId: shown.robot_id ?? undefined, from })} map={(id) => c.go('drive', id)} />
          : focusErr && !down ? <div className="ln" role="alert">{focusErr}</div> : null}
      </div>
    </div>
  </section>;
  return <div className={`proto pv u33${light ? ' light' : ''}`} aria-label="기록" data-u33>
    <div className="bg" />
    <div className={`${g2} top`}><button type="button" className="bk" aria-label="조종 화면으로" onClick={() => c.go('drive')}><Ic s={18}><path d="M15 6l-6 6 6 6" /></Ic></button><b style={{ fontSize: '15px', fontWeight: 800 }}>알림</b></div>
    <div className={`${g2} seg`} role="group" aria-label="등급">{SEG.map(([k, name, dot]) =>
      <button key={name} type="button" className={g === k ? 'on' : undefined} aria-pressed={g === k} onClick={() => setG(k)}>{dot && <i style={{ background: dot }} />}{name}<small>{all.busy ? '' : count(k)}</small></button>)}</div>
    <div className={`${g2} list`} aria-label="사건">
      {ev.items.map((e) => { const t = toneOf(e), on = e.id === shown?.id, who = n.robot(e), sub = dots([n.who(e), modeOf(e)]), fresh = unread.has(e.id);
        return <button key={e.id} type="button" className="tile" aria-pressed={on} data-tile data-tone={t} onClick={() => setPick(e.id)} style={{ ...TONE[t].tile, ...(on ? { boxShadow: light ? PICKED : PICKED_DK } : {}) }}>
          {fresh && <i className="new" role="img" aria-label="안 읽음" data-tile-new />}
          <span className="ico" style={TONE[t].ico} data-tile-icon={e.category}><Ic s={17}>{iconOf(e)}</Ic></span>
          <div style={{ flex: 1, minWidth: 0 }}><b data-tile-title>{titleOf(e, who)}</b><p data-tile-sub>{sub.length ? sub : KIND_NAME[e.category] ?? '기타'}</p></div><span className="t" data-tile-time>{clock(e)}</span></button>; })}
      {ev.busy && !down && <p className="u33-say" role="status">기록을 불러오는 중…</p>}
      {ev.err && !down && <p className="u33-say" role="alert">기록을 받지 못했습니다. {why(ev.err)}</p>}
      {!ev.busy && !ev.err && !ev.items.length && !down && !robot && !g && (   /* 등급 칸 · 로봇 기록 0 건은 글 없이 빈 칸(W169) */
        <div className="u33-empty" data-empty="records">
          <svg className="ic" viewBox="0 0 24 24" style={{ width: '22px', height: '22px' }} aria-hidden="true" data-empty-icon><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5M12 7v5l4 2" /></svg>
          <a className="pbtn" href="#/drive">조종 화면으로</a></div>)}
      {!ev.busy && (ev.next || (ev.err && !down)) && <button type="button" className="sbtn u33-more" disabled={down} style={down ? { opacity: .55 } : undefined} onClick={ev.more}>{ev.err && !down ? '다시 시도' : '더 보기'}</button>}
    </div>
    {(shown || (focusErr && !down)) && <div className={`${g2} det`} aria-label={shown && shown.id === focused?.id ? '알림에서 연 기록' : '고른 알림'}>
      {shown ? <Picked key={shown.id} e={shown} who={n.robot(shown)} by={n.user(shown)} to={sentTo(shown, c)} cancel={c.cancel} run={(id, from) => setRunOf({ id, robotId: shown.robot_id ?? undefined, from })} map={(id) => c.go('drive', id)} />
        : <div className="ln" role="alert">{focusErr}</div>}
    </div>}
    {runOf && <RunReport key={runOf.id} id={runOf.id} cancel={c.cancel} close={() => { runOf.from.focus(); setRunOf(null); }}
      robotId={runOf.robotId} robots={c.robots} user={c.user} />}
  </div>;
}

type Got = { ok?: EventClip } | { why: string } | null;
/** 시안 「지도에서 보기」 아이콘(map-pin) */
const PIN = <><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" /><circle cx="12" cy="10" r="3" /></>;
/** 받은 사람(data.recipients = 사용자 id 목록 · 정지 요청 등): 나 · 로봇 담당 이름, 모르는 사람은 수. 값이 없으면 null */
export const sentTo = (e: Ev, c: Pick<HistoryCtx, 'user' | 'robots'>): string | null => {
  const ids = e.data?.recipients;
  if (!Array.isArray(ids) || !ids.length) return null;
  const known = ids.map((id) => (id === c.user.id ? '나' : c.robots.find((r) => r.owner === id)?.ownerName)).filter((x): x is string => !!x);
  const rest = ids.length - known.length;
  return [...new Set(known), ...(rest ? [`${rest} 명`] : [])].join(' · ');
};
const PEOPLE = <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><path d="M16 3.128a4 4 0 0 1 0 7.744" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><circle cx="9" cy="7" r="4" /></>;
/** 사건에 지도 · 자리 값이 있나(임무 사건 floor_id · map_version_id, 자리 pose). 없으면 「지도에서 보기」 는 흐린 단추(누를 수 없음) */
export const placed = (e: Ev) => { const d = e.data ?? {}; return typeof d.floor_id === 'string' || typeof d.map_version_id === 'string' || (!!d.pose && typeof d.pose === 'object'); };
/** 오른쪽 칸 = 시안 .det. 클립은 클립 사건(clipEvent: data.clip 참 또는 영상 id)이고 로봇이 있을 때만, 누르면 서버 클립을 받아 그 칸에서 튼다 */
function Picked({ e, who, by, to, cancel, run, map }: { e: Ev; who: string; by: string; to: string | null; cancel?: AbortSignal; run: (id: string, from: HTMLElement) => void; map: (robot: string) => void }) {
  const t = toneOf(e), [clip, setClip] = useState<Got>(null), [asked, setAsked] = useState(false), live = useRef(true);
  const [joint, setJoint] = useState<JointLogReplay | { why: string } | null>(null);
  const history = !!e.data?.sim_history;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const load = () => {
    if (!e.robot_id) return;
    setAsked(true); setClip(null);
    records.clips(e.robot_id, cancel, history || playable(e) ? e.id : undefined).then((r) => live.current && setClip({ ok: r.items.find((x) => x.event_id === e.id) }), (x) => live.current && setClip({ why: fail(x) }));
    if (history) records.jointLog(e.robot_id, e.id, cancel).then((r) => live.current && setJoint(r), (x) => live.current && setJoint({ why: fail(x) }));
  };
  const [gone, setGone] = useState(false);   // READY 인데 영상 GET 이 410 CLIP_EXPIRED(보관 기간 지나 지움)
  const got = clip && 'ok' in clip ? clip.ok : undefined, ready = got?.status === 'READY' && got.url && !gone;
  const secs = got?.end_at ? Math.round((Date.parse(got.end_at) - Date.parse(got.start_at)) / 1000) : null;
  const note = gone ? CLIP_EXPIRED : !asked ? '클립 · 눌러서 보기' : !clip ? '클립을 확인하는 중…' : 'why' in clip ? `영상을 볼 수 없습니다. ${clip.why}` : ready ? `클립${secs !== null ? ` · ${secs} 초` : ''}` : got ? reason(got) : '이 사건의 클립이 아직 없습니다.';
  const photo = e.code === 'PHOTO_STORED' && typeof e.data?.photo_id === 'string' && e.data.photo_id ? e.data.photo_id : '', [bad, setBad] = useState(false);
  return <>
    <div className="row" style={{ gap: '7px' }}><span style={{ fontSize: '9.5px', fontWeight: 800, padding: '2px 6px', borderRadius: '5px', background: TONE[t].tag, color: '#fff' }}>{sevOf(e)[2]}</span><b style={{ fontSize: '14px', fontWeight: 800 }}>{titleOf(e, who)}</b></div>
    <div className="ln" style={{ marginTop: '5px' }}>{dots([who, by && by !== who ? by : '', full(e), KIND_NAME[e.category] ?? '기타'])}</div>
    {clipEvent(e) && e.robot_id && <div className="clip" style={{ marginTop: '10px' }} data-clip-box>
      {ready ? <video src={got!.url!} controls autoPlay playsInline preload="metadata" onError={() => { const u = got!.url!; void mediaExpired(u).then((x) => live.current && setGone(x)); }} />
        : <button type="button" className="pl" aria-label={history ? '클립과 관절 재현 보기' : '클립 보기'} data-clip onClick={load}><Ic s={16}><path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" /></Ic></button>}
      <small data-clip-note>{note}</small></div>}
    {history && asked && (joint && !('why' in joint) ? <JointReplay log={joint} at={e.at} />
      : <p className="u33-say" role="status">{joint?.why ?? '관절 기록을 확인하는 중…'}</p>)}
    {photo && !bad ? <div className="clip u33-photo" style={{ marginTop: '10px' }} data-photo="thumb">
      <img src={api.photoUrl(photo, true)} alt="찍은 사진" loading="lazy" decoding="async" onError={() => setBad(true)} /><small>찍은 사진</small></div>
      : e.code === 'PHOTO_STORED' && <div className="ln" data-photo="bad">사진을 불러오지 못함</div>}
    {e.code === 'PHOTO_STORE_FAILED' && <div className="ln" data-photo="failed">사진 저장 실패 · 사진 없음</div>}
    {placed(e) && <div className="ln" data-place><Ic s={14}>{PIN}</Ic><b>자리</b>· 지도에서 보기로 확인</div>}   {/* 값 없는 줄은 뺌 · 빈 상태 글 금지(W169) */}
    {to && <div className="ln" data-sent><Ic s={14}>{PEOPLE}</Ic><b>{to}</b>에게도 알림을 보냈습니다</div>}
    {e.run_id && <button type="button" className="sbtn u33-run" onClick={(x) => run(e.run_id!, x.currentTarget)}><Ic s={15}>{PATH.RUN}</Ic>실행 기록 보기</button>}
    {e.robot_id && placed(e) ? <button type="button" className="act2" data-map onClick={() => map(e.robot_id!)}><Ic s={15}>{PIN}</Ic>지도에서 보기</button>
      : <button type="button" className="act2" data-map="none" disabled title="이 알림에는 지도 자리 값이 없습니다"><Ic s={15}>{PIN}</Ic>지도에서 보기</button>}
  </>;
}
