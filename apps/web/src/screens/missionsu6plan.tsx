/** 시안 u6_3 · u6_4 · u6_5 만들기와 u15_1 시간 넘김 알림. 머리줄(이름 · 지도 · 로봇 · 걷기 모드 · 시간 칩 · 목록 / 노드 / 지도) · 가운데 · 왼쪽 · 오른쪽 «이 임무» 모두 시안 DOM.
 *  편집 상태 · 저장 · 저장 확인 · 충돌 · 휴지통 · 저장 기록은 지도 탭 편집 칸과 같은 훅(missions.tsx usePlanEdit) */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Estimate, Mission, Scenario, ScenarioWrite } from '../../../contracts/ts';
import { REHEARSAL, toRobot, type Robot, type User } from '../fake';
import { GAIT_NOTE } from '../gait';
import { floorName, Note, type Msg, type Place } from './maps';
import { keptPlan, usePlanEdit } from './missions';
import { GAIT_MEASURED, Guess, SimMeasured, hm, hourOf, mins, MODES, roughEst, taskSeconds, type Plan } from './missiontab';
import { CAM_LABEL, IC, Ic, SWAP_IC, Why, camBot, camNext, dist, stopHeads } from './missionsu6';
import { blockOf, candPoint, candsOf, EditMap, insert, ListPane, MapSteps, NodePane, useDraftRoute, type Cand, type Look } from './missionsu6edit';
import { has3D, type Cam3 } from './missionsu6map3d';
import { TimeGrid } from './missionsu6b4';
import { plainName } from './missionkinds';
import { RouteStage } from './missionsu6';
import type { Rehearse as AtMap } from './keep';
import { KIND_NAME, robotKind } from '../fleetorder';
import { canDrive, useServerDrive } from '../serverdrive';
import { api, type ApiFail } from '../api';
import { Hint, KeyLine } from './u4/robotu4';
import { rt } from '../rt';


type Props = { id: string; floor: string; robot: string; gait: string; user: User; robots: Robot[]; cancel?: AbortSignal; places: Place[]; p: Plan; jobs: Record<string, Mission>; at?: AtMap | null;
  /** 조직 임무 목록(GET /scenarios) · 이 지도 할 일 후보를 모은다(W131) */ scens?: Scenario[] | null;
  /** 일정 칸 임무 이름(시나리오 목록에서 · ScheduleSlot.scenario_name 이 오면 그것) */ names: (id: string | null) => string | undefined;
  close: () => void; saved: (id: string) => void; rehearse: (id: string) => void };

/** 저장으로 새 id 가 생기면 그 id 로 다시 연다(지도 탭 편집 칸과 같음) */
export function MissionPlan(props: Props) {
  const [cur, setCur] = useState(props.id), [msg, setMsg] = useState<Msg>(null), [look, setLook] = useState<Look>('list');
  const { p, robot, gait } = props;
  // 새 임무 고르기(u6_2)에서 고른 로봇 · 걷기 모드를 일정 칸 값으로(예상 · 시간 넘김 판정이 그 값으로 나온다)
  useEffect(() => { if (robot && p.rid !== robot) p.setRid(robot); if (gait && p.gait !== gait) p.setGait(gait as Plan['gait']); }, [robot, gait]);   // eslint-disable-line react-hooks/exhaustive-deps
  return <Body key={cur} {...props} id={cur} look={look} setLook={setLook} msg={msg}
    done={(x, m) => { setMsg(m); if (x) { props.saved(x.id); if (x.id !== cur) setCur(x.id); } }} />;
}

/** 새 임무 「저장하고 모의 실행」: 첫 저장 뒤 새로 붙는 Body 가 이어 받을 표시(img7) */
export const runNext = { at: 0 };
function Body({ id, floor, user, robots, cancel, places, p: p0, jobs, at, scens, names, close, rehearse, look, setLook, msg, done }: Props & { look: Look; setLook: (l: Look) => void; msg: Msg; done: (x: { id: string } | null, m: Msg) => void }) {
  // 저장 전 새 임무(id 없음)에는 일정 칸 예상(목록에서 고른 다른 임무의 값)을 쓰지 않는다 · 기본 로봇을 미리 고른 뒤(B4 12/02) 새 임무 칸에 남의 길이가 보였음
  const p = id ? p0 : { ...p0, est: null, estErr: '', late: false };
  const e = usePlanEdit('scenarios', id, user, cancel, (x, m) => done(x, m));
  const body = e.body as ScenarioWrite | null, ro = !!e.view || !e.editable;
  const { x, route, checking } = useDraftRoute(body, id, floor, places, cancel, at);
  const block = blockOf(body, route, checking);
  const pointHint = look === 'list' && body?.waypoints.length === 0;
  useEffect(() => { e.setBlock(block); }, [block]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [timeOpen, setTimeOpen] = useState(false), timeBox = useRef<HTMLSpanElement>(null);
  // 뜬 시간 칸은 빈 곳 왼쪽 누름 · Esc 로 닫힘(22:30 공통 지적) · Esc 는 여기서 먹어 「Esc = 임무 목록」 이 함께 돌지 않게
  useEffect(() => { if (!timeOpen) return;
    const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); setTimeOpen(false); } };
    const d = (ev: PointerEvent) => { if (ev.button === 0 && timeBox.current && !timeBox.current.contains(ev.target as Node)) setTimeOpen(false); };
    addEventListener('keydown', k, true); addEventListener('pointerdown', d, true);
    return () => { removeEventListener('keydown', k, true); removeEventListener('pointerdown', d, true); }; }, [timeOpen]);
  const [sel, setSel] = useState<number | 'end' | null>(null), [adding, setAdding0] = useState(false), [ins, setIns] = useState<number | null>(null), [pending, setPending] = useState<Mission | null>(null), [last, setLast] = useState<number | null>(null);
  // 시안처럼 처음엔 첫 할 일을 골라 자세히를 보인다(한 번만)
  const first = useRef(true);
  useEffect(() => { if (first.current && body?.waypoints.length) { first.current = false; setSel(0); } }, [body]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 되돌리기(팀장 12/03 22:30 그림 248): 고치기 전 초안을 쌓아 「되돌리기」 · Ctrl+Z 로 하나씩 되돌림
  const hist = useRef<ScenarioWrite[]>([]), [, setHn] = useState(0);
  const put = (b: ScenarioWrite) => {
    if (e.lock || ro || !body) return;
    hist.current = [...hist.current.slice(-49), body]; setHn(hist.current.length);
    // 방금 넣은 것 = 처음 달라진 자리(사이에 끼워도 · W131)
    if (b.waypoints.length > body.waypoints.length) { const k = b.waypoints.findIndex((w, i) => w !== body.waypoints[i]); setLast(k < 0 ? b.waypoints.length - 1 : k); } else setLast(null);
    e.setBody(b); e.setBad([]); e.setMsg(null);
  };
  const undo = () => { const b = hist.current.pop(); setHn(hist.current.length); if (!b || e.lock || ro) return; e.setBody(b); e.setBad([]); e.setMsg(null); setSel(null); setLast(null); };
  useEffect(() => { const k = (ev: KeyboardEvent) => { if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z' && !(ev.target as HTMLElement)?.closest?.('input,textarea')) { ev.preventDefault(); undo(); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k); });
  const ed = body && { body, put, ro, jobs, base: id ? (e.base as ScenarioWrite | null) : null };
  const setAdding = (b: boolean, k?: number) => { setAdding0(b); setIns(b ? k ?? null : null); };
  // W131: 이 지도(층) 할 일 후보 · 목록 «새 할 일» 이 같은 것. 고르면 k 자리에 끼우고 그 줄을 고른다
  const cands = useMemo(() => candsOf(scens, route.floor, jobs, route), [scens, route.floor, jobs, route.v]);   // eslint-disable-line react-hooks/exhaustive-deps
  const putCand = (c: Cand, k: number) => { const w = candPoint(route, c); if (!w || !ed) return; insert(ed, k, w); setSel(k); setAdding(false); };
  const r = robots.find((y) => y.id === p.rid), g = p.gait, gName = MODES.find(([, v]) => v === g)?.[0];
  const place = route.place ?? places.find((y) => y.floor.id === floor);
  const seg = (v: Look, label: string, cls: string, d: React.ReactNode) => <button type="button" className={`${look === v ? 'on ' : ''}${cls}`} aria-pressed={look === v} data-look={v} onClick={() => setLook(v)}><Ic d={d} />{label}</button>;
  const nameBad = e.bad.find((b) => b.at === 'name');
  const pick = (i: number | null) => { setSel(i); };
  const full = look === 'map' && !!body;   // v3k: 지도 보기는 머리줄 아래 전부 3D · 단추 · 칸은 그 위에 뜸(mai 12/03 12:27) · 머리줄(이름 · 단추)은 목록 · 노드와 같은 자리(팀장 12/03 22:30 그림 248)
  const map = (top: boolean, cam?: Cam3, guide?: boolean) => ed && <EditMap e={ed} x={x} route={route} sel={typeof sel === 'number' ? sel : null} setSel={pick} pending={pending ?? null} top={top} at={ins} cam={cam} guide={guide}
    setPending={(m) => { setPending(m); if (!m) setAdding(false); }} robot={r} />;
  // 목록으로 = 기록 사건 자세히(#n-back)와 같은 단추 · 같은 자리(왼쪽 위 첫 칸 · 22:30 공통 지시 「목록으로는 같은 자리」). Esc 도 같음.
  //   자리 = 기록 사건 자세히 #n-back 의 화면 좌표(왼쪽 45 · 위 107 px, 1920×1080 Codex 실측): .hdr(왼쪽 24 · 위 84)에서 왼쪽 21 · 위 23 띄움
  const back = <button type="button" className="btns" aria-label="목록으로" title="임무 목록 (Esc)" style={{ height: '38px', width: '38px', minWidth: '38px', padding: 0, borderRadius: '12px', flex: 'none', alignSelf: 'flex-start', margin: '23px 4px 0 21px' }} onClick={close} data-back-list>
    <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }} aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg></button>;
  const save = !ro && body && <button type="button" className="btnp" style={{ height: '44px', padding: '0 18px', fontSize: '14.5px', whiteSpace: 'nowrap' }} disabled={e.lock || !!block || (!e.dirty && !!id)}
    aria-describedby={block ? (pointHint ? 'plan-waypoints-required' : 'plan-block') : undefined} title={block ?? undefined} onClick={() => e.save()} data-save>
    <Ic d={IC.check} />{e.busy ? '저장하는 중…' : id && !e.dirty ? '저장됨' : '저장'}</button>;
  // 취소(장부 N1 「이름 입력 · 취소」): 목록으로(‹ · Esc)는 작성 중인 것을 남겨 다시 열면 이어 쓰고, 취소는 저장 안 한 것을 버리고 목록으로.
  //   버릴 것이 있으면 지도 편집 나가기 확인(mapedit 「버리고 나가기 · 계속 편집」)과 같은 한 줄 확인을 거침
  const [quit, setQuit] = useState(false);
  const discard = () => { e.snap.current = null; e.keep.current = false; delete keptPlan.drafts[e.key]; keptPlan.now = false; close(); };
  const cancelBtn = !ro && body && (!id || e.dirty) && <button type="button" className="btns" style={{ height: '44px', padding: '0 16px', fontSize: '14.5px', whiteSpace: 'nowrap' }} disabled={e.lock}
    onClick={() => (e.dirty ? setQuit(true) : discard())} title={id ? '고친 것을 버리고 목록으로' : '이 임무를 만들지 않고 목록으로'} data-cancel>취소</button>;
  const quitRow = quit && <div className="row" role="group" aria-label="취소 확인" style={{ gap: '10px' }} data-cancel-ask>
    <span className="lab" style={{ fontSize: '14px', whiteSpace: 'nowrap' }}>{id ? '고친 것을 버릴까요?' : '이 임무를 만들지 않고 버릴까요?'}</span>
    <button type="button" className="btnp" style={{ height: '44px', padding: '0 18px', fontSize: '14.5px', whiteSpace: 'nowrap' }} onClick={discard} data-cancel-yes>버리고 나가기</button>
    <button type="button" className="btns" style={{ height: '44px', padding: '0 16px', fontSize: '14.5px', whiteSpace: 'nowrap' }} onClick={() => setQuit(false)} data-cancel-no>계속 편집</button></div>;
  useEffect(() => { if (!quit) return; const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); setQuit(false); } };
    addEventListener('keydown', k, true); return () => removeEventListener('keydown', k, true); }, [quit]);
  const undoBtn = !ro && body && <button type="button" className="btns" style={{ height: '44px', padding: '0 16px', fontSize: '14.5px', whiteSpace: 'nowrap' }} disabled={e.lock || !hist.current.length} onClick={undo} title="Ctrl + Z" data-undo>되돌리기</button>;
  const segs = <div className="seg2 wseg" role="group" aria-label="목록 · 노드 · 지도 보기">{seg('list', '목록', 'w-list', IC.list)}{seg('node', '노드', 'w-node', IC.node)}{seg('map', '지도', 'w-pin', IC.pin)}</div>;
  // v3k: Esc = 임무 목록(우클릭 부채가 떠 있으면 부채만 닫음)
  useEffect(() => { if (!full) return; const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape' && !ev.defaultPrevented && !document.querySelector('[data-radial]') && !(ev.target as HTMLElement)?.closest?.('input,textarea')) close(); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [full, close]);
  // 팀장 12/06 img7 「이 임무 모의 실행 단추가 안 켜짐」: 저장 전이라 꺼져 있었고 까닭은 마우스 올림 글에만 있었음.
  //  저장할 수 있으면 단추를 켜고 「저장하고 모의 실행」 = 저장 → 저장이 끝나면 그 임무로 모의 실행
  //  새 임무는 첫 저장으로 id 가 생겨 Body(key={cur}) 가 새로 붙음 → 상태 runAfter 가 사라졌음(Codex 20:25 img7 막음). 15 초 안의 새 저장 뒤 첫 붙음이면 이어서 모의 실행
  const [runAfter, setRunAfter] = useState(() => !!id && Date.now() - runNext.at < 15_000), wasBusy = useRef(false);
  const canSave = !ro && !!body && !e.lock && !block && (e.dirty || !id);
  useEffect(() => {
    if (runAfter && id && !e.dirty && !e.busy && !e.lock) { runNext.at = 0; setRunAfter(false); rehearse(id); }
    else if (runAfter && wasBusy.current && !e.busy && e.dirty) { runNext.at = 0; setRunAfter(false); }   // 저장 실패 = 기다림을 풂(까닭은 저장 줄에)
    wasBusy.current = e.busy;
  }, [runAfter, id, e.dirty, e.busy, e.lock]);   // eslint-disable-line react-hooks/exhaustive-deps
  const ready1 = !!id && !e.dirty && !e.lock && !block;
  const this1 = (box?: React.CSSProperties) => <This p={p} robots={robots} rehearse={() => { if (ready1) rehearse(id); else if (canSave) { if (!id) runNext.at = Date.now(); setRunAfter(true); e.save(); } }} ready={ready1 || canSave} saveFirst={!ready1 && canSave} busy={runAfter} names={names} box={box}
    len={route.pr?.r?.est_distance_m ?? null} task={body ? taskSeconds(body.waypoints, jobs) : null} />;
  return <section aria-label="임무 편집" data-plan data-full={full || undefined}>
    {<div className="hdr">
      {back}
      <input className="ttl" data-name aria-label="임무 이름" placeholder="새 임무" maxLength={128} readOnly={ro} aria-invalid={!!nameBad} value={body?.name ?? ''}
        onChange={(ev) => body && put({ ...body, name: ev.target.value })} style={{ fontSize: '26px', marginRight: '6px', background: 'none', border: '0', color: 'inherit', outline: 'none', width: `${Math.max(4, (body?.name ?? '').length + 1)}em`, maxWidth: '420px', padding: 0 }} />
      <span className="lab" style={{ marginRight: '8px' }}>{e.view ? `${e.view.number}번째 저장 · 보기만` : e.archived ? '휴지통' : !id ? '작성 중' : e.dirty ? '고치는 중' : '저장됨'}</span>
      <span className="g dk chip"><Ic d={IC.map} />{place ? floorName(place.floor.name) : '층 고르지 않음'}<small>{route.v ? `판 ${route.v.number}` : ''}</small></span>
      <span className="g dk chip"><Ic d={IC.robot} />{r ? <span translate="no">{r.name}</span> : '로봇 고르지 않음'}<small>{r ? KIND_NAME[robotKind(r)] : ''}</small></span>
      <span className="g dk chip"><Ic d={IC.mount} />{gName ?? '걷기 모드 고르기'}<small>{g ? GAIT_NOTE[g] : ''}</small></span>
      {/* 투입 시간(MS64 「지도 → 로봇 → 걷기 모드 → 투입 시간 → 모의 실행 → 일정」 · FIX-LIST 다듬기 26): 시간 칩을 누르면 바로 아래 10 분 칸(일정에 추가와 같은 TimeGrid) */}
      <span ref={timeBox} style={{ position: 'relative' }}>
        <button type="button" className="g dk chip" aria-expanded={timeOpen} aria-label={`투입 시간 ${p.start} ~ ${p.end} 바꾸기`} data-time-chip onClick={() => setTimeOpen((o) => !o)}><Ic d={IC.clock} />{p.start} ~ {p.end}<small>바꾸기</small></button>
        {timeOpen && <div className="pane" style={{ left: 0, top: 'calc(100% + 8px)', width: '372px', padding: '6px 20px 16px', zIndex: 30 }} data-time-pane>
          <TimeGrid p={p} robotName={r?.name} busy={(p.slots ?? []).filter((y) => y.robot_id === p.rid)} close={() => setTimeOpen(false)} /></div>}</span>
      <div className="row" style={{ marginLeft: 'auto', gap: '10px' }}>
        {quitRow || <>{cancelBtn}{undoBtn}{save}</>}{segs}</div>
    </div>}
    {!body ? <div className="pane" style={{ left: '24px', top: '156px', width: '1500px', bottom: '24px', padding: '22px' }}>
      {e.err ? <p className="lab u6-why" role="alert">{e.err.text} <button type="button" className="btns" onClick={() => { e.setErr(null); e.load(e.err!.adopt); }}>다시 받기</button></p> : <Why>불러오는 중…</Why>}</div>
      : look === 'list' ? <>
        <ListPane e={ed!} route={route} sel={sel} setSel={setSel} adding={adding} setAdding={setAdding} at={ins} cands={cands} putCand={putCand} pending={pending} setPending={setPending} />
        <div className="map u6-plan-pane" style={{ left: '548px', top: '156px', width: '976px', height: '900px', maxHeight: 'calc(100% - 180px)' }} aria-label="편집 지도">{map(true)}
          {pending && <div className="g dk pill" style={{ left: '50%', bottom: '16px', transform: 'translateX(-50%)', whiteSpace: 'nowrap' }} data-add-hint><Ic d={IC.pin} />{ins != null ? `우클릭한 자리에 ${ins}번 뒤로 「${pending.name ? plainName(pending.name) || '할 일' : '할 일'}」 을 넣습니다` : '우클릭한 자리에 고른 할 일을 넣습니다'}</div>}</div></>
      : look === 'node' ? <NodePane e={ed!} x={x} route={route} p={p} sel={typeof sel === 'number' ? sel : null} setSel={setSel}
        mini={<div className="stage" style={{ inset: 0 }}><RouteStage x={x} route={route} still /></div>}
        big={() => map(true)} setPending={setPending} />
      : <MapLook ed={ed!} route={route} x={x} r={r} robots={robots} user={user} p={p} name={body.name} sel={typeof sel === 'number' ? sel : null} setSel={setSel} pending={pending} setPending={setPending}
          map={map} side={this1({ left: 'auto', right: '24px', top: '270px', width: '372px', bottom: '24px', padding: '18px' })} />}
    {/* 지도 보기: 점이 없을 때 안내는 위 가운데 「우클릭 = 지점 찍기 …」 하나 · 알림은 보기 단추 · 그 안내 아래(겹치지 않게) */}
    <Notices e={e} msg={msg} block={!ro && body && !pointHint && !(full && !body.waypoints.length) ? block : null} mid={look === 'list' ? 1036 : look === 'node' ? 774 : 960} top={p.est && p.late && body ? 330 : full ? 290 : 172} />{/* 시간 넘김 알림(Over · 위 168)이 떠 있으면 그 아래로(팀장 12/06 img12 겹침) */}
    {!full && this1()}
    {p.est && p.late && body && <Over p={p} est={p.est} last={last} drop={() => { if (last != null) { put({ ...body, waypoints: body.waypoints.filter((_, k) => k !== last) }); setLast(null); } }} jobs={jobs} body={body} />}
  </section>;
}

/** 임무 지도 v3k(팀장 12/02 04:43 「v3k ok」 · 12/03 12:07 지적 6 · mai 12:27): 머리줄 아래 전부 큰 지도 · 왼쪽 위 단추 줄 · 로봇 카드 · 할 일 순서 ·
 *  위 가운데 보기 단추(3D · 2D · 시뮬) · 오른쪽 위 작은 지도(누르면 큰 지도와 자리 바꿈) · 오른쪽 이 임무 판 · 아래 가운데 키 안내. 정지 단추 없음(임무 설정 화면 · 팀장 12/03 12:36)
 *  3D · 2D = 지도만 보이는 공간(그 위에서 우클릭으로 할 일). 시뮬(팀장 12/03 13:43 · 승인 v3k 06) = 이 지도의 시뮬 로봇 뒤 2m ↔ 로봇 시야에서
 *  그 로봇을 직접 조종(W S 앞뒤 · A D 돌기 · ← → 옆 = 로봇 탭 조종과 같은 길 useServerDrive · 조종권 · 담당 상한 규칙 그대로)하며 그 자리에서 할 일을 넣음 */
export type Big = '3d' | '2d' | 'sim';
/** 시뮬 보기에서 조종할 로봇: 이 층에 있는 시뮬 로봇 가운데 내가 조종할 수 있는 것(canDrive = 담당 · 서버 take). 고른 임무 로봇이 그런 시뮬이면 그것, 아니면 내 담당 먼저 */
export function simBotOf(robots: Robot[], user: User, floor: string, mine?: Robot) {
  const ok = robots.filter((y) => robotKind(y) === 'sim' && y.location?.floor_id === floor && canDrive({ user, phone: false }, y));   // 데모(sim 표지)는 빼야 함: 데모 K-02 를 시뮬로 골라 「이 지도에 시뮬 띄우기」 가 떴음(조정 17:10 e2e) · 실기 · 데모는 움직이지 않음
  return (mine && ok.includes(mine) ? mine : ok.find((y) => y.owner === user.id) ?? ok[0]) ?? null;
}
function MapLook({ ed, route, x, r, robots, user, p, name, sel, setSel, pending, setPending, map, side }: { ed: Parameters<typeof MapSteps>[0]['e']; route: Parameters<typeof RouteStage>[0]['route']; x?: Scenario; r?: Robot; robots: Robot[]; user: User; p: Plan; name: string;
  sel: number | null; setSel: (i: number) => void; pending: Mission | null; setPending: (m: Mission | null) => void; map: (top: boolean, cam?: Cam3, guide?: boolean) => React.ReactNode; side: React.ReactNode }) {
  const [big, setBig] = useState<Big>('3d'), [view, setView] = useState<'rear' | 'eye'>('rear'), [steps, setSteps] = useState(false);
  const sim = big === 'sim';
  // 팀장 12/03 17:27: 고른 로봇이 이 지도의 내 시뮬이면 그 로봇, 아니면(실기 · 데모 · 다른 지도) 임시 예행 로봇을 띄워 씀 · 실기 · 데모는 움직이지 않음
  const can3 = has3D(route.v), own = can3 && r && simBotOf(robots, user, route.floor, r)?.id === r.id ? r : null;
  const nextW0 = ed.body.waypoints[0], at = (r?.location?.floor_id === route.floor && r.location.x != null && r.location.y != null ? { x: r.location.x, y: r.location.y } : undefined) ?? (nextW0 ? { x: nextW0.x, y: nextW0.y } : undefined);
  const reh = useRehearsal(sim && can3 && !own, route.floor, at);
  // 날 id(「예행 f69f9859」)는 사용자에게 보이지 않음: 고른 로봇 이름 + 예행 (팀장 12/03 18:28)
  const rb = useMemo(() => reh.bot && { ...reh.bot, name: r ? `${r.name} 예행` : '예행 로봇' }, [reh.bot, r?.name]);   // eslint-disable-line react-hooks/exhaustive-deps
  const sr = own ?? rb, bot = sr ? camBot([sr], sr, route.floor) : null;
  // 단계마다 3D 카메라(장부 N1 · 시안 mission_map_sian_v3k): 3D 에서 지점을 고르거나 새로 찍으면 임무 탭 첫 화면 따라가기와 같은 시점(그 지점으로 다가오는 쪽 뒤 · 위)으로 날아감.
  //   바라볼 점 = 그 지점(뒤 지점을 넘기지 않아 첫 화면처럼 다음 지점 쪽 가운데로 옮기지 않음 · 양옆 칸에 가리지 않게). 고른 지점이 없으면 카메라는 그 자리 · 끌면 손으로 넘김
  const wps = ed.body.waypoints, step = big === '3d' && sel != null && wps[sel] ? sel : null;
  const stepCam = useMemo<Cam3 | undefined>(() => (step == null ? undefined : { view: 'tilt', pts: wps.slice(0, step + 1), heads: stopHeads(wps, wps).slice(0, step + 1), follow: step, stop: () => {} }), [step, wps]);
  const cam: Cam3 | undefined = big === 'sim' && bot ? { view, bot, drive: true } : stepCam;
  const len = route.pr?.r?.est_distance_m ?? null, [ln, lu] = len != null ? dist(len) : ['계산 전', ''];
  const nextW = ed.body.waypoints[0];
  const swap = () => setBig((b) => (b === '2d' ? '3d' : '2d'));
  const card = big === 'sim' && sr ? sr : r;
  const bigBtn = (v: Big, label: string) => <button type="button" className={big === v ? 'on' : ''} aria-pressed={big === v} data-big={v} disabled={v !== '2d' && !can3} onClick={() => setBig(v)}>{label}</button>;
  // 목록 · 노드와 같은 틀(팀장 12/03 22:30 그림 248): 머리줄 아래 칸 · 둥근 모서리 · 단추는 머리줄 오른쪽 위
  return <div className="map u6-plan-pane u6-full" style={{ left: '24px', top: '156px', right: '24px', bottom: '24px', borderRadius: '18px' }} aria-label="편집 지도" data-map-full={big}>
    {map(big === '2d' || !can3, cam, !sim)}
    {/* 시뮬(팀장 15:54 · mai 16:0x): 칸 전체 3D · 로봇 카드 · 이 임무 판 숨김 · 할 일 순서 접음 · 「‹ 지도로」 로 돌아오면 다시 보임 */}
    <div className="row" style={{ position: 'absolute', left: '24px', top: '24px', zIndex: 4, gap: '10px' }}>{sim && <button type="button" className="btns" style={{ height: '44px', padding: '0 16px', fontSize: '14.5px', whiteSpace: 'nowrap', background: 'rgba(16,20,19,.92)', color: '#f3f5f4', border: '1px solid rgba(255,255,255,.22)', boxShadow: '0 4px 14px rgba(0,0,0,.35)' }} onClick={() => setBig('3d')} data-sim-back>‹ 지도로</button>}</div>
    {!sim && <div className="g dk" style={{ left: '24px', top: '24px', width: '380px', padding: '18px', borderRadius: '18px', zIndex: 3 }} data-map-robot>
      <div className="row" style={{ gap: '12px' }}><span style={{ width: '40px', height: '40px', borderRadius: '12px', background: 'rgba(0,195,137,.18)', color: '#00c389', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Ic d={IC.robot} /></span>
        <b style={{ fontSize: '22px' }} translate="no">{card ? card.name : '로봇 고르지 않음'}</b>
        {card && <span className="g dk pill" style={{ position: 'static', marginLeft: 'auto', height: '26px', fontSize: '12px' }} data-map-robot-kind>{`${KIND_NAME[robotKind(card)]}${card.location?.floor_id === route.floor ? ' · 이 층' : ''}`}</span>}</div>
      <div style={{ fontSize: '16px', fontWeight: '800', margin: '12px 0 8px' }} className="u6-ellip" data-map-name>{name || '새 임무'}</div>
      <div style={{ height: '4px', borderRadius: '2px', background: 'rgba(255,255,255,.08)' }}><i style={{ display: 'block', width: '0%', height: '4px', borderRadius: '2px', background: '#00c389' }} /></div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px', marginTop: '14px' }}>
        <div><div className="lab">첫 할 일</div><b className="u6-ellip" style={{ fontSize: '17px', display: 'block' }}>{nextW ? plainName(nextW.name) || '지점 1' : '없음'}</b></div>
        <div><div className="lab">길이</div><b className="num" style={{ fontSize: '17px' }}>{ln}</b><small className="mu2"> {lu}</small></div>
        <div><div className="lab">예상 끝</div><b className="num" style={{ fontSize: '17px' }}>{p.est ? hm(p.est.eta) : '계산 전'}</b></div></div>
    </div>}
    {sim && <button type="button" className="g dk pill" style={{ left: '24px', top: '80px', height: '36px', zIndex: 4, cursor: 'pointer' }} aria-expanded={steps} onClick={() => setSteps((o) => !o)} data-sim-steps>
      <Ic d={IC.list} s={14} />할 일 순서 {ed.body.waypoints.length} 곳<small className="lab" style={{ marginLeft: '6px' }}>{steps ? '접기' : '펼치기'}</small></button>}
    {(!sim || steps) && <MapSteps e={ed} route={route} pending={pending} sel={sel} setSel={setSel} style={{ left: '24px', top: sim ? '126px' : '230px', width: '380px', maxHeight: sim ? 'calc(100% - 220px)' : 'calc(100% - 254px)', overflow: 'hidden' }} />}
    {pending && <button type="button" className="g dk pill u6-plan-cancel-point" onClick={() => setPending(null)}>고르기 그만</button>}
    {/* 할 일 넣는 법 · 마치는 법(팀장 12/03 22:30 그림 248): 보기 단추 아래 가운데 */}
    {!sim && !pending && <div className="g dk" role="note" style={{ position: 'absolute', left: '50%', top: '80px', transform: 'translateX(-50%)', zIndex: 3, height: '40px', padding: '0 16px', borderRadius: '13px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: '700', whiteSpace: 'nowrap' }} data-map-howto>
      <Ic d={IC.pin} s={15} />우클릭 = 지점 찍기 · 찍은 지점 누르면 다시 지나기 · 빼기 · Ctrl+Z 되돌리기 · 다 찍으면 이름 적고 오른쪽 위 저장</div>}
    {/* 위 가운데 보기 단추: 2D · 3D 다음 시뮬(다른 화면과 같은 순서 · 팀장 12/03 22:30). 목록 · 노드 · 지도 단추와 같은 꼴 */}
    {can3 && <div className="seg2 wseg" role="group" aria-label="지도 보기 · 시뮬" data-dim-seg style={{ position: 'absolute', left: '50%', top: '24px', transform: 'translateX(-50%)', zIndex: 4, background: 'rgba(12,15,20,.78)', backdropFilter: 'blur(10px)' }} data-big-seg>
      {bigBtn('2d', '2D')}{bigBtn('3d', '3D')}{bigBtn('sim', '시뮬')}</div>}
    {/* 시뮬: 시점 알약(v3j · 임무 탭 첫 화면과 같은 단추) 뒤 2m ↔ 로봇 시야 · 조종 칸 */}
    {cam && bot && <button type="button" className="g dk u6-cam" style={{ top: '84px' }} data-cam-view={view} aria-pressed aria-label={`${bot.name} · 지금 ${CAM_LABEL[view]} · 누르면 ${CAM_LABEL[camNext(view)]}`}
      onClick={(ev) => { setView(camNext(view) as 'rear' | 'eye'); ev.currentTarget.blur(); }}>{SWAP_IC}<span translate="no">{bot.name}</span><i aria-hidden="true">·</i>{CAM_LABEL[view]}</button>}
    {sim && (sr && bot ? <SimDrive key={sr.id} user={user} r={sr} /> : <div className="g dk" role="status" style={{ left: '50%', top: '84px', transform: 'translateX(-50%)', padding: '12px 16px', borderRadius: '14px', zIndex: 4, fontSize: '14px', fontWeight: '700', maxWidth: '620px' }} data-sim-none>{!can3 ? SIM_NO_3D : reh.msg || REH_STARTING}</div>)}
    {sim && rb && sr === rb && <span className="g dk pill" style={{ left: '24px', bottom: '96px', height: '30px', fontSize: '12.5px', zIndex: 4 }} data-rehearsal-bot={rb.id}>{REH_NOTE}</span>}
    {/* 키 안내 = 로봇 탭 조종 뷰 아래 키 안내 줄과 같은 꼴(KeyLine · Hint) · 같은 자리 하나만(mai 16:0x) */}
    {sim && sr && bot && <div className="g u6-khint" style={{ left: '50%', right: 'auto', transform: 'translateX(-50%)', bottom: '24px', zIndex: 4 }} data-sim-keys><KeyLine><LeftHand /><Hint h={SIM_HINT} /></KeyLine></div>}
    {/* 오른쪽 위 작은 지도: 누르면 큰 지도와 자리 바꿈(W27 · v3k 07a/07b) */}
    {can3 && <div className="g dk" style={{ right: '24px', top: '24px', width: '372px', height: '230px', borderRadius: '16px', overflow: 'hidden', padding: 0, zIndex: 3 }} data-mini={big === '2d' ? '3d' : '2d'}>
      <div className="stage" style={{ inset: 0 }}><RouteStage x={x} route={route} still={big !== '2d'} /></div>
      <button type="button" aria-label={big !== '2d' ? '작은 2D 지도 · 누르면 크게' : '작은 3D 지도 · 누르면 크게'} onClick={swap} data-mini-swap style={{ position: 'absolute', inset: 0, background: 'none', border: 0, cursor: 'pointer', zIndex: 2 }} />
      <span className="g dk pill" style={{ left: '12px', bottom: '12px', height: '28px', fontSize: '12.5px', zIndex: 3, pointerEvents: 'none' }}><Ic d={IC.map} s={14} />{big !== '2d' ? '2D' : '3D'}<small className="lab" style={{ marginLeft: '6px' }}>눌러서 크게</small></span></div>}
    {!sim && side}
  </div>;
}

/** 시뮬 보기 키 안내(로봇 탭 조종 뷰 KEY_HINT 와 같은 말 · 같은 꼴) */
// C10(팀장 12/06 18:47): 임무에서 시뮬로 할 때만 왼손 조작(WASD) 안내 · 조종 뷰 안내(로봇 탭 KEY_HINT)는 그대로
export const SIM_HINT: [string, string][] = [['Space', '정지'], ['끌기', '시점'], ['우클릭', '이 자리에 할 일']];
/** 왼손 키 묶음 그림: W 위 · A S D 아래(키보드 자리 그대로) + W S 앞뒤 · A D 돌기 */
export function LeftHand() {
  const k = (c: string) => <kbd className="u6-kbd" style={{ width: '22px', height: '20px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>{c}</kbd>;
  return <span className="row" style={{ gap: '8px', alignItems: 'center' }} data-left-hand>
    <span style={{ display: 'inline-grid', gridTemplateColumns: 'repeat(3, 22px)', gap: '2px' }} aria-label="왼손 W A S D">
      <span />{k('W')}<span />{k('A')}{k('S')}{k('D')}</span>
    <span>왼손 · W S 앞뒤 · A D 돌기</span></span>;
}
export const SIM_NO_WORLD = '이 지도는 서버 시뮬 목록에 없어 예행 로봇을 띄울 수 없습니다.';
export const SIM_NO_3D = '이 지도는 3D 판이 없어 시뮬 보기를 쓸 수 없습니다.';
export const REH_STARTING = '예행 로봇을 띄우는 중…';
export const REH_NOTE = '예행 로봇 · 목록에 안 남고 나가면 지웁니다';
/** 예행 로봇 알림 간격: 서버 REHEARSAL_TTL(300 초) 안에 여러 번 */
export const REH_BEAT_MS = 60_000;
/** 임시 예행 로봇(팀장 12/03 17:27): 시뮬 보기에 들어가면 이 층이 든 시뮬 세계에 띄우고 60 초마다 알림, 나가면 지움.
 *  목록 · 관제 · 근무조 · 일정 · 기록에는 안 보임(서버 rehearsal · fake REHEARSAL). 동시 실행 수가 차면 서버 까닭 그대로 보임 */
export function useRehearsal(on: boolean, floor: string, at?: { x: number; y: number }) {
  const [id, setId] = useState(''), [msg, setMsg] = useState(''), [bot, setBot] = useState<Robot | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true, rid = '', body: Record<string, unknown> | null = null;
    const gone = new AbortController();
    const pull = async () => { if (!rid) return; const got = REHEARSAL.find((x) => x.id === rid) ?? await api.robot(rid, gone.signal).then((x) => toRobot(x), () => null); if (live && got) setBot(got); };
    (async () => {
      setMsg(''); setBot(null);
      try {
        const w = (await api.simWorlds(gone.signal)).worlds.find((x) => x.floors?.some((f) => f.floor_id === floor));
        if (!w) { if (live) setMsg(SIM_NO_WORLD); return; }
        const ros = w.floors?.find((f) => f.floor_id === floor)?.ros_floor_id, spawn = ros && w.spawn_floor_ids?.includes(ros as never) ? { spawn_floor_id: ros as never } : {};
        body = { world_id: w.id, ...spawn, rehearsal: true };
        const first = { ...body!, ...(at ? { start: { x: at.x, y: at.y } } : {}) } as never;
        const made = await api.simStart(first, gone.signal).catch(async (e: ApiFail) => {
          const old = (e.detail as { robot_id?: string } | undefined)?.robot_id;   // 앞 화면이 못 지운 내 예행 몸: 지우고 새로
          if (e.code !== 'SIM_REHEARSAL_BUSY' || !old) throw e;
          await api.simEnd(old, gone.signal).catch(() => {});
          return api.simStart(first, gone.signal);
        });
        rid = made.robot_id; if (!live) { void api.simEnd(rid).catch(() => {}); return; }
        setId(rid); await pull();
      } catch (e) { if (live) setMsg((e as ApiFail).message || '예행 로봇을 띄우지 못했습니다.'); }
    })();
    const beat = setInterval(() => { if (rid && body) { void api.simStart({ ...body, robot_id: rid } as never, gone.signal).catch(() => {}); void pull(); } }, REH_BEAT_MS);
    const look = setInterval(() => { void pull(); }, 3000);   // 연결되면 자리 · 상태(목록 갱신 10 초보다 먼저)
    return () => { live = false; clearInterval(beat); clearInterval(look); gone.abort(); if (rid) void api.simEnd(rid).catch(() => {}); setId(''); setBot(null); };
  }, [on, floor]);   // eslint-disable-line react-hooks/exhaustive-deps
  return { id, msg, bot: bot && bot.id === id ? bot : null };
}

/** 시뮬 보기 조종 칸: 로봇 탭과 같은 조종 길(useServerDrive · 조종권 받기 · 정지 잠금 해제 · 키 = 창 전체 W S A D · ← →). 보기를 떠나면 입력 0 · 조종권 반납 */
function SimDrive({ user, r }: { user: User; r: Robot }) {
  const d = useServerDrive({ user }, r), z = useRef(d.zero); z.current = d.zero;
  useEffect(() => () => { z.current(); if (rt.get(r.id).lease) rt.release(r.id); }, [r.id]);
  const btn = !d.mine ? <button type="button" className="btnp" style={{ height: '40px', padding: '0 16px' }} disabled={!!d.takeWhy} title={d.takeWhy || undefined} onClick={d.take} data-sim-take>조종 시작</button>
    : d.s?.latched ? <button type="button" className="btnp" style={{ height: '40px', padding: '0 16px' }} onClick={() => d.unlockAsk()} data-sim-unlock>잠금 해제</button>
    : <button type="button" className="btns" style={{ height: '40px', padding: '0 16px' }} onClick={() => { d.zero(); rt.release(r.id); }} data-sim-end>조종 끝내기</button>;
  const why = d.why || (!d.mine ? d.takeWhy : '');
  // 아래 왼쪽(로봇 이름표 「시뮬 · 지금 자리」 는 아래 가운데라 겹치지 않게 · mai 16:0x)
  return <div className="g dk" style={{ left: '24px', bottom: '24px', zIndex: 4, display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px 10px 18px', borderRadius: '16px', maxWidth: '720px' }}
    data-sim-drive data-sim-ready={d.ready || undefined} data-sim-mine={d.mine || undefined}>
    <b translate="no" style={{ fontSize: '15px' }}>{r.name}</b>
    <span className="lab" data-sim-lock>{d.mine ? d.lock.text : '조종하려면 조종 시작'}</span>
    {why && <small className="mu2" role="status" style={{ maxWidth: '320px' }}>{why}</small>}
    {btn}
  </div>;
}

/** 저장 · 확인 · 충돌 · 휴지통 알림 줄(옛 편집 칸 알림 띠와 같은 분기 · 지도 위 왼쪽 위) */
function Notices({ e, msg, block, mid, top }: { e: ReturnType<typeof usePlanEdit>; msg: Msg; block: string | null; /** 그 보기 가운데 칸의 가운데(px) · 안내는 위 가운데(팀장 12/03 22:30) */ mid: number; top: number }) {
  const any = msg || e.msg || e.view || e.archived || e.conflict || e.unsure || e.busy || block;
  if (!any) return null;
  return <div className="g dk" style={{ left: `${mid}px`, transform: 'translateX(-50%)', top: `${top}px`, maxWidth: '900px', alignItems: 'center', textAlign: 'center', padding: '10px 14px', borderRadius: '14px', zIndex: 6, display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13.5px', fontWeight: '600' }} data-notices>
    {msg && <Note m={msg} />}
    {e.view && <span data-old>옛 기록({e.view.number}번째 저장)을 보는 중입니다(읽기 전용).</span>}
    {!e.view && e.archived && <span className="row" style={{ gap: '8px' }} data-readonly>휴지통에 있는 시나리오입니다. 고칠 수 없습니다. 복원하면 다시 고칩니다.<button type="button" className="btns" disabled={e.busy} onClick={e.restore}>복원</button></span>}
    {e.busy && <span role="status">저장하는 중…</span>}
    {e.msg && <Note m={e.msg} />}
    {block && <span className="mu2" id="plan-block" data-block>{block}</span>}
    {e.conflict && <span><button type="button" className="btns" disabled={e.lock} onClick={() => e.load('base')} data-conflict>최신 내용 받기</button></span>}
    {e.unsure && <span className="row" style={{ gap: '8px' }}><button type="button" className="btns" disabled={e.checking} onClick={() => e.check(e.unsure!)}>저장 확인</button>
      <button type="button" className="btns" disabled={e.checking || e.again} onClick={() => e.setAgain(true)}>다시 저장</button>{e.checking && <span role="status">저장됐는지 확인하는 중…</span>}</span>}
    {e.unsure && e.again && <span className="row" style={{ gap: '8px' }} role="group" aria-label="다시 저장 확인">이미 저장됐을 수 있습니다. 다시 보내면 같은 임무가 두 번 생길 수 있어요.
      <button type="button" className="btnp" onClick={() => { const u = e.unsure!; e.setUnsure(null); e.setAgain(false); e.send(u.body); }}>그래도 다시 저장</button>
      <button type="button" className="btns" onClick={() => e.setAgain(false)}>닫기</button></span>}
  </div>;
}

/** 시안 u15_1: 고른 시간대를 넘기면 노란 알림 · 방금 넣은 작업 빼기 · 끝 늘리기 · 다른 로봇과 나누기(서버 값 필요 · 서버에 요청함) */
function Over({ p, est, last, drop, jobs, body }: { p: Plan; est: Estimate; last: number | null; drop: () => void; jobs: Record<string, Mission>; body: ScenarioWrite }) {
  const eta = new Date(est.eta), over = Math.round((eta.getTime() - new Date(new Date().toDateString() + ' ' + p.end).getTime()) / 60000);
  const up = new Date(eta); up.setMinutes(Math.ceil(eta.getMinutes() / 10) * 10, 0, 0); const upHm = hm(up.toISOString());
  const w = last != null ? body.waypoints[last] : undefined;
  return <div className="toastw" style={{ left: '560px', top: '168px', width: '860px' }} role="alert" data-time-over>
    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}><span style={{ width: '36px', height: '36px', borderRadius: '11px', background: 'rgba(242,183,5,.18)', color: '#f2b705', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Ic d={IC.clock} /></span>
      <div style={{ flex: '1' }}><div style={{ fontSize: '16.5px', fontWeight: '800' }}>고른 시간대 {p.start} ~ {p.end} 을 {over} 분 넘깁니다</div>
        <div style={{ fontSize: '13px', fontWeight: '600', marginTop: '3px' }} className="u6-sub">{w ? `방금 넣은 「${jobs[w.mission_id]?.name ?? '할 일'}」 까지 더하면 ` : ''}예상 끝이 {hm(est.eta)} 입니다. 저장은 되지만 일정에 넣을 때 다시 묻습니다.</div></div></div>
    <div style={{ display: 'flex', gap: '8px', marginTop: '12px', marginLeft: '48px' }}>
      <button type="button" className="chipb" disabled={!w} title={w ? undefined : '이번에 넣은 작업이 없습니다'} onClick={drop} data-over-drop>방금 넣은 작업 빼기</button>
      <button type="button" className="chipb" onClick={() => p.setEnd(upHm)} data-over-extend>끝을 {upHm} 으로 늘리기</button>
      <button type="button" className="chipb" disabled title="나눌 로봇 · 나눈 뒤 예상은 서버 값이 필요합니다(요청 중)" data-over-split>다른 로봇과 나누기</button></div>
  </div>;
}

/** 오른쪽 «이 임무»: 길이 · 걷기 + 할 일 · 예상 끝 · 끝 배터리(일정 칸에서 고른 로봇 · 걷기 모드로 받은 예상) · 모의 실행 전 · 같은 시간대 다른 로봇(오늘 일정) */
function This({ p, robots, rehearse, ready, saveFirst = false, busy = false, names, len, task, box }: { p: Plan; robots: Robot[]; rehearse: () => void; ready: boolean; saveFirst?: boolean; busy?: boolean; names: (id: string | null) => string | undefined; /** v3k 지도 보기: 떠 있는 판 자리 */ box?: React.CSSProperties;
  /** 미리 확인(POST /scenarios/preview)이 잰 길이 m · 할 일 초(taskSeconds) — 서버 예상이 없을 때 «약» 예상에 씀 */ len: number | null; task: number | null }) {
  const e: Estimate | null = p.est, L = e ? e.length_m : len != null && len > 0 ? len : null, [ln, lu] = L != null ? dist(L) : ['계산 전', ''];
  const a = hourOf(new Date(new Date().toDateString() + ' ' + p.start).toISOString()), b = hourOf(new Date(new Date().toDateString() + ' ' + p.end).toISOString());
  const lo = a - 0.5, hi = b + 0.5, f = (h: number) => `${Math.max(0, Math.min(1, (h - lo) / (hi - lo))) * 100}%`;
  const mine = robots.find((r) => r.id === p.rid);   // 시안 첫 줄: 고른 로봇 · 이 임무(예상 끝까지)
  // 서버 예상이 없을 때(로봇 안 고름): 같은 표로 셈한 «약» 값. 걷기 모드를 안 골랐으면 고를 수 있는 셋(Classic · Sports · START)의 범위
  // 로봇을 골랐으면 서버 예상(POST /estimates)을 기다린다(받는 중 · 오류는 까닭 줄)
  const rough = GAIT_MEASURED && !e && !mine && L != null && task != null ? (p.gait ? [p.gait] : (['classic', 'sport', 'start'] as const)).map((g) => roughEst(L, task, g, p.start)) : null;
  const span = (l: number[], show: (n: number) => string) => { const x = Math.min(...l), y = Math.max(...l); return show(x) === show(y) ? show(x) : `${show(x)}~${show(y)}`; };
  const rWalk = rough && span(rough.map((r) => r.walk_s), (s) => String(mins(s))), rEta = rough && span(rough.map((r) => Date.parse(r.eta)), (t) => hm(new Date(t).toISOString()));
  const ranged = !!rough && rough.length > 1, big = { fontSize: ranged ? '18px' : '22px' };
  const about = <small className="mu2" data-about>약 </small>;
  const others = useMemo(() => (p.slots ?? []).filter((s) => hourOf(s.end) > a && hourOf(s.start) < b).slice(0, mine ? 3 : 4), [p.slots, a, b, mine]);
  const sims = robots.filter((r) => r.sim);
  return <div className={box ? 'g dk' : 'pane'} style={{ left: '1548px', top: '156px', right: '24px', bottom: '24px', padding: '22px', borderRadius: box ? '18px' : undefined, zIndex: box ? 3 : undefined, overflow: box ? 'hidden' : undefined, ...box }} aria-label="이 임무" data-this-float={box ? '' : undefined}>
    <div className="lab">이 임무</div>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '16px', rowGap: '14px', marginTop: '14px' }}>
      <div><div className="lab">길이</div><b className="num" style={{ fontSize: '22px' }} data-plan-len>{ln}</b><small className="mu2"> {lu}</small></div>
      <div><div className="lab">걷기 + 할 일</div>{e ? <><b className="num" style={{ fontSize: '22px' }}>{`${mins(e.walk_s)} + ${mins(e.task_s)}`}</b><small className="mu2"> 분</small><Guess e={e} /></>
        : rough ? <>{about}<b className="num" style={big} data-plan-walk>{`${rWalk} + ${mins(task!)}`}</b><small className="mu2"> 분</small><SimMeasured /></> : <b className="num" style={{ fontSize: '22px' }} data-plan-walk>계산 전</b>}</div>
      <div><div className="lab">예상 끝</div>{e ? <b className="num" style={{ fontSize: '22px' }} data-plan-eta>{hm(e.eta)}</b>
        : rough ? <>{about}<b className="num" style={big} data-plan-eta>{rEta}</b></> : <b className="num" style={{ fontSize: '22px' }} data-plan-eta>계산 전</b>}</div>
      <div><div className="lab">종료 시 배터리</div>{e?.end_battery_pct != null ? <><b className="num" style={{ fontSize: '22px' }}>{Math.round(e.end_battery_pct)}</b><small className="mu2"> %</small></>
        : <><b className="num" style={{ fontSize: '22px' }} data-plan-bat>계산 전</b>{!e && !mine && <div className="lab" style={{ fontSize: '12px', marginTop: '2px' }} data-plan-bat-why>로봇 고르지 않음</div>}</>}</div>
    </div>
    {!e && <Why data-plan-why>{L == null ? '지점을 찍고 경로를 확인하면 예상이 나옵니다.' : mine ? (p.estErr ? `예상을 받지 못했습니다. ${p.estErr}` : '로봇과 걷기 모드를 고르면 예상이 나옵니다.') : task == null ? '할 일 정보를 받지 못해 예상이 없습니다.'
      : !GAIT_MEASURED ? '로봇을 고르면 서버 예상'
      : ranged ? '로봇 고르기 전 · 걷기 모드별 범위' : '로봇 고르기 전 값'}</Why>}
    {!box && <div style={{ marginTop: '18px', padding: '14px', borderRadius: '14px', border: '1.5px dashed rgba(159,182,255,.5)', background: 'rgba(159,182,255,.06)' }}>
      <div className="row" style={{ gap: '8px', fontSize: '14px', fontWeight: '800', color: '#4c9bff' }}><Ic d={IC.play} />모의 실행 전</div>
      <div className="lab" style={{ marginTop: '6px', lineHeight: '1.5', fontSize: '13px' }}>시뮬 로봇에서 이 임무를 실제로 돌려 지점 도착 · 할 일 결과를 봅니다.</div></div>}
    <div className="lab" style={{ margin: '20px 0 8px' }}>같은 시간대 다른 로봇</div>
    {mine && <div className="row" style={{ gap: '10px', height: '34px', fontSize: '13.5px', fontWeight: '700' }} data-plan-mine>
      <span style={{ width: '64px' }}>{mine.name}</span>
      <span style={{ position: 'relative', flex: '1', height: '22px', borderRadius: '6px', background: 'rgba(255,255,255,.04)' }}>
        <i style={{ position: 'absolute', left: f(a), width: `calc(${f(b)} - ${f(a)})`, top: '-3px', bottom: '-3px', border: '1.5px solid rgba(0,195,137,.6)', borderRadius: '6px' }} />
        <i className="bk k2" style={{ left: f(a), width: `calc(${f(p.est ? Math.min(b, hourOf(p.est.eta)) : b)} - ${f(a)})`, top: 0, height: '22px', padding: 0 }} /></span>
      <span className="lab" style={{ width: '70px', textAlign: 'right' }}>이 임무</span></div>}
    {others.map((s) => <div key={s.id} className="row" style={{ gap: '10px', height: '34px', fontSize: '13.5px', fontWeight: '700' }} data-plan-other={s.id}>
      <span style={{ width: '64px' }}>{robots.find((r) => r.id === s.robot_id)?.name ?? '다른 로봇'}</span>
      <span style={{ position: 'relative', flex: '1', height: '22px', borderRadius: '6px', background: 'rgba(255,255,255,.04)' }}>
        <i style={{ position: 'absolute', left: f(a), width: `calc(${f(b)} - ${f(a)})`, top: '-3px', bottom: '-3px', border: '1.5px solid rgba(0,195,137,.6)', borderRadius: '6px' }} />
        <i className={`bk ${s.kind === 'DRAFT' ? 'k2' : 'kp'}`} style={{ left: f(hourOf(s.start)), width: `calc(${f(hourOf(s.end))} - ${f(hourOf(s.start))})`, top: 0, height: '22px', padding: 0 }} /></span>
      <span className="lab" style={{ width: '70px', textAlign: 'right', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={names(s.scenario_id) ?? undefined}>{names(s.scenario_id) ?? hm(s.start)}</span></div>)}
    {(mine || others.length > 0) && <div className="row lab num" style={{ gap: '10px', fontSize: '11.5px' }}><span style={{ width: '64px' }} /><span style={{ flex: '1', display: 'flex', justifyContent: 'space-between' }}>
      {[0, 1, 2, 3].map((k) => <span key={k}>{hhmm(lo + (k * (hi - lo)) / 3)}</span>)}</span><span style={{ width: '70px' }} /></div>}
    {p.slots && !others.length && !mine && <Why>이 시간대({p.start} ~ {p.end})는 다른 일정 없이 비어 있습니다.</Why>}
    <button type="button" className="btnp" style={{ position: 'absolute', left: '22px', right: '22px', bottom: '22px', height: '54px', fontSize: '15.5px' }} disabled={!sims.length || !ready || busy}
      title={!sims.length ? '모의 실행은 시뮬 로봇으로 돌립니다. 이 조직에 시뮬 로봇이 없습니다.' : !ready ? '지점 · 이름을 채워 저장할 수 있어야 모의 실행합니다.' : saveFirst ? '저장한 뒤 바로 모의 실행합니다.' : undefined} onClick={rehearse} data-plan-rehearse data-save-first={saveFirst || undefined}>
      <Ic d={IC.play} />{busy ? '저장하는 중…' : saveFirst ? '저장하고 모의 실행' : '이 임무 모의 실행'}</button>
  </div>;
}

const hhmm = (h: number) => { const t = Math.round(((h % 24) + 24) % 24 * 60); return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
