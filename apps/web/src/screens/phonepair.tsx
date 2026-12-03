/** 폰 로봇 붙이기 확인 · 완료 · 순서 점검 = 시안 u2_2 · u2_3 · u2_4 (proto/screens/u2_2_confirm.html · u2_3_done.html · u2_4_check_blocked.html).
 *  마크업은 시안 body 를 옮긴 것(태그 · class · 순서 · 인라인 style 그대로), 단추 div · span 은 button. 앱 머리줄은 이 화면들에서 숨긴다(u2.app.css).
 *  pairing.tsx AddRobot이 확인·등록을 맡는다. 폰 발급 QR과 노트북용 코드는 기체번호를 대조하는 위치와 완료 안내를 각각 고른다.
 *  받은 값만: 확인 칸은 claim 답(기체번호 · 만료 시각), 완료 오른쪽 칸은 confirm 답(서버 연결 · 상태 · 기본 모드 · 배터리 · 담당). 답에 없는 값(기종 · 현장)은 «미확인».
 *  시안 밖(같은 결): 오류 한 줄(u2.app.css .u2-msg) */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api';
import '../proto/ui.pv.css';
import '../proto/light.pv.css';
import './u2.css';
import './u2.app.css';
import { STATUS_NAME, ownerName, toRobot, type Robot, type User, batPct } from '../fake';
import { GAITS, GAIT_NOTE } from '../gait';
import { eulReul } from '../josa';
import { useTheme } from '../theme';
import { checks } from './readycheck';
import { ScanStart } from './scanentry';
import { PHONE_V4 } from '../menu';
import { RegBlocked, RegFrame } from './phonev4reg';
import { P4I, P4Icon, P4_ROBOT } from './phonev4';
import { NO_WIFI } from './phone-offer';

export const NO_VALUE = '미확인';
/** 시안 로봇 그림. 사진은 저장소에 넣지 않고 /proto-assets 로 받는다(proto/README). 못 받으면 깨진 그림 대신 빈 칸 */
export const ROBOT_ART = '/proto-assets/assets/real/go2_34_tight.png';
export const hideBroken = (e: { currentTarget: HTMLImageElement }) => { e.currentTarget.style.visibility = 'hidden'; };
export const BACK = <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }} aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>;
const OK = (s: number, color?: string) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${s}px`, height: `${s}px`, ...(color ? { color } : {}) }} aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.6 2.6L16 9.5" /></svg>;
/** 시안 단계 막대(.steps + «n / 3») · 읽는 이에게는 «3 단계 중 n 단계» */
export const Steps = ({ n }: { n: number }) => <span role="img" aria-label={`3 단계 중 ${n} 단계`} data-pair-steps style={{ display: 'contents' }}>
  <span className="steps">{[1, 2, 3].map((i) => <i key={i} className={i <= n ? 'on' : undefined} data-on={i <= n || undefined} />)}</span>
  <span style={{ fontSize: '11.5px', fontWeight: 700, opacity: 0.6 }}>{n} / 3</span></span>;
const hm = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '' : d.toTimeString().slice(0, 5); };

/** 시안 .chk 한 줄: ok(초록 확인) · bad(빨강 강조) · wait(흐림) */
export type ChkRow = { key: string; name: string; state: 'ok' | 'bad' | 'wait'; note?: string };
const CHK_IC = { ok: <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.6 2.6L16 9.5" /></>, bad: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.2v.01" /></>, wait: <circle cx="12" cy="12" r="9" /> };
export const Chk = ({ rows, style }: { rows: ChkRow[]; style?: React.CSSProperties }) => <div className="chk" style={style} data-chk>
  {rows.map((r) => <div key={r.key} className={r.state} data-chk-row={r.key} data-state={r.state}>
    <svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true">{CHK_IC[r.state]}</svg>{r.name}<small>{r.note ?? ''}</small></div>)}</div>;

/** 확인(u2_2): 이름 form. submit = AddRobot confirm, close = 닫기(시안 ‹) */
export function PairName({ serial, expires, name, setName, busy, msg, submit, close, fromOffer }: { fromOffer?: boolean; serial: string; expires: string; name: string; setName: (v: string) => void;
  busy: boolean; msg: string; submit: (e: FormEvent) => void; close: () => void }) {
  const light = useTheme()[1], until = hm(expires);
  // 확인 셋(시안 .chk): claim 답이 왔다 = 이 폰 ↔ 서버가 닿음. 폰 QR 이면 로봇이 서버에 코드를 보냈다 = 로봇 쪽 Wi-Fi 도 추가 로그인 없이 서버에 닿음
  const rows: ChkRow[] = fromOffer
    ? [{ key: 'pair', name: '폰 · 로봇 연결 확인', state: 'ok', note: '로봇이 QR 을 읽음' }, { key: 'wifi', name: 'Wi-Fi 추가 로그인 필요 없음', state: 'ok', note: '로봇이 서버에 닿음' },
      { key: 'server', name: '서버 연결됨', state: 'ok', note: until ? `${until} 까지 등록` : '' }]
    : [{ key: 'pair', name: '서버가 코드를 확인함', state: 'ok', note: until ? `${until} 까지 등록` : '' }];
  // 5 판 = 승인 모바일 판 check(sian-1202/wifi-phone index-v4 · 팀장 12/03 13:30 7번 「로봇 위치 · 왼쪽 쏠림 바로잡기」): 왼 판 = 그림 104 칸 · 제목 · kv, 아래 점검 셋 · 오른 판 = 이름 · 연결하기
  if (PHONE_V4.on) return <RegFrame at={2} back={close} label="새 로봇 추가" pair="name" two>
    <div className="p5-pane p5-rcheck" data-pair-card="check">
      <div className="p4-rok" data-pair-pill><P4Icon s={15}>{P4I.check}</P4Icon>{fromOffer ? '로봇이 QR 을 읽었습니다' : '코드를 확인했습니다'}</div>
      <div className="p5-rtop">
        <span className="p5-rpic"><img src={P4_ROBOT} alt="" onError={hideBroken} /></span>
        <div className="p5-rinfo"><b className="p4-rh">이 로봇이 맞나요?</b><div className="p4-mu p4-small">로봇 몸통 아래 기체번호와 같은지 보세요.</div>
          <dl className="p4-kv" data-pair-check><div><dt>기종</dt><dd data-pair-model>{NO_VALUE}</dd></div><div><dt>기체번호</dt><dd data-pair-serial>{serial}</dd></div><div><dt>담당</dt><dd>나 (등록하는 사람)</dd></div></dl></div>
      </div>
      <Chk rows={rows} style={{ marginTop: 'auto' }} />
    </div>
    <form className="p5-pane p5-rnamep u2-form" noValidate onSubmit={submit} data-pair-card="name">
      <b className="p4-rh">이름</b>
      <div className="p4-mu p4-small p4-rnote">관제 화면과 알림에 이 이름으로 보입니다. 연결한 사람이 담당자가 됩니다.</div>
      <input className="p4-field" name="name" aria-label="로봇 이름" value={name} maxLength={128} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      {msg && <p className="u2-msg" role="alert">{msg}</p>}
      <button type="submit" className="p4-btnp p5-rgo" disabled={busy}>{busy ? '연결하는 중…' : '연결하기'}</button>
    </form>
  </RegFrame>;
  return <section className={`proto pv u2 u22${light ? ' light' : ''}`} aria-label="새 로봇 추가" data-pair="name">
    <div className="bgcam" />
    <div className="g dk top"><button type="button" className="bk" aria-label="닫기" onClick={close}>{BACK}</button><b>로봇 연결</b><Steps n={2} /></div>
    <div className="g pill" data-pair-pill style={{ left: '50%', top: '17px', transform: 'translateX(-50%)', color: 'var(--ink)' }}>{OK(16, 'var(--pr)')}{fromOffer ? '로봇이 QR 을 읽었습니다' : '코드를 확인했습니다'}</div>
    <form className="u2-form" noValidate onSubmit={submit}>
      <div className="g" data-pair-card="check" style={{ left: '12px', top: '68px', bottom: '12px', width: '404px', padding: '20px 22px', borderRadius: '22px' }}>
        <div style={{ display: 'flex', gap: '18px' }}>
          <div style={{ width: '104px', height: '104px', borderRadius: '18px', background: 'linear-gradient(180deg,#f4f6f8,#e3e7ec)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ink)', flex: 'none', boxShadow: 'inset 0 1px 0 #fff' }}>
            <img src={ROBOT_ART} alt="" onError={hideBroken} style={{ width: '96px', height: '96px', objectFit: 'contain', filter: 'drop-shadow(0 6px 8px rgba(20,30,50,.18))' }} /></div>
          <div style={{ flex: 1 }}>
            <div className="h">이 로봇이 맞나요?</div>
            <div className="sub">로봇 몸통 아래 기체번호와 같은지 보세요.</div>
            <dl className="kv" data-pair-check><div><dt>기종</dt><dd data-pair-model>{NO_VALUE}</dd></div><div><dt>기체번호</dt><dd data-pair-serial>{serial}</dd></div><div><dt>담당</dt><dd>나 (등록하는 사람)</dd></div></dl>
          </div></div>
        <Chk rows={rows} style={{ position: 'absolute', left: '14px', right: '14px', bottom: '14px', paddingTop: '8px', borderTop: '1px solid rgba(20,30,50,.08)' }} />
      </div>
      <div className="g" data-pair-card="name" style={{ right: '12px', top: '68px', bottom: '12px', width: '404px', padding: '20px 22px', borderRadius: '22px' }}>
        <div className="h">이름</div>
        <div className="sub">관제 화면과 알림에 이 이름으로 보입니다. 연결한 사람이 담당자가 됩니다.</div>
        <input className="field" style={{ marginTop: '14px' }} name="name" aria-label="로봇 이름" value={name} maxLength={128} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        {msg && <p className="u2-msg" role="alert">{msg}</p>}
        <button type="submit" className="prim" style={{ left: '22px', right: '22px', bottom: '22px', height: '52px' }} disabled={busy}>{busy ? '연결하는 중…' : '연결하기'}</button>
      </div>
    </form>
  </section>;
}

const IC = {
  site: <path d="M12 20h.01M2 8.82a15 15 0 0 1 20 0M5 12.859a10 10 0 0 1 14 0M8.5 16.429a5 5 0 0 1 7 0" />,
  server: <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />,
  robot: <><path d="M12 20v2" /><path d="M12 2v2" /><path d="M17 20v2" /><path d="M17 2v2" /><path d="M2 12h2" /><path d="M2 17h2" /><path d="M2 7h2" /><path d="M20 12h2" /><path d="M20 17h2" /><path d="M20 7h2" /><path d="M7 20v2" /><path d="M7 2v2" /><rect x="4" y="4" width="16" height="16" rx="2" /><rect x="8" y="8" width="8" height="8" rx="1" /></>,
  mode: <><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" /><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" /><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" /></>,
  battery: <><rect x="3" y="7" width="16" height="10" rx="2" /><path d="M21 10.5v3" /></>,
  owner: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
};
const Row = ({ ic, k, v, em = '', id }: { ic: JSX.Element; k: string; v: string; em?: string; id: string }) =>
  <div data-done-row={id}><svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true">{ic}</svg><span>{k}</span>{v}<em>{em}</em></div>;
/** 5 판 등록 끝 한 줄: 값이 아직 없으면 「받는 중」 + 도는 표시(mai 14:08 3번 · 지어내지 않음) */
const LiveRow = ({ ic, k, v, em = '', id }: { ic: JSX.Element; k: string; v: string | null; em?: string; id: string }) =>
  <div data-done-row={id} data-wait={v == null || undefined}><svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true">{ic}</svg><span>{k}</span>
    {v ?? <span className="p5-recv" role="status"><i className="p4-spin" aria-hidden="true" />받는 중</span>}<em>{em}</em></div>;
const LIVE_MS = 2000, LIVE_FOR = 120000;
/** 등록 끝 오른쪽 칸 = 서버 로봇 값을 2 초마다 다시 받는다(연결 · 상태 · 모드 · 배터리가 다 오거나 2 분까지). 못 받으면 앞 값 그대로 */
function useLiveRobot(first: Robot) {
  const [r, setR] = useState(first);
  useEffect(() => {
    const op = new AbortController(), t0 = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try { const x = toRobot(await api.robot(first.id, op.signal)); if (op.signal.aborted) return; setR(x); if (x.online && x.status && x.battery != null) return; }
      catch { if (op.signal.aborted) return; }
      if (Date.now() - t0 < LIVE_FOR) timer = setTimeout(() => void tick(), LIVE_MS);
    };
    void tick();
    return () => { op.abort(); clearTimeout(timer); };
  }, [first.id]);
  return r;
}
const gaitName = (g?: string | null) => GAITS.find((x) => x.g === g)?.name;

/** 완료(u2_3): 등록 안내(data-pair-done) · 지도 스캔(ScanStart 그대로) · 내 로봇 보기 · 오른쪽 여섯 줄 = confirm 답(없는 값은 «미확인») */
export function PairDone({ name, again, robot: first, user, scan, toMine, close, fromOffer, ssid }: { fromOffer?: boolean; ssid?: string | null; name: string; again: boolean; robot: Robot; user?: User; scan: () => void; toMine: () => void; close: () => void }) {
  const live = useLiveRobot(first), robot = PHONE_V4.on ? live : first;
  const light = useTheme()[1], gait = gaitName(robot.defaultGait);
  // 5 판 = 승인 모바일 판 done(팀장 12/03 13:30 7번 「스캔 단추 글 넘침」): 왼 판 = 체크 · 제목 · 설명, 아래 「이 현장 지도 스캔하기」 · 「내 로봇 보기」 를 판 너비로 세로 · 오른 판 = 여섯 줄
  if (PHONE_V4.on) return <RegFrame at={4} back={close} label="새 로봇 추가" pair="done" two>
    <div className="p5-pane p5-rdone" data-pair-card="done">
      <span className="p4-rdok"><P4Icon s={24}>{P4I.check}</P4Icon></span>
      <div role="status" data-pair-done>
        <b className="p4-rdh">{again ? `${name} · 기존 로봇에 다시 연결했습니다.` : `${name}${eulReul(name)} 연결했습니다`}</b>
        <div className="p4-mu p4-small b">{again ? '옛 연결 키는 폐기됐고, 진행 중이던 조종은 정지·잠금됐습니다. ' : ''}{fromOffer ? '관제 화면 로봇 목록에도 추가되었습니다.' : '로봇이 연결되면 내 로봇에서 조종권을 잡으세요.'}</div>
      </div>
      <div className="p5-rdb">
        {user && <ScanStart user={user} robots={[robot]} label="이 현장 지도 스캔하기" start={scan} look={{ cls: 'p4-btnl p5-rscan', noCls: 'p4-mu p4-small u2-no', icon: <P4Icon s={16}>{P4I.scan}</P4Icon> }} />}
        <button type="button" className="p4-btnp p5-rgo" onClick={toMine}>내 로봇 보기</button>
      </div>
    </div>
    <div className="p5-pane p5-rkv kv2" data-pair-card="robot" aria-label="연결한 로봇">
      <LiveRow id="site" ic={IC.site} k="현장" v={ssid ?? robot.lastSsid ?? (fromOffer ? NO_WIFI : NO_VALUE)} em={ssid || robot.lastSsid ? 'Wi-Fi' : ''} />
      <LiveRow id="server" ic={IC.server} k="서버" v={robot.online ? '연결됨' : null} em={robot.online ? '' : '로봇이 서버에 붙는 중'} />
      <LiveRow id="robot" ic={IC.robot} k="로봇" v={robot.status ? STATUS_NAME[robot.status] : null} />
      <LiveRow id="mode" ic={IC.mode} k="모드" v={gait ? `${gait} Mode` : robot.online ? NO_VALUE : null} em={gait ? '기본' : ''} />
      <LiveRow id="battery" ic={IC.battery} k="배터리" v={robot.battery != null ? `${batPct(robot.battery)} %` : null} />
      <Row id="owner" ic={IC.owner} k="담당" v={ownerName(robot)} em={user && robot.owner === user.id ? '연결한 사람' : ''} />
    </div>
  </RegFrame>;
  return <section className={`proto pv u2 u23${light ? ' light' : ''}`} aria-label="새 로봇 추가" data-pair="done">
    <div className="bgmap" />
    <div className="g top"><button type="button" className="bk" aria-label="닫기" onClick={close}>{BACK}</button><b>로봇 연결</b><Steps n={3} /></div>
    <div className="g" data-pair-card="done" style={{ left: '12px', top: '68px', bottom: '12px', width: '404px', padding: '22px', borderRadius: '22px' }}>
      <div style={{ width: '46px', height: '46px', borderRadius: '50%', background: 'linear-gradient(180deg,#18a07e,#0e7f63)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', boxShadow: '0 8px 18px rgba(14,127,99,.35)' }}>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '24px', height: '24px', strokeWidth: 2.4 }} aria-hidden="true"><path d="M6 12.5l4 4L18 8" /></svg></div>
      <div role="status" data-pair-done>
        <div className="h" style={{ marginTop: '14px' }}>{again ? `${name} · 기존 로봇에 다시 연결했습니다.` : `${name}${eulReul(name)} 연결했습니다`}</div>
        <div className="sub">{again ? '옛 연결 키는 폐기됐고, 진행 중이던 조종은 정지·잠금됐습니다. ' : ''}{fromOffer ? '관제 화면 로봇 목록에도 추가되었습니다.' : '로봇이 연결되면 내 로봇에서 조종권을 잡으세요.'}</div>
      </div>
      {user && <ScanStart user={user} robots={[robot]} label="이 현장 지도 스캔하기" start={scan} look={{ cls: 'scanb', noCls: 'sub u2-no',
        style: { position: 'absolute', left: '22px', right: '22px', bottom: '84px', height: '44px', borderRadius: '14px', border: '1px solid rgba(14,127,99,.35)', background: 'rgba(14,127,99,.07)', color: '#0e7f63', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '7px', fontSize: '14px', fontWeight: 800 },
        icon: <svg className="ic" viewBox="0 0 24 24" style={{ width: '17px', height: '17px' }} aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 12h10" /></svg> }} />}
      <button type="button" className="prim" style={{ left: '22px', right: '22px', bottom: '22px', height: '52px' }} onClick={toMine}>내 로봇 보기</button>
    </div>
    <div className="g kv2" data-pair-card="robot" style={{ left: '428px', right: '12px', top: '68px', bottom: '12px', padding: '12px 18px', borderRadius: '22px' }} aria-label="연결한 로봇">
      <Row id="site" ic={IC.site} k="현장" v={NO_VALUE} />
      <Row id="server" ic={IC.server} k="서버" v={robot.online ? '연결됨' : '아직 연결 전'} em={robot.online || fromOffer ? '' : '로봇 연결 뒤'} />
      <Row id="robot" ic={IC.robot} k="로봇" v={robot.status ? STATUS_NAME[robot.status] : NO_VALUE} />
      <Row id="mode" ic={IC.mode} k="모드" v={gait ? `${gait} Mode` : NO_VALUE} em={gait ? GAIT_NOTE[robot.defaultGait!] : ''} />
      <Row id="battery" ic={IC.battery} k="배터리" v={robot.battery != null ? `${batPct(robot.battery)} %` : NO_VALUE} />
      <Row id="owner" ic={IC.owner} k="담당" v={ownerName(robot)} em={user && robot.owner === user.id ? '연결한 사람' : ''} />
    </div>
  </section>;
}

/** 순서 점검(u2_4) 틀: 위 줄(‹ 제목) · 왼쪽 막힘 칸(빨간 ! · 제목 · 설명 · 다시 점검) · 오른쪽 단계 줄(시안 .chk). 로봇 연결 중 서버 무응답(phone-offer)과 로봇 순서 점검(PhoneCheck)이 같이 쓴다 */
export function CheckScreen({ title, head, sub, rows, again, back, steps, children }: { title: string; head: string; sub: string; rows: ChkRow[]; again: () => void; back: () => void; steps?: number; children?: ReactNode }) {
  const light = useTheme()[1];
  if (PHONE_V4.on && steps != null) return <RegFrame at={steps === 1 ? 1 : steps} back={back} label={title} pair="check">
    <RegBlocked head={head} sub={sub} rows={rows} action={<button type="button" className="p4-btnp" onClick={again}>다시 점검</button>}>{children}</RegBlocked>
  </RegFrame>;
  return <section className={`proto pv u2 u24${light ? ' light' : ''}`} aria-label={title} data-pair="check">
    <div className="bgmap" />
    <div className="g top"><button type="button" className="bk" aria-label="닫기" onClick={back}>{BACK}</button><b>{title}</b>{steps != null && <Steps n={steps} />}</div>
    <div className="g u24-left" style={{ left: '12px', top: '68px', bottom: '12px', width: '404px', padding: '22px', borderRadius: '22px' }}>
      <div className="u24-bang" style={{ width: '46px', height: '46px', borderRadius: '50%', background: 'rgba(224,74,47,.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--red)' }}>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '24px', height: '24px' }} aria-hidden="true"><path d="M12 7v6M12 16.5v.01" /></svg></div>
      <div className="h" style={{ marginTop: '14px' }} role="alert">{head}</div>
      <div className="sub">{sub}</div>
      {children}
      <button type="button" className="prim" style={{ left: '22px', right: '22px', bottom: '22px', height: '52px' }} onClick={again}>다시 점검</button>
    </div>
    <div className="g u24-right" style={{ left: '428px', right: '12px', top: '68px', bottom: '12px', padding: '12px 10px', borderRadius: '22px' }}>
      <Chk rows={rows} />
    </div>
  </section>;
}

/** 로봇 순서 점검(u2_4 · 「K-01 순서 점검」): PC 「자세히 점검」 과 같은 판정(readycheck checks) · 보기 전용. 다시 점검 = 서버 값 다시 받기(부르는 쪽).
 *  확인됨 = ok, 막힘 = bad(첫 막힘의 까닭을 제목 아래 글로), 서버에 값 없음 = wait */
export function PhoneCheck({ r, server, again, back }: { r: Robot; server: boolean; again: () => void; back: () => void }) {
  const list = checks(r, server), first = list.find((s) => s.state === 'blocked');
  const rows: ChkRow[] = list.map(({ key, name, state }) => {
    if (!server) return key === 'server' ? { key, name, state: 'bad', note: '응답 없음' } : { key, name, state: 'wait' };
    return { key, name, state: state === 'ok' ? 'ok' : state === 'blocked' ? 'bad' : 'wait', note: state === 'blocked' ? '막힘' : state === 'ok' ? '확인됨' : '' };
  });
  const head = !server ? '서버가 응답하지 않습니다' : first ? `${first.name} 막힘` : '막힌 단계가 없습니다';
  const sub = !server ? '인터넷 연결을 확인한 뒤 다시 점검하세요.' : first ? first.why : '보기 전용입니다. 조종 가부는 조종 화면이 정합니다.';
  return <CheckScreen title={`${r.name} 순서 점검`} head={head} sub={sub} rows={rows} again={again} back={back} />;
}
