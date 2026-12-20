// 「채용 데모 체험」: 관제 → 로봇 → 임무 · 예행 → 기록, 90 초 흐름. 상태는 mock.ts 의 순수 전이와 이 탭의 sessionStorage 에만 있다.
import { useEffect, useReducer, useRef, useState } from 'react';
import { BUSY, FLEET, MEET_AT, ROUTE, SAMPLE_MISSION, SLOTS, STATE_LABEL, clock, load, reduce, robotOf, save, type Action, type Demo, type Step } from './mock';
import { EVIDENCE, SOURCE_LABEL, STEP_CLIPS, mapTop } from './media';
import { SourceTag } from './shell';

const STEPS: { at: string; title: string; hint: string }[] = [
  { at: '0~20 초', title: '관제', hint: '여러 대 비교 · 한 대 고르기' },
  { at: '20~45 초', title: '로봇', hint: '지도 · 센서 · 조종권 · 정지' },
  { at: '45~70 초', title: '임무 · 예행', hint: '시간표 · 예행 · 보고서' },
  { at: '70~90 초', title: '기록', hint: '그 시점 다시 보기 · 처음으로' },
];
const store = () => { try { return sessionStorage; } catch { return null; } };

function useDemo() {
  const [boot] = useState(() => load(store(), Date.now()));
  const [d, dispatch] = useReducer((s: Demo, a: Action) => reduce(s, a, Date.now()), boot.demo);
  useEffect(() => save(store(), d), [d]);
  return { d, dispatch, note: boot.note };
}

export function TryPage() {
  const { d, dispatch, note } = useDemo();
  const [toast, setToast] = useState(note);
  const go = (step: Step) => { dispatch({ t: 'step', step }); scrollTo(0, 0); };
  const reset = () => { dispatch({ t: 'reset' }); setToast('첫 장면으로 돌아왔습니다. 이 탭의 샘플 상태를 지웠습니다.'); scrollTo(0, 0); };
  return <section className="hd-page" aria-labelledby="hd-try-t">
    <div className="hd-pagehead">
      <div><h1 id="hd-try-t">채용 데모 체험</h1><p>모의 기체 넷으로 관제 · 임무 흐름을 따라갑니다. 누르는 값은 이 탭 안에만 남고 30 분 뒤 지워집니다.</p></div>
      <button type="button" className="btn hd-btn" onClick={reset} data-reset>첫 장면으로</button>
    </div>
    {toast && <p className="hd-toast" role="status" data-toast>{toast}</p>}
    <div className="hd-try">
      <nav className="lv-card hd-steps" aria-label="체험 단계">
        {STEPS.map((s, i) => <button key={s.at} type="button" aria-current={d.step === i ? 'step' : undefined} onClick={() => go(i as Step)} data-step={i}>
          <span className="hd-mu">{s.at}</span><b>{s.title}</b><small>{s.hint}</small>
        </button>)}
        <hr />
        <SourceKey />
      </nav>
      <div className="hd-stage" data-stage={d.step}>
        {d.step === 0 && <Fleet d={d} dispatch={dispatch} next={() => go(1)} />}
        {d.step === 1 && <Robot d={d} dispatch={dispatch} next={() => go(2)} back={() => go(0)} />}
        {d.step === 2 && <Mission d={d} dispatch={dispatch} next={() => go(3)} back={() => go(1)} />}
        {d.step === 3 && <Record d={d} reset={reset} />}
      </div>
    </div>
  </section>;
}

function SourceKey() {
  return <div className="hd-note" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 8px', fontSize: 13 }}>
    <span><SourceTag kind="synthetic" label={SOURCE_LABEL.synthetic} /> 이 탭에서 만든 샘플 값</span>
    <span><SourceTag kind="sim" label={SOURCE_LABEL.sim} /> 샘플 일정의 예행 계산</span>
    <span><SourceTag kind="recording" label={SOURCE_LABEL.recording} /> 발표 판 앱 녹화 (서버 시뮬 로봇)</span>
    <span className="hd-mu" style={{ whiteSpace: 'normal' }}>실기 녹화: 이 데모에는 없습니다</span>
  </div>;
}

type P = { d: Demo; dispatch: (a: Action) => void; next?: () => void; back?: () => void };

/* ── 0~20 초 관제 ───────────────────────────── */
function Fleet({ d, dispatch, next }: P) {
  return <>
    <div className="hd-stagehead"><h2>관제 · 모의 기체 넷</h2><SourceTag kind="synthetic" label={SOURCE_LABEL.synthetic} /></div>
    <p className="hd-note">배터리 · 상태 · 임무를 비교하고 한 대를 고르세요. 경고가 붙은 기체가 앞에 옵니다 (운영 앱 관제와 같은 순서 규칙).</p>
    <div className="hd-tiles" role="group" aria-label="모의 기체">
      {[...FLEET].sort((a, b) => Number(!!b.warn) - Number(!!a.warn)).map((r) => <button key={r.id} type="button" className="hd-tile" aria-pressed={d.selected === r.id}
        data-tone={r.warn ? 'warn' : undefined} data-robot={r.id} onClick={() => dispatch({ t: 'select', id: r.id })}>
        <span className="hd-tile-top"><b>{r.name}</b><span className="hd-state" data-s={r.warn ? 'warn' : r.state}>{STATE_LABEL[r.state]}</span></span>
        <span className="hd-bat" style={{ ['--v' as string]: `${r.battery}%`, ['--c' as string]: r.battery < 20 ? '#FF8A80' : r.battery < 50 ? '#dc9a30' : undefined }}><span>{r.battery} %</span><i /></span>
        <p>{r.mission ?? '맡은 임무 없음'}{r.warn ? <><br /><span style={{ color: '#FF8A80' }}>{r.warn}</span></> : null}</p>
      </button>)}
    </div>
    <div className="lv-card hd-pane">
      <header><h3>나란히 비교</h3><span className="hd-mu">모두 샘플 값</span></header>
      <table className="hd-compare">
        <thead><tr><th>기체</th><th>배터리</th><th>상태</th><th>관절 온도</th><th>임무</th></tr></thead>
        <tbody>{FLEET.map((r) => <tr key={r.id} data-on={d.selected === r.id}><td>{r.name}</td><td>{r.battery} %</td><td>{STATE_LABEL[r.state]}</td><td>{r.temp} °C</td><td>{r.mission ?? '없음'}</td></tr>)}</tbody>
      </table>
    </div>
    <div className="hd-nextrow">
      <button type="button" className="btn pri" disabled={!d.selected} onClick={next} data-next>{d.selected ? `${robotOf(d)!.name} 로봇 화면으로` : '기체를 고르면 다음으로'}</button>
      <span className="hd-mu" style={{ whiteSpace: 'normal' }}>추천: 대기 중이고 배터리가 넉넉한 모의 A-1</span>
    </div>
  </>;
}

/* ── 20~45 초 로봇 ───────────────────────────── */
const JOINTS = ['앞왼 고관절', '앞왼 허벅지', '앞왼 종아리', '앞오 고관절', '앞오 허벅지', '앞오 종아리', '뒤왼 고관절', '뒤왼 허벅지', '뒤왼 종아리', '뒤오 고관절', '뒤오 허벅지', '뒤오 종아리'];
const BASE = [0, 0.8, -1.5];

function useTicker(on: boolean, ms = 120) {
  const [t, setT] = useState(0);
  useEffect(() => { if (!on) return; const id = setInterval(() => setT((v) => v + 1), ms); return () => clearInterval(id); }, [on, ms]);
  return t;
}

function Robot({ d, dispatch, next, back }: P) {
  const r = robotOf(d);
  const walking = d.motion !== 'still' && !d.stopped;
  const t = useTicker(walking);
  if (!r) return <div className="lv-card hd-pane"><p>먼저 관제에서 기체를 고르세요.</p><button type="button" className="btn" onClick={back}>관제로</button></div>;
  return <>
    <div className="hd-stagehead"><h2>{r.name}</h2><span className="hd-state" data-s={d.stopped ? 'warn' : walking ? 'mission' : r.state}>{d.stopped ? '정지' : walking ? '이동 입력 중' : STATE_LABEL[r.state]}</span></div>
    <div className="hd-grid2">
      <div className="lv-card hd-pane">
        <header><h3>지도</h3><SourceTag kind="synthetic" label="합성 위치" /></header>
        <div className="hd-map"><img src={mapTop} alt="시뮬 지형 위 그림 (공개 시뮬 자산)" />
          {FLEET.map((f) => <span key={f.id} className="hd-dot" data-on={f.id === r.id} style={{ left: `${f.x * 100}%`, top: `${f.y * 100}%` }}><span>{f.name.replace('모의 ', '')}</span></span>)}
        </div>
        <p className="hd-mu" style={{ whiteSpace: 'normal' }}>바탕은 저장소에 공개된 시뮬 지형 그림입니다. 실제 현장 도면이 아닙니다.</p>
      </div>
      <div className="lv-card hd-pane">
        <header><h3>센서</h3>
          <div className="hd-seg" role="group" aria-label="센서 고르기">
            {(['depth', 'lidar', 'rgb'] as const).map((k) => <button key={k} type="button" aria-pressed={d.sensor === k} onClick={() => dispatch({ t: 'sensor', sensor: k })} data-sensor={k}>{k === 'depth' ? 'Depth' : k === 'lidar' ? 'LiDAR' : 'RGB'}</button>)}
          </div>
        </header>
        <Sensor kind={d.sensor} t={t} />
        <p className="hd-mu" style={{ whiteSpace: 'normal' }}>{d.sensor === 'rgb' ? '운영 앱 로봇 화면 녹화입니다 (서버 시뮬 로봇). 실시간 카메라 스트림은 이 데모에 없습니다.' : '이 탭에서 그린 합성 그림입니다. 실제 센서 값이 아닙니다.'}</p>
      </div>
    </div>
    <div className="hd-grid2">
      <div className="lv-card hd-pane">
        <header><h3>조종권 · 정지 우선</h3><SourceTag kind="synthetic" label="가상 입력" /></header>
        <div className="hd-drive">
          <div className="hd-pad" role="group" aria-label="가상 이동 입력">
            <span className="hd-gap" /><button type="button" className="btn" aria-label="앞으로" onClick={() => dispatch({ t: 'move', dir: 'forward' })} data-move="forward">↑</button><span className="hd-gap" />
            <button type="button" className="btn" aria-label="왼쪽" onClick={() => dispatch({ t: 'move', dir: 'left' })} data-move="left">←</button>
            <button type="button" className="btn" aria-label="제자리 돌기" onClick={() => dispatch({ t: 'move', dir: 'turn' })} data-move="turn">⟳</button>
            <button type="button" className="btn" aria-label="오른쪽" onClick={() => dispatch({ t: 'move', dir: 'right' })} data-move="right">→</button>
            <span className="hd-gap" /><button type="button" className="btn" aria-label="뒤로" onClick={() => dispatch({ t: 'move', dir: 'back' })} data-move="back">↓</button><span className="hd-gap" />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="hd-nextrow">
              {d.lease
                ? <button type="button" className="btn" onClick={() => dispatch({ t: 'release' })} data-release>조종권 놓기</button>
                : <button type="button" className="btn pri" onClick={() => dispatch({ t: 'lease' })} data-lease>조종권 받기</button>}
              <button type="button" className="hd-stop" onClick={() => dispatch({ t: 'stop' })} data-stop>정지</button>
              {d.stopped && <button type="button" className="btn" onClick={() => dispatch({ t: 'resume' })} data-resume>정지 풀기</button>}
            </div>
            <div className="hd-reply" role="status" aria-live="polite" data-tone={d.reply?.tone} data-reply>{d.reply?.text ?? '조종권 없이 이동을 눌러 보고, 조종권을 받은 뒤 이동 중에 정지를 눌러 보세요.'}</div>
          </div>
        </div>
        <ul className="hd-rules">
          <li data-hit={d.lease}>조종권은 한 사람만 가집니다. 조종권이 없으면 이동 입력을 거절합니다.</li>
          <li data-hit={d.stopped}>정지는 조종권과 상관없이 언제나 먼저 받아들이고, 정지 중 이동 입력은 거절합니다.</li>
          <li>실제 앱은 이 순서를 서버 조종권과 로봇 안 모드 관리자에서 지킵니다. 여기서는 같은 순서를 이 탭 안에서만 흉내 냅니다.</li>
        </ul>
        <Locked items={['실기 명령 보내기', '실시간 영상 스트림', '모드 바꾸기 (START m20900 · AME-2)', '입력 0.3 초 끊김 감지']} why="이 데모는 기체 · 서버와 연결하지 않아 쓸 수 없습니다" />
      </div>
      <div className="lv-card hd-pane">
        <header><h3>관절 상태</h3><SourceTag kind="synthetic" label={SOURCE_LABEL.synthetic} /></header>
        <table className="hd-joints">
          <thead><tr><th>관절</th><th>각도 (rad)</th><th>온도 (°C)</th></tr></thead>
          <tbody>{JOINTS.map((j, i) => {
            const a = BASE[i % 3] + (walking ? Math.sin(t / 3 + i) * 0.25 : 0);
            return <tr key={j}><td>{j}</td><td>{a.toFixed(2)}</td><td>{Math.round(r.temp - 4 + (i % 3) * 3)}</td></tr>;
          })}</tbody>
        </table>
        <p className="hd-mu" style={{ whiteSpace: 'normal' }}>이동 입력을 받으면 각도가 흔들리는 샘플 그림입니다. 보행 정책을 돌린 결과가 아닙니다.</p>
      </div>
    </div>
    <div className="hd-nextrow">
      <button type="button" className="btn" onClick={back}>관제로</button>
      <button type="button" className="btn pri" onClick={next} data-next>임무 · 예행으로</button>
    </div>
  </>;
}

function Locked({ items, why }: { items: string[]; why: string }) {
  return <div className="hd-lockrow" aria-label="이 데모에서 잠긴 동작">
    {items.map((x) => <span key={x} className="hd-lock" aria-disabled="true" title={why} data-locked><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>{x}</span>)}
    <span className="hd-mu" style={{ whiteSpace: 'normal', alignSelf: 'center' }}>{why}.</span>
  </div>;
}

function Sensor({ kind, t }: { kind: Demo['sensor']; t: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c || kind === 'rgb') return;
    const g = c.getContext('2d'); if (!g) return;
    const w = (c.width = 480), h = (c.height = 300);
    g.fillStyle = '#07090b'; g.fillRect(0, 0, w, h);
    if (kind === 'depth') {
      // 합성 깊이: 바닥은 가까울수록 밝고, 앞쪽에 계단 셋과 상자 하나
      for (let y = 0; y < h; y++) { const v = Math.round(30 + (y / h) * 170); g.fillStyle = `rgb(${v * 0.45},${v * 0.75},${v})`; g.fillRect(0, y, w, 1); }
      for (let k = 0; k < 3; k++) { g.fillStyle = `rgba(20,40,60,${0.55 - k * 0.12})`; g.fillRect(140 + k * 18, 110 + k * 26, 200 - k * 36, 22); }
      g.fillStyle = 'rgba(10,20,30,.7)'; g.fillRect(360 + Math.sin(t / 6) * 6, 150, 60, 70);
    } else {
      // 합성 LiDAR: 위에서 본 점 고리와 벽 두 줄
      g.translate(w / 2, h / 2);
      for (let i = 0; i < 720; i++) {
        const a = (i / 720) * Math.PI * 2 + t / 30, wall = Math.abs(Math.cos(a)) > 0.7 ? 110 / Math.abs(Math.cos(a)) : 130 + 10 * Math.sin(a * 7);
        const rr = Math.min(wall, 140); g.fillStyle = `hsl(${170 + rr / 2},70%,60%)`; g.fillRect(Math.cos(a) * rr, Math.sin(a) * rr * 0.9, 2, 2);
      }
      g.fillStyle = '#00c389'; g.beginPath(); g.arc(0, 0, 5, 0, Math.PI * 2); g.fill(); g.setTransform(1, 0, 0, 1, 0, 0);
    }
  }, [kind, t]);
  return <div className="hd-sensor" data-sensor-view={kind}>
    {kind === 'rgb' ? <img src={STEP_CLIPS.robot} alt="로봇 화면 녹화" /> : <canvas ref={ref} aria-label={`${kind === 'depth' ? 'Depth' : 'LiDAR'} 합성 그림`} />}
    {kind === 'rgb' ? <SourceTag kind="recording" label={SOURCE_LABEL.recording} /> : <SourceTag kind="synthetic" label={SOURCE_LABEL.synthetic} />}
  </div>;
}

/* ── 45~70 초 임무 · 예행 · 보고서 ───────────── */
const REHEARSE_MS = 5000;

function Mission({ d, dispatch, next, back }: P) {
  const r = robotOf(d);
  const running = d.rehearsal.status === 'running';
  const started = useRef(0);
  useEffect(() => {
    if (!running) return;
    started.current = Date.now() - d.rehearsal.progress * REHEARSE_MS;
    const id = setInterval(() => dispatch({ t: 'tick', progress: Math.min(1, (Date.now() - started.current) / REHEARSE_MS) }), 100);
    return () => clearInterval(id);
  }, [running]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!r) return <div className="lv-card hd-pane"><p>먼저 관제에서 기체를 고르세요.</p><button type="button" className="btn" onClick={back}>관제로</button></div>;
  const p = d.rehearsal.progress, upto = p * (ROUTE.length - 1);
  return <>
    <div className="hd-stagehead"><h2>임무 · 예행</h2><SourceTag kind="synthetic" label="샘플 일정" /></div>
    <div className="lv-card hd-pane">
      <header><h3>오늘 시간표</h3><span className="hd-mu">빈 칸을 눌러 「{SAMPLE_MISSION}」 을 {r.name} 에 넣습니다</span></header>
      <div className="hd-sched" role="grid" aria-label="샘플 시간표">
        <span />{SLOTS.map((s) => <span key={s}>{s}</span>)}
        {FLEET.map((f) => <Row key={f.id} f={f} d={d} dispatch={dispatch} />)}
      </div>
    </div>
    <div className="lv-card hd-pane">
      <header><h3>예행</h3><SourceTag kind="sim" label={SOURCE_LABEL.sim} />
        <button type="button" className="btn pri" disabled={!d.slot || running} onClick={() => dispatch({ t: 'rehearse' })} data-rehearse>{running ? '예행 도는 중' : d.rehearsal.status === 'done' ? '예행 다시 돌리기' : '예행 돌리기'}</button></header>
      {running && <p className="hd-warn" role="status">모의 실행 중 · 실제 로봇은 움직이지 않습니다</p>}
      {!d.slot && <p className="hd-mu" style={{ whiteSpace: 'normal' }}>시간표에 임무를 넣으면 예행을 돌릴 수 있습니다.</p>}
      <div className="hd-run" aria-label="예행 진행"><i style={{ ['--v' as string]: `${Math.round(p * 100)}%` }} /></div>
      <div className="hd-route">
        <svg viewBox="0 0 100 44" preserveAspectRatio="xMidYMid meet" aria-label="샘플 경로">
          <polyline points="8,40 30,22 50,18 66,20 92,12" fill="none" stroke="rgba(255,255,255,.18)" strokeWidth=".6" strokeDasharray="1.5 1" />
          <polyline points={ROUTE.map((q) => `${q.x * 100},${q.y * 44}`).join(' ')} fill="none" stroke="#8fd3ff" strokeWidth=".7" strokeDasharray="2 1.2" />
          {ROUTE.map((q, i) => <g key={i}><circle cx={q.x * 100} cy={q.y * 44} r={1.4} fill={i <= upto ? '#8fd3ff' : '#2b323d'} />
            <text x={q.x * 100 + 1.8} y={q.y * 44 - 1.8} fontSize="2" fill="#9aa19d">지점 {i + 1}</text></g>)}
          {d.rehearsal.status === 'done' && d.rehearsal.stopAt != null && <circle cx={(ROUTE[d.rehearsal.stopAt].x - 0.03) * 100} cy={ROUTE[d.rehearsal.stopAt].y * 44} r={2.6} fill="none" stroke="#FF8A80" strokeWidth=".7" />}
        </svg>
      </div>
      <p className="hd-mu" style={{ whiteSpace: 'normal' }}>회색 점선은 같은 시간대 모의 A-2 의 순찰 길입니다. 운영 앱의 예행도 일정 · 임무 경로 · 걷기 속도표로 하루를 빠르게 재생해 마주침 · 따라감 · 엇갈림과 충전소 몰림을 짚습니다 (물리 시뮬은 이 계산 밖).</p>
    </div>
    {d.rehearsal.status === 'done' && <div className="lv-card hd-pane" data-report>
      <header><h3>예행 보고서</h3><SourceTag kind="sim" label={SOURCE_LABEL.sim} /></header>
      <div className="hd-report">
        <div data-tone="warn"><span>멈춘 지점</span><b>지점 {MEET_AT + 1} 앞 통로</b><span>경로의 {Math.round(p * 100)} % 지점</span></div>
        <div data-tone="warn"><span>까닭</span><b>마주침</b><span>{d.rehearsal.reason}</span></div>
        <div><span>바꿀 수 있는 것</span><b>시간을 옮기거나 길을 바꿈</b><span>다른 빈 칸에 넣고 다시 돌려 보세요.</span></div>
      </div>
      <p className="hd-mu" style={{ whiteSpace: 'normal' }}>샘플 일정으로 계산한 결과입니다. 실기에서 이렇게 멈췄다는 기록이 아닙니다.</p>
      <img className="hd-clipmini" src={STEP_CLIPS.report} alt="운영 앱 예행 보고서 화면 녹화" style={{ maxWidth: 480 }} />
      <span><SourceTag kind="recording" label={SOURCE_LABEL.recording} /> <span className="hd-mu">운영 앱의 보고서 화면은 이렇게 생겼습니다.</span></span>
    </div>}
    <div className="hd-nextrow">
      <button type="button" className="btn" onClick={back}>로봇으로</button>
      <button type="button" className="btn pri" onClick={next} data-next>기록에서 다시 보기</button>
    </div>
  </>;
}

function Row({ f, d, dispatch }: { f: (typeof FLEET)[number]; d: Demo; dispatch: (a: Action) => void }) {
  return <>
    <b>{f.name.replace('모의 ', '')}</b>
    {SLOTS.map((s) => {
      const busy = BUSY[f.id]?.[s], mine = f.id === d.selected && d.slot === s, can = f.id === d.selected && !busy;
      return <button key={s} type="button" className="hd-slot" data-kind={busy ? 'busy' : mine ? 'mine' : undefined} disabled={!can && !mine}
        aria-label={`${f.name} ${s} ${busy ?? (mine ? SAMPLE_MISSION : '빈 칸')}`} data-slot={can ? s : undefined}
        onClick={() => can && dispatch({ t: 'slot', slot: s })}>{busy ?? (mine ? '샘플 순찰' : can ? '+' : '')}</button>;
    })}
  </>;
}

/* ── 70~90 초 기록 ───────────────────────────── */
function Record({ d, reset }: { d: Demo; reset: () => void }) {
  const [pick, setPick] = useState<number | null>(() => { const i = d.log.findIndex((e) => e.kind === 'rehearsal-hit'); return i >= 0 ? i : d.log.length ? d.log.length - 1 : null; });
  const e = pick != null ? d.log[pick] : null, name = (id: string | null) => FLEET.find((r) => r.id === id)?.name ?? '없음';
  return <>
    <div className="hd-stagehead"><h2>기록</h2><SourceTag kind="synthetic" label="이 탭의 기록" /></div>
    <div className="hd-grid2">
      <div className="lv-card hd-pane">
        <header><h3>한 일</h3><span className="hd-mu">{d.log.length} 건</span></header>
        {d.log.length === 0 ? <p className="hd-mu" style={{ whiteSpace: 'normal' }}>아직 기록이 없습니다. 관제부터 따라가 보세요.</p>
          : <ul className="hd-log">{d.log.map((x, i) => <li key={i}><button type="button" aria-pressed={pick === i} onClick={() => setPick(i)} data-log={x.kind}
            ref={pick === i ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}>
            <span className="hd-mu">{clock(x.at)}</span><span>{x.text}</span></button></li>)}</ul>}
      </div>
      <div className="lv-card hd-pane" data-snapshot>
        <header><h3>그 시점의 상태</h3>{e && <span className="hd-mu">{clock(e.at)}</span>}</header>
        {e ? <dl className="hd-snap">
          <div><dt>고른 기체</dt><dd>{name(e.snap.selected)}</dd></div>
          <div><dt>조종권</dt><dd>{e.snap.lease ? '이 탭' : '없음'}</dd></div>
          <div><dt>정지</dt><dd>{e.snap.stopped ? '정지 중' : '아님'}</dd></div>
          <div><dt>배터리 (샘플)</dt><dd>{e.snap.battery == null ? '없음' : `${e.snap.battery} %`}</dd></div>
          <div><dt>넣은 임무</dt><dd>{e.snap.slot ? `${e.snap.slot} · ${SAMPLE_MISSION}` : '없음'}</dd></div>
          <div><dt>예행</dt><dd>{e.snap.rehearsal === 'none' ? '안 함' : e.snap.rehearsal === 'running' ? '도는 중' : `멈춤 · 진행 ${Math.round(e.snap.progress * 100)} %`}</dd></div>
        </dl> : <p className="hd-mu">고른 기록이 없습니다.</p>}
        <img className="hd-clipmini" src={STEP_CLIPS.record} alt="운영 앱 기록 다시 보기 화면 녹화" />
        <span><SourceTag kind="recording" label={SOURCE_LABEL.recording} /> <span className="hd-mu" style={{ whiteSpace: 'normal' }}>운영 앱은 넘어진 순간 같은 사건을 영상과 3D 관절 기록으로 다시 봅니다 (서버 시뮬 로봇 녹화).</span></span>
      </div>
    </div>
    <div className="lv-card hd-pane">
      <header><h3>끝 · 근거</h3></header>
      <div className="hd-nextrow">
        <button type="button" className="btn pri" onClick={reset} data-reset-end>첫 장면으로</button>
        <a className="btn" href="#/video">영상으로 보기</a>
      </div>
      <div className="hd-foot">{EVIDENCE.map((x) => <a key={x.href} href={x.href} target="_blank" rel="noopener noreferrer">{x.label}</a>)}</div>
      <p className="hd-mu" style={{ whiteSpace: 'normal' }}>이 데모의 기체 · 수치 · 일정은 모두 샘플입니다. 성능이나 실기 수행을 보여 주는 값이 아닙니다. 예행 · 보고서 · 기록의 실제 구현은 위 저장소 링크에 있습니다.</p>
    </div>
  </>;
}

