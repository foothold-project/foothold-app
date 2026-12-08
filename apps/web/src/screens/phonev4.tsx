/** 폰 흐름 4 판(팀장 12/03 07:48 승인 시안 phone-flow-v4 · 화면 꼴 v4-src/screens.html): 홈 · 로봇 대시보드 · 출발 전 점검.
 *  한 면을 선으로 나눈 한 페이지(배경 그림 위에 떠 있는 카드 없음). 머리줄은 이 화면들이 직접 그리고, 정지 단추는 없다(로봇이 움직이는 조종 · 스캔 화면에만).
 *  값은 받은 것만: 로봇 = 서버 목록 · 실시간(rt), 사건 수 = /events 첫 쪽, 점검 = readycheck seqLines(PC 로봇 탭 「순서 점검」 과 같은 판정).
 *  「지도」 칸은 시안의 제안이라 넣지 않고 자리만 비운다(팀장 지시 · 빈 칸 글 없음). 새 API 없음 */
import { useState, type ReactNode } from 'react';
import { batPct, ownerName, type Robot, type User } from '../fake';
import { rt, useRt } from '../rt';
import { api } from '../api';
import { BrandLogo } from '../BrandLogo';
import { Bell } from './history';
import { NONE, useEvents } from './history';
import { BellFace } from '../proto/bar';
import { GAITS, GAIT_NOTE, gaitShown } from '../gait';
import { KIND_NAME, robotKind } from '../fleetorder';
import { seqLines, type SeqLine } from './readycheck';
import { floorsOf, useTree } from './mapbase';
import { useRender } from './u7/renders';
import type { TabId } from '../menu';
import { Turn } from './pageturn';
import './phonev4.css';

const Ic = ({ s = 18, children }: { s?: number; children: ReactNode }) => <svg className="p4-ic" viewBox="0 0 24 24" style={{ width: s, height: s }} aria-hidden="true">{children}</svg>;
export const P4I = {
  back: <path d="m15 18-6-6 6-6" />,
  dog: <><path d="M4 13h11l3-3h2v4l-2 1H5z" /><path d="M6 15l-1 4M10 15v4M14 15l1 4M17 15l1 4" /></>,
  drive: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" /></>,
  log: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 9h8M8 13h8M8 17h5" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68 1.65 1.65 0 0 0 10 3.17V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.32.22.66.22 1" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  swap: <><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></>,
  refresh: <><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /></>,
  scan: <><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 12h10" /></>,
  check: <path d="M20 6 9 17l-5-5" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
  alert: <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4M12 17h.01" /></>,
  wait: <circle cx="12" cy="12" r="3" />,
  map: <><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z" /><path d="M9 4v14M15 6v14" /></>,
};
export const P4Icon = Ic;
/** 폰 지도 탭 · 홈 지도 칸이 함께 세는 층: 승인 판이 있는 실제 현장 층(시뮬 전용 현장 뺌 · 두 곳 수가 같게) */
export const mapPlaces = (tree: Parameters<typeof floorsOf>[0]) => floorsOf(tree).filter((p) => !!p.floor.approved_version_id && (p.site as { purpose?: string }).purpose !== 'SIM');
/** 로봇 목록의 위치 층 id(없으면 null) */
export const floorOf = (r: Robot) => (r.location as { floor_id?: string } | null | undefined)?.floor_id ?? null;
// 5 판 바탕 그림(팀장 12/03 12:07 4번 「배경 이미지를 쓴다」 · 승인 11 로그인 바탕과 같은 그림 · 어둠 = 점토 공장 · 밝음 = 점토 지형). CSS 는 공개 폴더 주소를 몰라 여기서 넘김
if (typeof document !== 'undefined') {
  const B = import.meta.env.BASE_URL ?? '/', st = document.documentElement.style;
  st.setProperty('--p5-art-d', `url(${B}art/login/phone_plant_dark_land.webp)`);
  st.setProperty('--p5-art-l', `url(${B}art/login/phone_terrain_light_land.webp)`);
}
/** 로봇 그림(공개 빌드에 든 회색 Go2 · 등록 화면과 같은 그림) */
export const P4_ROBOT = `${import.meta.env.BASE_URL}art/pair/go2_app.webp`;

/** 한 페이지 머리줄(시안 .hd): 바탕과 같은 면 · 아래 선 하나 · 왼쪽 「뒤로」 · 오른쪽 칸 */
export function P4Head({ back, title, right, label }: { back?: () => void; title: ReactNode; right?: ReactNode; label?: string }) {
  return <div className="p4-hd" data-p4-head>
    {back && <button type="button" className="p4-back" aria-label={label ?? '뒤로'} onClick={back} data-p4-back><Ic s={20}>{P4I.back}</Ic></button>}
    {title}<span className="p4-sp" />{right}
  </div>;
}

/** 배터리 알약(시안 .bat · 칸 채움 = 남은 양) */
export const P4Bat = ({ v }: { v: number }) => <span className="p4-bat" style={{ ['--soc' as string]: `${Math.max(0, Math.min(100, v))}%` }}><i />{batPct(v)} %</span>;
export const P4Kind = ({ r }: { r: Robot }) => { const k = robotKind(r); return <span className={`p4-tag t-${k}`}>{KIND_NAME[k] === '실제' ? '실기' : KIND_NAME[k]}</span>; };

/** 로봇 한 대의 상태 점 · 글(대시보드 카드 · 홈 아래 띠가 같이 씀) */
export function botState(r: Robot, me: string): { dot: '' | 'off' | 'warn' | 'bad'; text: string; other: string } {
  const l = rt.get(r.id), h = l.holder ?? r.holder ?? null;
  const other = h && !l.lease && h.type === 'USER' && h.id !== me ? `${h.name || '다른 사람'} 조종 중` : '';
  if (!r.online) return { dot: r.status ? 'bad' : 'off', text: r.unknown ? '상태 확인 중' : r.status ? '연결 끊김' : '연결 전', other };
  if (l.lease) return { dot: '', text: '조종 중', other };
  if (other) return { dot: 'warn', text: '사람 조종', other };
  if (l.state?.latched || r.status === 'STOP_LATCHED') return { dot: 'bad', text: '정지 잠금', other };
  if (r.status === 'RUNNING' || r.run) return { dot: '', text: '임무 중', other };
  return { dot: '', text: '대기', other };
}

function MeMenu({ user, roleName, logout }: { user: User; roleName: string; logout?: () => void }) {
  const [open, setOpen] = useState(false);
  return <span className="p4-mewrap">
    <button type="button" className="p4-me" aria-expanded={open} aria-label={`${user.name} · 내 메뉴`} onClick={() => setOpen(!open)} data-p4-me><i>나</i><span translate="no">{user.name}</span></button>
    {open && <span className="p4-pop" role="menu"><b>{user.name}({roleName})</b>
      {logout && <button type="button" className="p4-btns" role="menuitem" onClick={() => { setOpen(false); logout(); }} data-menu-logout>로그아웃</button>}</span>}
  </span>;
}

const TODAY = () => new Date().toDateString();
/** 홈(5 판 · 팀장 12/03 12:07 4 · 5번): 윗줄 = proto u1_1 결 유리 알약(로봇 칩 · 로고 · 종 · 나), 바탕 = 고른 로봇이 선 층의 컬러 3D 렌더(없으면 승인 로그인 그림),
 *  13:30 1번으로 바뀜: 바탕 그림 · 임무 카드 없이 왼쪽 Go2 그림 · 오른쪽 메뉴 다섯 줄(로봇 · 조종 · 지도 · 기록 · 설정) */
export function PhoneHome({ user, roleName, robots, robot, go, logout, cancel, light }: { user: User; roleName: string; robots: Robot[]; robot?: Robot; go: (t: TabId, id?: string) => void;
  logout?: () => void; cancel?: AbortSignal; light: boolean }) {
  useRt();
  const ev = useEvents(NONE, cancel, 50), today = ev.items.filter((e) => new Date(e.at).toDateString() === TODAY());
  const n = (s: string) => today.filter((e) => e.severity === s).length;
  const l = robot ? rt.get(robot.id) : null, g = l ? gaitShown(l.state) : null, gName = g ? GAITS.find((x) => x.g === g)?.name : '';
  const st = robot ? botState(robot, user.id) : null;
  const { tree } = useTree(cancel, true), places = mapPlaces(tree);
  const fid = robot ? floorOf(robot) : null, place = places.find((p) => p.floor.id === fid);
  const sites = new Set(places.map((p) => p.site.id)).size;
  const cells: { id: TabId; t: string; ic: ReactNode; a: string; b: string; pri?: boolean; to: () => void }[] = [
    { id: 'fleet', t: '로봇', ic: P4I.dog, a: `내 로봇 ${robots.length} 대`, b: '등록 · 연결 확인', to: () => go('fleet') },
    { id: 'drive', t: '조종', ic: P4I.drive, a: robot ? `${robot.name}${gName ? ` · ${gName}` : ''}` : '', b: robot ? '출발 전 점검 뒤' : '', pri: true, to: () => (robot ? go('check', robot.id) : go('fleet')) },
    { id: 'map', t: '지도', ic: P4I.map, a: places.length ? `현장 ${sites} · 층 ${places.length}` : '', b: place ? `${place.site.name} ${place.floor.name}` : '', to: () => go('map') },
    { id: 'history', t: '기록', ic: P4I.log, a: ev.busy && !ev.items.length ? '' : `오늘 사건 ${today.length}`, b: today.length ? `위험 ${n('ERROR')} · 주의 ${n('WARN')}` : '', to: () => go('history') },
    { id: 'settings', t: '설정', ic: P4I.gear, a: '계정 · 알림', b: '밝기', to: () => go('settings') },
  ];
  // 팀장 12/03 13:30 1번 「홈은 깔끔하게 · 왼쪽 우리 Go2 그림 하나 + 메뉴 단추 다섯만」: 바탕 그림 · 임무 카드 뺌. Go2 = 앱 로봇 탭 조명으로 렌더한 glb 그림(P4_ROBOT · 생성형 아님)
  //  로봇이 없으면 같은 자리에 빈 충전대 그림(승인 빈 상태 그림 art/empty/robot) · 「로봇 등록」 하나(팀장 2번 · 처음 앱을 연 때) · 바탕 = 승인 생성 그림(mai 14:08 2번)
  const empty = `${import.meta.env.BASE_URL}art/empty/robot_${light ? 'light' : 'dark'}.webp`;
  return <section className={`p4 p4-home p5-home${robot && st ? ' p5-plain' : ' p5-norobot'}${light ? ' L' : ' D'}`} aria-label="홈" data-p4="home">
    <div className="p5-top" data-p4-head>
      <span className="p5-logo"><BrandLogo kind="primary" h={18} lit tone={light ? 'light' : 'dark'} /></span>
      <span className="p4-sp" />
      <span className="p5-gl p5-bell p4-bell"><Bell cancel={cancel} face={(k) => <BellFace unread={k} round />} pop={`fh${light ? ' light' : ''}`} /></span>
      <span className="p5-gl p5-mebox"><MeMenu user={user} roleName={roleName} logout={logout} /></span>
    </div>
    <div className="p5-hero" data-p5-hero>
      {robot && st ? <>
        <img className="p5-go2" src={P4_ROBOT} alt="" data-p5-go2 />
        <button type="button" className="p5-who" onClick={() => go('fleet')} aria-label={`${robot.name} · 로봇 바꾸기`} data-p4-switch>
          <b translate="no">{robot.name}</b><span className={`p4-dot ${st.dot}`} /><span className="p4-mu">{st.text}</span>{robot.battery != null && <P4Bat v={robot.battery} />}</button></>
        : <>
        <img className="p5-go2 p5-empty" src={empty} alt="" data-p5-empty />
        <b className="p5-none-h">{robots.length ? '고른 로봇이 없습니다' : '등록한 로봇이 없습니다'}</b>
        <button type="button" className="p4-btnp p5-none-b" onClick={() => go('fleet', robots.length ? undefined : 'add')} data-robot-connect><Ic s={16}>{P4I.plus}</Ic>{robots.length ? '로봇 고르기' : '로봇 등록'}</button></>}
    </div>
    <nav className="p5-menu" aria-label="홈 메뉴">
      {cells.map((c) => <button key={c.id} type="button" className={`p5-mi${c.pri ? ' pri' : ''}`} onClick={c.to} data-p4-cell={c.id}>
        <span className="p4-cic"><Ic s={19}>{c.ic}</Ic></span><b>{c.t}</b><span className="p5-mia">{[c.a, c.b].filter(Boolean).join(' · ')}</span>
        <Ic s={16}><path d="m9 6 6 6-6 6" /></Ic></button>)}
    </nav>
  </section>;
}

/** 로봇 대시보드(시안 robots): 내 로봇이 한 화면에 · 칸을 누르면 고름 · 「조종」 = 출발 전 점검 → 조종 · 「+ 로봇 등록」 = 등록 연결 페이지 */
/** 폰 내 로봇 한 쪽 = 시안 3 × 2 */
export const ROBOT_PER = 6;
export function PhoneRobots({ user, robots, picked, pick, go, refresh, scan, light, canAdd }: { user: User; robots: Robot[]; picked?: string; pick: (id: string) => void;
  go: (t: TabId, id?: string) => void; refresh: () => void; scan: (r: Robot) => void; light: boolean; canAdd: boolean }) {
  useRt();
  // 시안은 여섯 대(3 × 2). 그보다 많아도 칸 크기는 시안 그대로(한 줄 3 대 · 한 화면 두 줄) 두고 아래로 넘김(mai 09:05 2 항: 이름 · 상태 · 배터리 · 설명이 다 보이게)
  // 6 대 넘으면 안쪽 스크롤 대신 한 쪽 3 × 2 + 칸 아래 가운데 쪽 넘김(스크롤바 금지 · 쪽 넘김 아래 가운데 12/03 22:30 · FIX-LIST 다듬기 46 · MB61)
  const more = robots.length > ROBOT_PER, on = robots.filter((r) => r.online).length, cols = robots.length <= 4 ? 2 : 3;
  const pages = Math.ceil(robots.length / ROBOT_PER), [pg, setPg] = useState(0), at = Math.min(pg, Math.max(0, pages - 1));
  const shown = more ? robots.slice(at * ROBOT_PER, at * ROBOT_PER + ROBOT_PER) : robots, rows = more ? 2 : Math.max(1, Math.ceil(robots.length / cols));
  return <section className={`p4 p4-robots${light ? ' L' : ' D'}`} aria-label="내 로봇" data-p4="robots">
    <P4Head back={() => go('home')} title={<><h1>내 로봇</h1><span className="p4-mu p4-cnt">{robots.length}</span></>}
      right={<><span className="p4-row p4-mu p4-legend"><span className="p4-row"><span className="p4-dot" />연결 {on}</span>{robots.length > on && <span className="p4-row"><span className="p4-dot off" />연결 전 {robots.length - on}</span>}</span>
        {canAdd && <button type="button" className="p4-btnp p4-hbp" onClick={() => go('fleet', 'add')} data-pair-start data-robot-connect><Ic s={16}>{P4I.plus}</Ic>로봇 등록</button>}</>} />
    <div className={`p4-body p4-grid${more ? ' more' : ''}`} style={{ gridTemplateColumns: `repeat(${cols},1fr)`, gridTemplateRows: `repeat(${rows},minmax(120px,1fr))` }} data-p4-page={more ? at : undefined}>
      {shown.map((r, i) => {
        const st = botState(r, user.id), off = !r.online, sel = r.id === picked, real = robotKind(r) === 'real';
        return <div key={r.id} className={`p4-bot${sel ? ' sel' : ''}${i % cols < cols - 1 ? ' br' : ''}${i < (rows - 1) * cols ? ' bb' : ''}`} data-p4-bot={r.id}>
          <button type="button" className="p4-botpick" aria-pressed={sel} aria-label={`${r.name} 고르기`} onClick={() => pick(r.id)}><img src={P4_ROBOT} alt="" className={off ? 'off' : undefined} /></button>
          <div className="p4-botmain">
            <div className="p4-binfo">
              <div className="p4-row" style={{ gap: 6 }}><b className="p4-bname" translate="no">{r.name}</b><P4Kind r={r} />{sel && <span className="p4-tag p4-tag-sel">고름</span>}</div>
              <div className="p4-row p4-bline"><span className="p4-row" style={{ gap: 6 }}><span className={`p4-dot ${st.dot}`} />{st.text}</span>{!off && r.battery != null && <P4Bat v={r.battery} />}</div>
              <div className="p4-mu p4-bsub">{st.other || ownerName(r)}</div>
            </div>
            <div className="p4-bact">
              {off ? <button type="button" className="p4-btnl p4-bb" onClick={refresh} data-p4-recheck><Ic s={14}>{P4I.refresh}</Ic>연결 확인</button>
                : st.other ? <button type="button" className="p4-btns p4-bb" onClick={() => go('drive', r.id)} data-p4-view>보기</button>
                : <button type="button" className="p4-btnp p4-bb" onClick={() => { pick(r.id); go('check', r.id); }} data-p4-drive>조종</button>}
              {real && !off && <button type="button" className="p4-btnl p4-bb p4-bscan" onClick={() => scan(r)} data-scan-start><Ic s={14}>{P4I.scan}</Ic><span className="p4-bscan-t">지도 스캔</span></button>}
            </div>
          </div>
        </div>;
      })}
      {more && <Turn at={at} pages={pages} go={setPg} label="내 로봇" />}
    </div>
  </section>;
}

const SKIP_FAIL = '건너뛴 기록을 남기지 못해 넘어가지 않았습니다. 연결을 확인하고 다시 누르세요.';
const hm = (t: Date) => `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
/** 출발 전 점검(시안 pre): 왼쪽 결과 · 오른쪽 일곱 줄을 선 하나로 나눈 한 면. 판정은 PC 로봇 탭 「순서 점검」(seqLines) 그대로 · 보기 전용.
 *  막힘이 없으면 「조종 시작」, 막히면 「다시 점검」 + 「나중에」(조종 화면으로 · 조종 가부는 조종 화면 판정). 다시 점검 = 서버 값 다시 받기만(로봇 명령 없음) */
export function PhonePre({ robot, server, go, again, light }: { robot: Robot; server: boolean; go: (t: TabId, id?: string) => void; again: () => void; light: boolean }) {
  useRt();
  const [at, setAt] = useState(() => new Date());
  const l = rt.get(robot.id), lines: SeqLine[] = seqLines(robot, server, l.state ?? null, robotKind(robot) === 'sim', rt.link().latencyMs);
  const first = lines.find((x) => x.state === 'blocked');
  const toDrive = () => go('drive', robot.id);
  // 「나중에」 = 막힌 채 건너뜀(MB43 · 건너뛰면 기록에 남긴다): 기록이 남은 뒤에만 조종 화면으로. 기록 실패(옛 서버 404 · 끊김)면 이 화면에 알리고 머문다(FIX-LIST 0131 4)
  const [skipping, setSkipping] = useState(false), [skipWhy, setSkipWhy] = useState('');
  const later = () => {
    if (skipping || !first) return;
    setSkipping(true); setSkipWhy('');
    api.precheckSkip(robot.id, first.name).then(toDrive, () => { setSkipping(false); setSkipWhy(SKIP_FAIL); });
  };
  // 배경(팀장 12/03 13:30 2번 「언제 이 화면을 보나」): 출발 직전 = 로봇이 선 층의 실제 3D 렌더(곧 걸을 곳) · 없으면 등록 화면과 같은 무대 바탕
  const { tree } = useTree(undefined, true), fid = floorOf(robot), here = mapPlaces(tree).find((p) => p.floor.id === fid);
  const bgUrl = useRender(here?.floor.approved_version_id ?? undefined, 'persp');
  return <section className={`p4 p4-pre${light ? ' L' : ' D'}${bgUrl ? ' p5-site' : ''}`} aria-label={`${robot.name} 출발 전 점검`} data-p4="pre" style={bgUrl ? { ['--p5-site' as string]: `url(${bgUrl})` } : undefined}>
    <P4Head back={() => go('home')} title={<h1><span translate="no">{robot.name}</span> 출발 전 점검</h1>} right={<span className="p4-mu p4-small b">{hm(at)} 점검</span>} />
    <div className="p4-body p4-split">
      <div className="p4-pl">
        <span className={`p4-pico${first ? ' bad' : ''}`}><Ic s={20}>{first ? P4I.alert : P4I.check}</Ic></span>
        <b className="p4-ph" role={first ? 'alert' : 'status'} data-check-head>{first ? `${first.name} 막힘` : '막힌 단계가 없습니다'}</b>
        <span className="p4-mu p4-pt">{first ? first.fix ?? first.why : '보기 전용입니다. 조종 가부는 조종 화면이 정합니다.'}</span>
        {skipWhy && <span className="p4-pt bad" role="alert" data-p4-skip-fail>{skipWhy}</span>}
        <span className="p4-grow" />
        <div className="p4-row" style={{ gap: 8 }}>
          {first ? <><button type="button" className="p4-btnp p4-flex" onClick={() => { again(); setAt(new Date()); }} data-p4-again><Ic s={16}>{P4I.refresh}</Ic>다시 점검</button>
            <button type="button" className="p4-btns p4-flex" onClick={later} disabled={skipping} data-p4-later>나중에</button></>
            : <><button type="button" className="p4-btns p4-flex" onClick={() => { again(); setAt(new Date()); }} data-p4-again><Ic s={16}>{P4I.refresh}</Ic>다시 점검</button>
              <button type="button" className="p4-btnp p4-flex" onClick={toDrive} data-p4-go><Ic s={16}>{P4I.drive}</Ic>조종 시작</button></>}
        </div>
      </div>
      <div className="p4-vl" />
      <div className="p4-pr" data-chk>
        {lines.map((x) => <div key={x.key} className={`p4-ck ${x.state}`} data-check={x.key} data-state={x.state} title={x.why}>
          <span className="p4-ckm"><Ic s={12}>{x.state === 'ok' ? P4I.check : x.state === 'blocked' ? P4I.x : P4I.wait}</Ic></span>{x.name}<span className="p4-sp" /><span className="p4-ckv">{x.value}</span></div>)}
      </div>
    </div>
  </section>;
}

export { GAIT_NOTE };
