import { useEffect, useRef, useState, type DependencyList, type FormEvent, type ReactNode } from 'react';
import type { BusyHour, OrgSettingsPatch } from '../../../contracts/ts';
import { api, type ApiFail, type OrgNet, type SiteNetwork } from '../api';
import { durText } from '../orgbusy';
import { stageGrow } from '../stage';
import { Pick } from './u4/pick';
import { MAKING, OS_NAME, WHY, myOs, useInstallers } from '../pairing';

/** 무대가 세로로 늘면(stage.ts stageGrow · 16:10 · 4:3) 아래 끝(1056)에 붙은 칸은 그만큼 길게, 그 안 목록은 늘어난 높이에 드는 줄만큼 한 쪽 줄 수를 늘림. 16:9 는 시안 값 그대로 */
export const grow = (px: number) => `${px + stageGrow()}px`;
export const more = (base: number, row: number) => base + Math.floor(stageGrow() / row);
export const NO = '서버에 값 없음';
export const ONLY_ADMIN = '총괄만 바꿀 수 있습니다';
const NO_CROWD = '혼잡 시간을 저장하는 서버 기능이 아직 없어 추가할 수 없습니다.';
const NO_NET = '현장 네트워크를 저장하는 서버 기능이 아직 없어 추가할 수 없습니다.';
const two = (n: number) => String(n).padStart(2, '0');
/** 혼잡 시간 시각 고르기: 브라우저 기본 시계(「08:00 AM」 · 우리 결 아님, 팀장 02:43 8 번) 대신 10 분 단위 목록. 서버에 있던 값이 10 분에 안 맞으면 그 값도 목록에 넣는다 */
export const TIMES = Array.from({ length: 144 }, (_, i) => `${two(Math.floor(i / 6))}:${two((i % 6) * 10)}`);
const timeItems = (cur: string) => (cur && !TIMES.includes(cur) ? [...TIMES, cur].sort() : TIMES).map((t) => ({ value: t, label: t }));
export const md = (iso: string) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };
/** 시안 시각 꼴: 오늘이면 HH:MM(today=true 면 「오늘 HH:MM」), 어제면 「어제 HH:MM」(yesterday=false 면 M/D, 시안 최근 활동), 그 밖은 M/D HH:MM */
export const when = (iso: string, today = false, now = new Date(), yesterday = true) => {
  const d = new Date(iso), hm = `${two(d.getHours())}:${two(d.getMinutes())}`, day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const gap = Math.round((day(now) - day(d)) / 86400000);
  return gap === 0 ? (today ? `오늘 ${hm}` : hm) : gap === 1 && yesterday ? `어제 ${hm}` : `${md(iso)} ${hm}`;
};
/** 서버에서 한 번 받기(deps 가 바뀌면 다시). err = 서버 문장 */
export function useLoad<T>(get: () => Promise<T>, deps: DependencyList) {
  const [st, set] = useState<{ v?: T; err?: string }>({});
  useEffect(() => {
    let live = true;
    get().then((v) => live && set({ v }), (e) => live && set({ err: (e as ApiFail).message ?? String(e) }));
    return () => { live = false; };
  }, deps);   // eslint-disable-line react-hooks/exhaustive-deps
  return st;
}
/** 조직 설정 한 벌(GET /org/settings) · save = 기존 PATCH 길(api.saveSettings) 로 그 칸만 보내고 받은 값으로 바꿈. 실패 = 서버 문장(err) · say 가 있으면 저장 실패를 그 글로 */
export function useOrgSettings(cancel?: AbortSignal, say?: (f: ApiFail) => string) {
  const [v, setV] = useState<OrgNet | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const saving = useRef(false);
  useEffect(() => { let live = true; api.settings(cancel).then((x) => live && setV(x), (e: ApiFail) => live && setErr(e.message)); return () => { live = false; }; }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (p: OrgSettingsPatch & { networks?: SiteNetwork[] }) => {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    setErr('');
    try { setV(await api.saveSettings(p, cancel)); return true; }
    catch (e) { setErr(say ? say(e as ApiFail) : (e as ApiFail).message); return false; }
    finally { saving.current = false; setBusy(false); }
  };
  return { v, err, busy, save };
}
/** 시안 칸에 다 안 들어가는 목록은 쪽으로 넘긴다(스크롤 없음). 한 쪽이면 아무것도 그리지 않는다 */
export const Pager = ({ n, per, at, go }: { n: number; per: number; at: number; go: (i: number) => void }) => {
  const pages = Math.ceil(n / per);
  if (pages <= 1) return null;
  return <span className="row u9-pager" style={{ gap: '8px' }} data-u9-pager>
    <button type="button" className="btns sb" aria-label="앞 쪽" disabled={at === 0} onClick={() => go(at - 1)}>‹</button>
    <span className="mu2">{at + 1} / {pages}</span>
    <button type="button" className="btns sb" aria-label="다음 쪽" disabled={at >= pages - 1} onClick={() => go(at + 1)}>›</button>
  </span>;
};
/** 칸 안 한 줄 안내(서버 기능 없음 까닭 · 오류). 빈 목록 글은 쓰지 않는다(W183) */
export const Why = ({ children, alert }: { children: ReactNode; alert?: boolean }) => <p className="mu2 u9-why" role={alert ? 'alert' : undefined} data-why>{children}</p>;


const NET_MAX = 32, NET_PER = 6;
/** 줄 수 한도 글(NET_MAX 32 와 같은 수 · 영어 사전 열쇠가 화면 글 그대로 있게) */
const NET_FULL = '현장 네트워크는 32 개까지 넣을 수 있습니다.';
const NET_KIND: [SiteNetwork['kind'], string][] = [['WIFI', 'Wi-Fi'], ['LTE', 'LTE'], ['ETHERNET', '유선']];
const NO_PW = '비밀번호를 적지 마세요';
type NetForm = { kind: SiteNetwork['kind']; name: string; priority: string; note: string; at: number | null };
const netName = (n: SiteNetwork) => n.ssid ?? n.apn ?? '유선';
/** 고친 한 줄 → 서버 모양(WIFI 만 ssid · LTE 만 apn), 틀리면 까닭 글 */
export function netCheck(list: SiteNetwork[], f: NetForm): SiteNetwork | string {
  const name = f.name.trim(), note = f.note.trim(), p = Number(f.priority);
  if (f.at == null && list.length >= NET_MAX) return NET_FULL;
  if (f.kind === 'WIFI' && !name) return 'Wi-Fi 이름(SSID)을 넣으세요.';
  if (f.kind === 'WIFI' && name.length > 32) return 'Wi-Fi 이름(SSID)은 32 자까지입니다.';
  if (f.kind === 'LTE' && !name) return 'LTE APN 을 넣으세요.';
  if (f.kind === 'LTE' && name.length > 64) return 'LTE APN 은 64 자까지입니다.';
  if (!/^\d+$/.test(f.priority.trim()) || p < 1 || p > 99) return '우선순위는 1 ~ 99 사이 정수로 넣으세요.';
  if (note.length > 64) return '메모는 64 자까지입니다.';
  const n: SiteNetwork = { kind: f.kind, ssid: f.kind === 'WIFI' ? name : null, apn: f.kind === 'LTE' ? name : null, priority: p, note };
  if (list.some((x, i) => i !== f.at && x.kind === n.kind && x.ssid === n.ssid && x.apn === n.apn)) return '같은 네트워크가 이미 있습니다.';
  return n;
}

const PING_N = 5;
const clock = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
export function Network({ admin, cancel, mobile = false }: { admin: boolean; cancel?: AbortSignal; mobile?: boolean }) {
  const [why, setWhy] = useState('');
  const org = useOrgSettings(cancel), nets = org.v?.networks;
  const [form, setForm] = useState<NetForm | null>(null), [formWhy, setFormWhy] = useState(''), [selectedPage, setPg] = useState(0);
  const order = (nets ?? []).map((n, i) => ({ n, i })).sort((a, b) => a.n.priority - b.n.priority);
  const pg = Math.min(selectedPage, Math.max(0, Math.ceil(order.length / NET_PER) - 1));
  const open = (at: number | null) => { const n = at == null ? null : nets![at]; setFormWhy(''); setForm(n ? { kind: n.kind, name: n.ssid ?? n.apn ?? '', priority: String(n.priority), note: n.note ?? '', at } : { kind: 'WIFI', name: '', priority: String(Math.min(99, (nets?.length ?? 0) + 1)), note: '', at: null }); };
  const add = () => { if (!nets) return setWhy(NO_NET); if (!admin) return setWhy(ONLY_ADMIN); if (nets.length >= NET_MAX) return setWhy(NET_FULL); setWhy(''); open(null); };
  const put = (next: SiteNetwork[]) => org.save({ networks: next });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!admin || !form || !nets) return;
    const n = netCheck(nets, form);
    if (typeof n === 'string') return setFormWhy(n);
    if (await put(form.at == null ? [...nets, n] : nets.map((x, i) => (i === form.at ? n : x)))) { setForm(null); setFormWhy(''); }
  };
  const ed = (k: 'kind' | 'name' | 'priority' | 'note') => ({ name: k, value: form?.[k] ?? '', onChange: (e: { target: { value: string } }) => { setForm({ ...form!, [k]: e.target.value }); setFormWhy(''); } });
  const shown = order.slice(pg * NET_PER, pg * NET_PER + NET_PER);
  // 서버 점검 값이 따로 없어, 이 화면이 직접 재는 것만 쓴다: 앱 → 서버 API 오가는 시간(GET /me) 을 PING_N 번 재어 가운데 값.
  // 「점검 하기」 를 누르면 재는 동안 단추에 도는 동그라미 · 끝나면 잰 값과 점검 시각(초까지)으로 바뀐다(12/02 A4)
  const [check, setCheck] = useState(0), [checking, setChecking] = useState(false);
  const ping = useLoad(async () => {
    setChecking(true);
    try {
      const ms: number[] = [];
      for (let i = 0; i < PING_N; i++) { const t = performance.now(); await api.me(cancel); ms.push(performance.now() - t); }
      return { ms: Math.round(ms.sort((a, b) => a - b)[PING_N >> 1]), at: new Date() };
    } finally { setChecking(false); }
  }, [check]);
  return <div className={mobile ? 'st-field-view' : undefined}>
  <div className="hd"><span className="ttl">현장 연결</span>
    <p>저장된 현장 네트워크와 서버. 연결 상태는 모든 탭 위쪽 줄에도 늘 보입니다.</p></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"900px",height:"600px"}} aria-label="현장 네트워크 목록">
    <div className="ph"><span className="ttl">현장 네트워크 목록</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}>{nets && <span className="mu2" style={{fontSize:"13px",fontWeight:700}} data-u9-net-nopw>{NO_PW}</span>}<button type="button" className="btnp sb" aria-disabled={!nets || !admin || nets.length >= NET_MAX || undefined} disabled={org.busy} onClick={add} data-u9-net-add><svg className="ic" viewBox="0 0 24 24" style={{width:"16px",height:"16px"}}><path d="M5 12h14" /><path d="M12 5v14" /></svg>네트워크 추가</button></span></div>
    {nets && shown.map(({ n, i }) => <div key={`${n.kind}-${netName(n)}`} className="rw" style={{minHeight:"58px"}} data-u9-net={i}>
      <span className="mu2" style={{width:"64px",fontWeight:800}}>{NET_KIND.find((k) => k[0] === n.kind)![1]}</span>
      <div>{n.ssid ?? n.apn ? <span translate="no">{netName(n)}</span> : netName(n)}<small>{n.note ? <span translate="no">{n.note}</span> : '메모 없음'}</small></div>
      <span className="mu2" style={{marginLeft:"auto",fontWeight:700}} data-u9-net-pri>우선 {n.priority}</span>
      {admin && <><button type="button" className="btns sb" disabled={org.busy} onClick={() => open(i)} aria-label={`${netName(n)} 고치기`}>고치기</button>
        <button type="button" className="btns sb" disabled={org.busy} onClick={() => put(nets.filter((_, j) => j !== i))} aria-label={`${netName(n)} 지우기`}>×</button></>}</div>)}
    {nets && <Pager n={order.length} per={NET_PER} at={pg} go={setPg} />}
    {form && <form className="row" style={{gap:"10px",marginTop:"10px",fontSize:"13.5px",fontWeight:600,flexWrap:"wrap"}} onSubmit={submit} data-u9-net-form aria-label={form.at == null ? '네트워크 추가' : '네트워크 고치기'} noValidate>
      <Pick style={{ width: 124 }} label="종류" value={form.kind} items={NET_KIND.map(([value, label]) => ({ value, label }))}
        onChange={(value) => ed('kind').onChange({ target: { value } })} />
      {form.kind !== 'ETHERNET' && <input className="inp" style={{height:"40px",width:"220px"}} autoComplete="off" maxLength={form.kind === 'WIFI' ? 32 : 64} aria-label={form.kind === 'WIFI' ? 'Wi-Fi 이름(SSID)' : 'APN'} placeholder={form.kind === 'WIFI' ? 'Wi-Fi 이름(SSID)' : 'APN'} {...ed('name')} />}
      <input className="inp" style={{height:"40px",width:"90px"}} type="number" min={1} max={99} step={1} aria-label="우선순위" {...ed('priority')} />
      <input className="inp" style={{height:"40px",width:"240px"}} autoComplete="off" maxLength={64} aria-label="메모" placeholder="메모(64 자까지)" {...ed('note')} />
      <button type="submit" className="btnp sb" disabled={org.busy}>저장</button><button type="button" className="btns sb" onClick={() => { setForm(null); setFormWhy(''); }}>취소</button>
      {formWhy && <span role="alert" style={{color:"#ff4d4f"}}>{formWhy}</span>}</form>}
    {(!nets || why || org.err) && <Why alert={!!(why || org.err)}>{why || org.err || (nets ? '' : org.v || org.err ? '현장 네트워크를 저장하는 서버 기능이 아직 없습니다.' : '')}</Why>}
    {nets && !admin && <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"10px"}}>{ONLY_ADMIN}</p>}
    <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"18px",lineHeight:1.6}}>로봇 한 대의 연결 상태와 바꾸기는 로봇 탭에서 봅니다.</p></div>
  <div className="pane" style={{left:"1292px",top:"160px",width:"604px",height:"600px"}} aria-label="서버">
    <div className="ph"><span className="ttl">서버</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}>{ping.v ? <span className="okb">정상</span> : ping.err ? <span className="mu2">연결 안 됨</span> : null}</span></div>
    <div className="row" style={{gap:"14px",paddingBottom:"18px"}}><span className="av2" style={{width:"48px",height:"48px"}}><svg className="ic" viewBox="0 0 24 24" style={{width:"22px",height:"22px"}}><rect width="20" height="8" x="2" y="2" rx="2" ry="2" /><rect width="20" height="8" x="2" y="14" rx="2" ry="2" /><line x1="6" x2="6.01" y1="6" y2="6" /><line x1="6" x2="6.01" y1="18" y2="18" /></svg></span>
      <div style={{fontSize:"17px",fontWeight:800}}>{location.host}
        <div className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"3px"}}>{ping.v ? `마지막 점검 ${clock(ping.v.at)}` : ping.err ?? ''}</div></div></div>
    <div className="rw" style={{minHeight:"58px"}}><span className={ping.v ? 'yes' : 'mu2'}><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></span>
      <div>서버 응답 시간<small data-u9-ping role="status">{ping.v ? `${ping.v.ms} ms · ${PING_N} 번 잰 가운데 값` : ping.err || '점검 중…'}</small></div>
      <button type="button" className="btns sb u9-ping-btn" disabled={checking} aria-busy={checking || undefined} onClick={() => setCheck((n) => n + 1)} data-u9-check>
        {checking && <span className="u9-spin" aria-hidden="true" data-spin />}{checking ? '점검 중' : '점검 하기'}</button></div></div>
  {/* 현장 확인(첫 연결 승인) 칸은 서버 기능이 없어 「지원하지 않습니다」 한 줄뿐이라 뺌(R-06 쓸 수 없는 칸 · TABS 11/30). 아래 한 칸을 꽉 채움 */}
  <div className="pane" style={{left:"368px",top:"784px",width:"1528px",height:grow(272)}} aria-label="끊겼을 때">
    <div className="ph"><span className="ttl">끊겼을 때</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <p className="mu2" style={{fontSize:"13.5px",fontWeight:600,marginBottom:"14px"}}>서버 점검에 실패하면 이 기기의 네트워크를 확인하세요. 로봇별 연결 상태는 로봇 탭에서 확인할 수 있습니다.</p>
    <a className="btns sb" style={{display:"inline-flex",width:"auto"}} href="#/fleet">로봇 탭 열기</a></div>
  </div>;
}

/** 현장 혼잡 시간(u9_8). 혼잡 시간 = 조직 설정 busy_hours(요일 막대 · 06:00 ~ 22:00 · 시간당 87.5 px), 중복 점검 기준 = dup_inspect_min(분 · 30 분씩).
 *  총괄만 고침(PATCH 기존 길 · busy_hours 는 목록 전체). 옛 서버라 값이 없으면 지어내지 않고 비움 · 까닭 한 줄(W183). 바꾼 기록은 서버 값이 없다 */
const DAYS: [BusyHour['day'], string][] = [['mon', '월'], ['tue', '화'], ['wed', '수'], ['thu', '목'], ['fri', '금'], ['sat', '토'], ['sun', '일']];
// 막대 눈금 06:00 ~ 24:00(1400 px). 기본 혼잡 시간의 밤 교대 21:45 ~ 22:30 까지 막대로 보이게 22 시 끝에서 늘림(12/02 A4)
const H0 = 6, H1 = 24, PX_H = 1400 / (H1 - H0);
const hours = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h + m / 60; };
export function Crowd({ admin, cancel, mobile = false }: { admin: boolean; cancel?: AbortSignal; mobile?: boolean }) {
  const org = useOrgSettings(cancel), list = org.v?.busy_hours, dup = org.v?.dup_inspect_min;
  const [why, setWhy] = useState(''), [add, setAdd] = useState<BusyHour | null>(null), [addWhy, setAddWhy] = useState('');
  const [editing, setEditing] = useState<BusyHour | null>(null), [revision, setRevision] = useState(0);
  const audit = useLoad(
    () => admin ? api.events(new URLSearchParams({ category: 'ACCOUNT', limit: '100' }), cancel) : Promise.resolve(null),
    [admin, revision, cancel],
  );
  const changes = audit.v?.items.filter((entry) => entry.code === 'ORG_SETTINGS_UPDATED' &&
    ('busy_hours' in entry.data || 'dup_inspect_min' in entry.data)).slice(0, 4);
  const save = async (patch: OrgSettingsPatch) => {
    if (!admin || !await org.save(patch)) return false;
    setRevision((n) => n + 1);
    return true;
  };
  const put = (next: BusyHour[]) => save({ busy_hours: next });
  const scheduleRows = (list ?? []).filter((entry) => mobile || hours(entry.start) < H0 || hours(entry.end) > H1);
  const edit = (entry: BusyHour | null) => {
    setEditing(entry);
    setAdd(entry ?? { day: 'mon', start: '08:00', end: '09:00', label: '' });
    setAddWhy('');
  };
  const remove = async (entry: BusyHour) => {
    if (list && await put(list.filter((row) => row !== entry)) && editing === entry) {
      setAdd(null); setEditing(null);
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!admin || !add || !list) return;
    if (!/^\d\d:\d\d$/.test(add.start) || !/^\d\d:\d\d$/.test(add.end) || add.start >= add.end) return setAddWhy('끝은 시작보다 늦어야 합니다. 자정을 넘으면 두 줄로 나눠 넣으세요.');
    if (!add.label.trim()) return setAddWhy('이름을 넣으세요(예: 출근 · 점심).');
    const row = { ...add, label: add.label.trim() };
    if (editing && !list.includes(editing)) return setAddWhy('목록이 바뀌었습니다. 항목을 다시 선택하세요.');
    if (await put(editing ? list.map((entry) => entry === editing ? row : entry) : [...list, row])) {
      setAdd(null); setEditing(null); setAddWhy('');
    }
  };
  const close = () => { setAdd(null); setEditing(null); setAddWhy(''); };
  const step = (d: number) => { if (dup != null) void save({ dup_inspect_min: Math.min(1440, Math.max(30, dup + d)) }); };
  const ed = (k: keyof BusyHour) => ({ name: k, value: add?.[k] ?? '', onChange: (e: { target: { value: string } }) => { setAdd({ ...add!, [k]: e.target.value }); setAddWhy(''); } });
  return <div className={mobile ? 'st-field-view' : undefined}>
  <div className="hd"><span className="ttl">현장 혼잡 시간</span>
    <p>사람이 많은 시간입니다. 총괄이 정하며 바꾼 기록이 남습니다.</p></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"1528px",height:"620px"}} aria-label="혼잡 시간">
    <div className="ph"><span className="ttl">혼잡 시간</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}>{!admin && list && <span className="mu2" style={{fontSize:"13px",fontWeight:600}}>{ONLY_ADMIN}</span>}<button type="button" className="btnp sb" disabled={!!list && (!admin || org.busy)} aria-disabled={!list || undefined} data-u9-crowd-add-open
      onClick={() => list ? edit(null) : setWhy(NO_CROWD)}><svg className="ic" viewBox="0 0 24 24" style={{width:"16px",height:"16px"}}><path d="M5 12h14" /><path d="M12 5v14" /></svg>시간 추가</button></span></div>
    {!mobile && <div style={{position:"relative",height:"22px",marginBottom:"8px"}}>{Array.from({ length: (H1 - H0) / 2 + 1 }, (_, i) => <span key={i} style={{position:"absolute",left:`${48 + i * 2 * PX_H}px`,transform:"translateX(-50%)",fontSize:"12.5px",fontWeight:600,color:"#9aa19d"}}>{two(H0 + i * 2)}:00</span>)}</div>}
    {!mobile && DAYS.map(([d, name]) => <div key={d} className="row" style={{gap:"20px",marginBottom:"10px"}}><span style={{width:"28px",fontSize:"15px",fontWeight:800}}>{name}</span>
      <div className="tl2" style={{width:"1400px"}}>{(list ?? []).filter((x) => x.day === d).map((x) => {
        const a = Math.max(H0, hours(x.start)), b = Math.min(H1, hours(x.end));
        return b > a && <b key={`${x.start}-${x.end}-${x.label}`} style={{left:`${(a - H0) * PX_H}px`,width:`${(b - a) * PX_H}px`}} title={`${x.start} ~ ${x.end}`}>
          {admin && hours(x.start) >= H0 && hours(x.end) <= H1
            ? <button className="st-crowd-edit" type="button" aria-label={`${x.label} 고치기`} disabled={org.busy} onClick={() => edit(x)}><span translate="no">{x.label}</span></button> : <span translate="no">{x.label}</span>}</b>;
      })}</div></div>)}
    {scheduleRows.length > 0 && <ul className="st-crowd-rows">
      {scheduleRows.map((entry) => <li className="rw" key={`${entry.day}-${entry.start}-${entry.end}-${entry.label}`} data-busy>
        <span>{DAYS.find(([day]) => day === entry.day)?.[1]}{' '}{entry.start} ~ {entry.end}</span>{' '}
        <b translate="no">{entry.label}</b>
        {admin && <button type="button" className="btns sb" aria-label={`${entry.label} 고치기`}
          disabled={org.busy} onClick={() => edit(entry)}>고치기</button>}
      </li>)}
    </ul>}
    {add && mobile && <form className="row" style={{gap:"10px",marginTop:"6px",fontSize:"13.5px",fontWeight:600}} onSubmit={submit} data-u9-crowd-add aria-label={editing ? '혼잡 시간 고치기' : '혼잡 시간 추가'}>
      <Pick style={{ width: 86 }} label="요일" value={add.day} items={DAYS.map(([value, label]) => ({ value, label }))}
        onChange={(value) => ed('day').onChange({ target: { value } })} />
      <Pick style={{ width: 96 }} label="시작" value={add.start} items={timeItems(add.start)} attrs={{ 'data-crowd-time': 'start' }}
        onChange={(value) => ed('start').onChange({ target: { value } })} />
      <Pick style={{ width: 96 }} label="끝" value={add.end} items={timeItems(add.end)} attrs={{ 'data-crowd-time': 'end' }}
        onChange={(value) => ed('end').onChange({ target: { value } })} />
      <input className="inp" style={{height:"40px",width:"200px"}} maxLength={32} placeholder="이름(예: 점심)" aria-label="이름" {...ed('label')} />
      <button type="submit" className="btnp sb" disabled={org.busy}>{editing ? '저장' : '넣기'}</button><button type="button" className="btns sb" onClick={() => { setAdd(null); setEditing(null); setAddWhy(''); }}>취소</button>
      {editing && <button type="button" className="btns sb" disabled={org.busy} aria-label={`${editing.label} 지우기`} onClick={() => void remove(editing)}>지우기</button>}
      {addWhy && <span role="alert" style={{color:"#ff4d4f"}}>{addWhy}</span>}</form>}
    <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"10px"}} role={why || org.err ? 'alert' : undefined} data-why>{why || org.err || (list ? '이 시간에는 임무를 만들 때 그 구역을 피하도록 알려 줍니다.' : org.v ? '혼잡 시간을 저장하는 서버 기능이 아직 없습니다.' : '')}</p></div>
  {add && !mobile && <>
    <div className="scrim" onClick={close} />
    <form className="g modal" style={{width:"560px"}} role="dialog" aria-modal="true" aria-label={editing ? '혼잡 시간 고치기' : '혼잡 시간 추가'} onSubmit={submit}
      onKeyDown={(e) => { if (e.key === 'Escape') close(); }} noValidate data-u9-crowd-add>
      <div className="row" style={{justifyContent:"space-between"}}><span className="ttl">{editing ? '혼잡 시간 고치기' : '혼잡 시간 추가'}</span></div>
      <div style={{display:"flex",flexDirection:"column",gap:"16px",marginTop:"22px"}}>
        <div><div className="lab">요일</div><div className="seg2" role="radiogroup" aria-label="요일" style={{display:"inline-flex"}}>{DAYS.map(([value, label]) =>
          <span key={value} role="radio" tabIndex={0} aria-checked={add.day === value} className={add.day === value ? 'on' : ''}
            onClick={() => ed('day').onChange({ target: { value } })} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ed('day').onChange({ target: { value } }); } }}>{label}</span>)}</div></div>
        <div className="row" style={{gap:"12px"}}>
          <div style={{flex:1}}><div className="lab">시작</div><Pick style={{ width: '100%' }} label="시작" value={add.start} items={timeItems(add.start)} attrs={{ 'data-crowd-time': 'start' }}
            onChange={(value) => ed('start').onChange({ target: { value } })} /></div>
          <div style={{flex:1}}><div className="lab">끝</div><Pick style={{ width: '100%' }} label="끝" value={add.end} items={timeItems(add.end)} attrs={{ 'data-crowd-time': 'end' }}
            onChange={(value) => ed('end').onChange({ target: { value } })} /></div></div>
        <label><div className="lab">이름</div><div className="inp"><input maxLength={32} placeholder="예: 점심 이동" aria-label="이름" autoComplete="off" autoFocus {...ed('label')} /></div></label></div>
      {addWhy || org.err ? <p role="alert" style={{fontSize:"13px",color:"#b8361f",fontWeight:700,marginTop:"14px"}}>{addWhy || org.err}</p>
        : <p style={{fontSize:"13px",color:"#5e6662",fontWeight:600,marginTop:"14px",lineHeight:1.6}}>자정을 넘는 시간은 두 줄로 나눠 넣으세요. 이 시간에는 임무를 만들 때 그 구역을 피하도록 알려 줍니다.</p>}
      <div style={{display:"flex",gap:"10px",marginTop:"22px"}}>
        {editing && <button type="button" className="mbtn sec" style={{flex:1}} disabled={org.busy} aria-label={`${editing.label} 지우기`} onClick={() => void remove(editing)}>지우기</button>}
        <button type="button" className="mbtn sec" style={{flex:1}} onClick={close}>취소</button>
        <button type="submit" className="btnp mbtn" style={{flex:1}} disabled={org.busy}>{editing ? '저장' : '넣기'}</button></div></form></>}
  <div className="pane" style={{left:"368px",top:"804px",width:"880px",height:grow(252)}}>
    <div className="ph"><span className="ttl">중복 점검 기준</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <div className="row" style={{gap:"24px"}}>
      <div className="step" aria-disabled={!admin || dup == null || undefined}>{dup == null ? <span>−</span> : <button type="button" aria-label="30 분 줄이기" disabled={!admin || dup <= 30 || org.busy} onClick={() => step(-30)} data-u9-dup-down>−</button>}
        <b style={{fontSize:"15px"}} data-u9-dup data-dup>{dup != null ? durText(dup) : ''}</b>
        {dup == null ? <span>+</span> : <button type="button" aria-label="30 분 늘리기" disabled={!admin || dup >= 1440 || org.busy} onClick={() => step(30)} data-u9-dup-up>+</button>}</div>
      <div style={{fontSize:"14.5px",fontWeight:700}}>기준 시간은 저장됩니다. 중복 점검 알림에는 아직 적용되지 않습니다.
        <div className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"6px"}} data-why>{dup != null ? (admin ? '30 분 ~ 24 시간 · 30 분씩 바꿉니다. 기본 4 시간.' : ONLY_ADMIN) : '기준 시간을 저장하는 서버 기능이 아직 없습니다(시안 기본 4 시간).'}</div></div></div></div>
  <div className="pane" style={{left:"1272px",top:"804px",width:"624px",height:grow(252)}}>
    <div className="ph"><span className="ttl">바꾼 기록</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    {!admin ? <Why>{ONLY_ADMIN}</Why> : audit.err ? <Why alert>{audit.err}</Why> : changes?.length
      ? changes.map((entry) => <div key={entry.id} className="rw" data-crowd-audit>
        <span>{'busy_hours' in entry.data ? '혼잡 시간' : '중복 점검 기준'}</span><time dateTime={entry.at}>{when(entry.at, true)}</time>
      </div>) : null}</div>
  </div>;
}

/** 설정 > 시스템: 서버가 실제로 주는 값만. 서버 주소 · 응답은 「현장 연결」 의 서버 칸에 있어 여기 다시 적지 않는다(R-01).
 *  노트북 연결 프로그램 = GET /robot-installer/info (판 · 만든 날 · 크기 · 받기). 「서버 값이 아직 없습니다」 빈 칸 대신(팀장 11/29 05:24 「설정에서 기능 안 되는 곳 모두」) */
export function System({ cancel, toNetwork }: { cancel?: AbortSignal; toNetwork: () => void }) {
  const { items, fail } = useInstallers(cancel), os = myOs();
  const rows = [...(items ?? [])].sort((a, b) => Number(b.platform === os) - Number(a.platform === os));
  return <>
  <div className="hd"><span className="ttl">시스템</span>
    <p>로봇에 붙이는 노트북 연결 프로그램의 판입니다.</p></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"1528px",height:"330px"}} aria-label="노트북 연결 프로그램" data-u9-system>
    <div className="ph"><span className="ttl">노트북 연결 프로그램</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}>
      <button type="button" className="btns sb" onClick={toNetwork} data-u9-to-network>서버 주소 · 응답 보기</button></span></div>
    {fail ? <Why alert>{fail}</Why> : !items ? <Why>설치 파일을 확인하는 중</Why>
      : rows.map((item) => <div key={item.platform} className="rw" style={{minHeight:"72px"}} data-os={item.platform}>
        <div style={{flex:1,fontSize:"15px",fontWeight:800}}>{OS_NAME[item.platform]}{item.platform === os ? ' (이 기기)' : ''}
          <small className="mu2" style={{display:"block",fontSize:"13px",fontWeight:600,marginTop:"4px"}} data-why={!item.available || undefined}>{item.available
            ? `판 ${item.version} · ${md(item.built_at)} 만듦 · ${(item.size / 1048576).toFixed(1)} MB`
            : MAKING.has(item.reason) ? '만드는 중 · 잠시 뒤 다시' : WHY[item.reason] ?? '아직 받을 수 없습니다.'}</small></div>
        {item.available && <a className="btns sb" href={`/api/v1/robot-installer/${item.platform}`} download={item.filename}>받기</a>}
      </div>)}
  </div></>;
}
