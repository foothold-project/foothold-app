import { Fragment, useEffect, useRef, useState, type CSSProperties, type DependencyList, type FormEvent, type ReactNode } from 'react';
import type { BusyHour, Event as FhEvent, OrgSettingsPatch } from '../../../contracts/ts';
import { ApiFail, api, notBuilt, type OrgNet, type SiteNetwork } from '../api';
import type { AppDownload, SystemInfo } from '../../../contracts/ts';
import { durText } from '../orgbusy';
import { stageGrow } from '../stage';
import { Pick } from './u4/pick';
import { rt, useRt } from '../rt';
import { linkCuts } from '../linklog';
import { qrGraphic } from './u2/wifi-step';
import { Pager, perWith } from './pageturn';
import { pcInstall, usePcInstall, type PcInstall } from '../pcinstall';
import { en, useLang } from '../lang';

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
/** 잠깐 뒤 다시 받으면 되는 실패: 서버 바쁨 · 혼잡(503 SERVER_BUSY 등) · 응답 늦음 · 연결 끊김. 권한 · 없는 경로는 다시 받지 않음 */
export const transient = (e: unknown) => e instanceof ApiFail && (e.status === 503 || e.status === 502 || e.status === 504 || e.code === 'TIMEOUT' || e.code === 'NETWORK');
/** 다시 받는 간격(ms): 1 · 2 · 4 · 8 · 10 s 뒤, 그 뒤 10 s 마다(rt.ts 503 다시 붙기와 같은 간격) */
export const RELOAD_MS = [1000, 2000, 4000, 8000, 10000];
export function useLoad<T>(get: () => Promise<T>, deps: DependencyList) {
  const [st, set] = useState<{ v?: T; err?: string }>({});
  useEffect(() => {
    // 서버가 바빠 못 받으면 안내를 띄운 채 저절로 다시 받고, 받으면 안내를 지운다(FIX-LIST 납품 25 · S10: 공개판 사용자 표가
    // 「서버가 바쁩니다. 잠시 뒤 다시 시도하세요.」 로 0 행에 머묾 · 다시 받는 길이 없어 서버가 풀린 뒤에도 안내가 남음)
    let live = true, k = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => get().then((v) => live && set({ v }), (e) => {
      if (!live) return;
      set((p) => ({ v: p.v, err: (e as ApiFail).message ?? String(e) }));
      if (transient(e)) timer = setTimeout(load, RELOAD_MS[Math.min(k++, RELOAD_MS.length - 1)]);
    });
    void load();
    return () => { live = false; clearTimeout(timer); };
  }, deps);   // eslint-disable-line react-hooks/exhaustive-deps
  return st;
}
/** 바꾼 기록 칸: 받는 동안 · 받은 기록에 바꾼 일이 없을 때 한 줄(빈 칸 금지 · 팀장 12/03 07:25 그림 176 · 178) */
export const LOG_LOADING = '바꾼 기록을 받는 중입니다.';
export const CROWD_LOG_ZERO = '혼잡 시간이나 중복 점검 기준을 바꾸면 누가 언제 바꿨는지 여기 남습니다.';
/** 계정 기록(ACCOUNT)을 새것부터 쪽마다 넘기며 match 인 것만 want 개까지(서버에 사건 이름 거르기가 없음 · 로그인 · 토큰 갱신이 수천 건이라 첫 100 건에는 바꾼 기록이 없곤 함 · 팀장 12/03 07:25 그림 176 · 178). 끝 · pages 쪽에서 멈춤 */
/** 계정 사건 중 codes 만 서버에서 걸러 받음(GET /events code= 여럿 · 최대 10). 로그인 · 토큰 갱신 수천 건을 쪽마다 넘기다 「받는 중」 에 오래 멈췄음(mai 08:36) */
export async function accountEvents(codes: readonly string[], match: (e: FhEvent) => boolean, want: number, cancel?: AbortSignal, pages = 40): Promise<FhEvent[]> {
  const out: FhEvent[] = [];
  let cursor: string | null | undefined;
  for (let i = 0; i < pages && out.length < want; i++) {
    const q = new URLSearchParams({ category: 'ACCOUNT', limit: '100' });
    for (const c of codes.slice(0, 10)) q.append('code', c);
    if (cursor) q.set('cursor', cursor);
    const r = await api.events(q, cancel);
    out.push(...r.items.filter(match));
    cursor = r.next_cursor;
    if (!cursor) break;
  }
  return out.slice(0, want);
}
/** 그 길이 아직 없는 서버(라우트 404 · 501, 예: 운영 3e21ea2f 의 B5 설정 몫) = 값 없음(undefined) · 오류 아님. 다른 실패는 그대로 */
export const orAbsent = <T,>(p: Promise<T>): Promise<T | undefined> => p.catch((e: unknown) => { if (e instanceof ApiFail && notBuilt(e)) return undefined; throw e; });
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
/** 쪽 넘김은 앱 한 가지(pageturn.tsx · 칸 맨 아래 가운데) */
export { Pager };
/** 칸 안 한 줄 안내(서버 기능 없음 까닭 · 오류). 빈 목록 글은 쓰지 않는다(W183) */
export const Why = ({ children, alert }: { children: ReactNode; alert?: boolean }) => <p className="mu2 u9-why" role={alert ? 'alert' : undefined} data-why>{children}</p>;


const NET_MAX = 32, NET_PER = 4;
/** 줄 수 한도 글(NET_MAX 32 와 같은 수 · 영어 사전 열쇠가 화면 글 그대로 있게) */
const NET_FULL = '현장 네트워크는 32 개까지 넣을 수 있습니다.';
const NET_KIND: [SiteNetwork['kind'], string][] = [['WIFI', 'Wi-Fi'], ['LTE', 'LTE'], ['ETHERNET', '유선']];
const NO_PW = '비밀번호를 적지 마세요';
/** 「끊겼을 때」 최근 끊김 한 쪽 줄 수: 칸 352 px 에 셋(줄 72 px · 화면이 길면 그만큼 더) */
const CUT_PER = () => more(3, 72);
const NET_ZERO = '저장된 현장 네트워크 0 개', NET_ZERO_ADMIN = '저장된 현장 네트워크 0 개 · 「네트워크 추가」 로 현장 Wi-Fi · 유선 · LTE 를 넣으세요.', CUT_ZERO = '최근 끊김 0 번';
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
/** 걸린 시간 글: 1 분 05 초 · 40 초 · 6 분 */
export const durSay = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60), r = s % 60; return m ? (r ? `${m} 분 ${two(r)} 초` : `${m} 분`) : `${r} 초`; };
const ic = (d: ReactNode, size = 20) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true">{d}</svg>;
const CHECK = ic(<path d="M20 6 9 17l-5-5" />), XMARK = ic(<><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>), DOT = ic(<circle cx="12" cy="12" r="1" />);
const GRIP = ic(<><circle cx="9" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="18" r="1" /><circle cx="15" cy="18" r="1" /></>, 18);
const NET_IC: Record<SiteNetwork['kind'], ReactNode> = {
  WIFI: ic(<><path d="M12 20h.01" /><path d="M2 8.82a15 15 0 0 1 20 0" /><path d="M5 12.859a10 10 0 0 1 14 0" /><path d="M8.5 16.429a5 5 0 0 1 7 0" /></>),
  LTE: ic(<><rect width="14" height="20" x="5" y="2" rx="2" /><path d="M12 18h.01" /></>),
  ETHERNET: ic(<><rect width="20" height="14" x="2" y="3" rx="2" /><path d="M8 21h8" /><path d="M12 17v4" /></>),
};
const WARN = ic(<><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>);
const ROBOT = ic(<><path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" /></>);
const CLOCK = ic(<><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>, 18);
const SERVER = ic(<><rect width="20" height="8" x="2" y="2" rx="2" ry="2" /><rect width="20" height="8" x="2" y="14" rx="2" ry="2" /><line x1="6" x2="6.01" y1="6" y2="6" /><line x1="6" x2="6.01" y1="18" y2="18" /></>, 22);
type Ck = { s: 'ok' | 'bad' | 'skip'; name: string; small?: string; r?: string; attr?: Record<string, unknown> };
const Check = ({ s, name, small, r, attr }: Ck) => <div className={`b5-ck ${s}`} {...attr}><span className="ico">{s === 'ok' ? CHECK : s === 'bad' ? XMARK : DOT}</span>
  <div>{name}{small && <small>{small}</small>}</div><span className="r">{r}</span></div>;
const Fact = ({ k, name, small, r, attr }: { k: ReactNode; name: string; small?: string; r?: string; attr?: Record<string, unknown> }) =>
  <div className="b5-fact" {...attr}><span className="k">{k}</span><div>{name}{small && <small>{small}</small>}</div>{r && <span className="r">{r}</span>}</div>;
/** 현장 연결(B5 12/02 · 시안 m1a · m1b). 네트워크 목록 = 조직 값 networks(우선순위 순 · 끌어서 순서 = 우선순위 다시 매김).
 *  서버 칸 = 이 화면이 직접 재는 네 줄(이 기기 네트워크 navigator.onLine · 서버 API 오가는 시간 · 실시간 연결 rt.link · 로봇 연결 수).
 *  끊겼을 때 = 실제 끊김 대기 시간(link_loss_wait_s) · 이 기기가 겪은 최근 끊김(linklog.ts). 「로봇 탭 열기」 · 고정 문구는 뺌 */
export function Network({ admin, cancel, mobile = false, online, total }: { admin: boolean; cancel?: AbortSignal; mobile?: boolean; online?: number; total?: number }) {
  useRt();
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
  // 끌어서 순서: 놓은 자리 앞에 끼우고 위에서부터 우선 1, 2, … 로 다시 매겨 목록 전체를 저장(PATCH networks)
  const [drag, setDrag] = useState<number | null>(null), [over, setOver] = useState<number | null>(null);
  const drop = (to: number) => {
    const from = drag; setDrag(null); setOver(null);
    if (!admin || !nets || from == null || from === to) return;
    const list = order.map((x) => x.n), [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    void put(list.map((n, i) => ({ ...n, priority: i + 1 })));
  };
  // 「점검 하기」 = 서버 API(GET /me) 를 PING_N 번 재어 가운데 값 · 걸린 시간 전체(12/02 A4 동그라미 그대로)
  const [check, setCheck] = useState(0), [checking, setChecking] = useState(false);
  const ping = useLoad(async () => {
    setChecking(true);
    const t0 = performance.now();
    try {
      const ms: number[] = [];
      for (let i = 0; i < PING_N; i++) { const t = performance.now(); await api.me(cancel); ms.push(performance.now() - t); }
      return { ms: Math.round(ms.sort((a, b) => a - b)[PING_N >> 1]), at: new Date(), took: performance.now() - t0 };
    } finally { setChecking(false); }
  }, [check]);
  const link = rt.link(), live = link.at === 'open', cut = link.at === 'lost' || link.at === 'denied', net = typeof navigator === 'undefined' || navigator.onLine !== false;
  const cuts = linkCuts(), since = cut && cuts[0]?.end == null ? cuts[0]?.start : undefined;
  // 최근 끊김은 칸 안에서 끝남(팀장 12/03 07:25 그림 175 · 넷째 줄이 칸 밖으로): 칸 높이에 들어가는 줄 수만 · 넘치면 쪽 넘김(다른 설정 칸 Pager 와 같은 꼴 · 스크롤 없음)
  const [cutAt, setCutAt] = useState(0), cutPer = perWith(cuts.length, CUT_PER()), cutPage = Math.min(cutAt, Math.max(0, Math.ceil(cuts.length / cutPer) - 1));
  const down = !!ping.err || cut;
  // 실시간 연결이 끊기거나 다시 붙으면 서버 점검을 새로 함(지난 점검의 「연결됨」 이 끊긴 동안 남지 않게)
  const wasCut = useRef(cut);
  useEffect(() => { if (wasCut.current !== cut) { wasCut.current = cut; setCheck((n) => n + 1); } }, [cut]);
  // 끊긴 동안은 남은 초가 줄어들게 1 초마다 다시 그림
  const [, tick] = useState(0);
  useEffect(() => { if (!cut) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [cut]);
  // 폰 설정(mobile) = 세부 값은 PC 에서만(팀장 12/06 17:4x · Codex VERIFY-MOBILE2): 로봇 연결 끊김 대기 시간은 폰 현장 연결에 보이지 않음. PC 는 그대로
  const wait = mobile ? null : org.v?.link_loss_wait_s;
  const checks: Ck[] = [
    { s: net ? 'ok' : 'bad', name: net ? '이 기기 네트워크 연결됨' : '이 기기 네트워크 끊김', small: '브라우저 기준', attr: { 'data-ck': 'device' } },
    ping.v && !ping.err ? { s: 'ok', name: '서버까지 연결됨', small: `${PING_N} 번 잰 가운데 값`, r: `${ping.v.ms} ms`, attr: { 'data-ck': 'server', 'data-u9-ping': '', role: 'status' } }
      : ping.err ? { s: 'bad', name: '서버까지 연결 안 됨', small: ping.err, attr: { 'data-ck': 'server', 'data-u9-ping': '', role: 'status' } }
        : { s: 'skip', name: '서버까지 연결', small: '점검 중…', attr: { 'data-ck': 'server', 'data-u9-ping': '', role: 'status' } },
    live ? { s: 'ok', name: '실시간 연결', small: '로봇 상태 받는 중 · 끊김 0 번', attr: { 'data-ck': 'live' } }
      : cut ? { s: 'bad', name: '실시간 연결 끊김', small: `로봇 상태를 받지 못함${since ? ` · ${clock(new Date(since))} 부터` : ''}`, attr: { 'data-ck': 'live' } }
        : { s: 'skip', name: '실시간 연결 중', small: '로봇 상태를 기다리는 중', attr: { 'data-ck': 'live' } },
    down || online == null ? { s: 'skip', name: '로봇이 서버에 붙음', small: down ? '서버가 답해야 잴 수 있음' : '', attr: { 'data-ck': 'robots' } }
      : { s: online > 0 ? 'ok' : 'skip', name: '로봇이 서버에 붙음', small: '위쪽 줄 연결 수와 같은 값', r: `${online} / ${total ?? online}`, attr: { 'data-ck': 'robots' } },
  ];
  return <div className={mobile ? 'st-field-view' : undefined}>
  <div className="hd"><span className="ttl">현장 연결</span>
    <p>저장된 현장 네트워크와 서버. 연결 상태는 모든 탭 위쪽 줄에도 늘 보입니다.</p></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"900px",height:"520px"}} aria-label="현장 네트워크 목록">
    <div className="ph"><span className="ttl">현장 네트워크 목록</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}>{nets && <span className="mu2" style={{fontSize:"13px",fontWeight:700}} data-u9-net-nopw>{NO_PW}</span>}<button type="button" className="btnp sb" aria-disabled={!nets || !admin || nets.length >= NET_MAX || undefined} disabled={org.busy} onClick={add} data-u9-net-add><svg className="ic" viewBox="0 0 24 24" style={{width:"17px",height:"17px"}}><path d="M5 12h14" /><path d="M12 5v14" /></svg>네트워크 추가</button></span></div>
    {nets && shown.map(({ n, i }, k) => { const at = pg * NET_PER + k; return <div key={`${n.kind}-${netName(n)}`} className={`b5-net${drag === at ? ' drag' : ''}${over === at && drag !== at ? ' over' : ''}`} data-u9-net={i}
      draggable={admin && !org.busy} onDragStart={(e) => { setDrag(at); e.dataTransfer.effectAllowed = 'move'; }} onDragOver={(e) => { if (drag != null) { e.preventDefault(); setOver(at); } }}
      onDragLeave={() => setOver((o) => (o === at ? null : o))} onDrop={(e) => { e.preventDefault(); drop(at); }} onDragEnd={() => { setDrag(null); setOver(null); }}>
      <span className="gr">{GRIP}</span><span className="av2" style={{width:"40px",height:"40px"}}>{NET_IC[n.kind]}</span>
      <div className="nm">{n.note ? <span translate="no">{n.note}</span> : n.ssid ?? n.apn ? <span translate="no">{netName(n)}</span> : netName(n)}
        <small>{n.note ? (n.ssid ?? n.apn ? <span translate="no">{netName(n)}</span> : netName(n)) : NET_KIND.find((x) => x[0] === n.kind)![1]}</small></div>
      <span className="r" data-u9-net-pri>우선 {n.priority}</span>
      {admin && <span className="act"><button type="button" className="btns sb" disabled={org.busy} onClick={() => open(i)} aria-label={`${netName(n)} 고치기`}>고치기</button>
        <button type="button" className="btns sb" disabled={org.busy} onClick={() => put(nets.filter((_, j) => j !== i))} aria-label={`${netName(n)} 지우기`}>×</button></span>}</div>; })}
    {nets && <Pager n={order.length} per={NET_PER} at={pg} go={setPg} />}
    {form && <form className="row" style={{gap:"10px",marginTop:"10px",fontSize:"13.5px",fontWeight:600,flexWrap:"wrap"}} onSubmit={submit} data-u9-net-form aria-label={form.at == null ? '네트워크 추가' : '네트워크 고치기'} noValidate>
      <Pick style={{ width: 124 }} label="종류" value={form.kind} items={NET_KIND.map(([value, label]) => ({ value, label }))}
        onChange={(value) => ed('kind').onChange({ target: { value } })} />
      {form.kind !== 'ETHERNET' && <input className="inp" style={{height:"40px",width:"220px"}} autoComplete="off" maxLength={form.kind === 'WIFI' ? 32 : 64} aria-label={form.kind === 'WIFI' ? 'Wi-Fi 이름(SSID)' : 'APN'} placeholder={form.kind === 'WIFI' ? 'Wi-Fi 이름(SSID)' : 'APN'} {...ed('name')} />}
      <input className="inp" style={{height:"40px",width:"90px"}} type="number" min={1} max={99} step={1} aria-label="우선순위" {...ed('priority')} />
      <input className="inp" style={{height:"40px",width:"240px"}} autoComplete="off" maxLength={64} aria-label="메모" placeholder="이름(예: 공장 A 동 · 64 자까지)" {...ed('note')} />
      <button type="submit" className="btnp sb" disabled={org.busy}>저장</button><button type="button" className="btns sb" onClick={() => { setForm(null); setFormWhy(''); }}>취소</button>
      {formWhy && <span role="alert" style={{color:"#ff4d4f"}}>{formWhy}</span>}</form>}
    {(!nets || why || org.err) && <Why alert={!!(why || org.err)}>{why || org.err || (nets ? '' : org.v || org.err ? '현장 네트워크를 저장하는 서버 기능이 아직 없습니다.' : '')}</Why>}
    {nets && !admin && <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"10px"}}>{ONLY_ADMIN}</p>}
    {nets && nets.length > 0 && <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"16px",lineHeight:1.6}}>{admin ? '위에 있는 네트워크부터 연결합니다. 끌어서 순서를 바꿀 수 있습니다.' : '위에 있는 네트워크부터 연결합니다.'}</p>}
    {/* 저장된 네트워크 0 개: 빈 칸 대신 개수 · 할 일(팀장 11/30 21:32 빈 칸 규칙 · B5.1) */}
    {nets && nets.length === 0 && !form && <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"4px",lineHeight:1.6}} data-u9-net-zero>{admin ? NET_ZERO_ADMIN : NET_ZERO}</p>}</div>
  <div className="pane" style={{left:"1292px",top:"160px",width:"604px",height:"520px"}} aria-label="서버">
    <div className="ph"><span className="ttl">서버</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}>{down ? <span className="b5-bad" data-u9-server="down">끊김</span> : ping.v ? <span className="okb" data-u9-server="ok">정상</span> : null}</span></div>
    <div className="row" style={{gap:"14px",paddingBottom:"18px"}}><span className="av2" style={{width:"48px",height:"48px"}}>{SERVER}</span>
      <div style={{fontSize:"17px",fontWeight:800}}>{location.host}
        <div className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"3px"}}>{ping.v ? `마지막 점검 ${clock(ping.v.at)} · ${Math.max(1, Math.round(ping.v.took / 1000))} 초 걸림` : ''}</div></div>
      <button type="button" className="btns sb u9-ping-btn" style={{marginLeft:"auto"}} disabled={checking} aria-busy={checking || undefined} onClick={() => setCheck((n) => n + 1)} data-u9-check>
        {checking && <span className="u9-spin" aria-hidden="true" data-spin />}{checking ? '점검 중' : '점검 하기'}</button></div>
    {checks.map((c) => <Check key={String(c.attr?.['data-ck'])} {...c} />)}</div>
  {/* 현장 확인(첫 연결 승인) 칸은 서버 기능이 없어 뺌(R-06 · TABS 11/30) */}
  <div className="pane" style={{left:"368px",top:"704px",width:"1528px",height:grow(352)}} aria-label="끊겼을 때">
    <div className="ph"><span className="ttl">끊겼을 때</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}><Pager n={cuts.length} per={cutPer} at={cutPage} go={setCutAt} /></span></div>
    <div className="b5-cols"><div data-u9-cut={down ? 'now' : 'rule'}>{down ? <>
      <div className="b5-h">지금</div>
      <div className="b5-alert" role="alert"><span className="ico">{WARN}</span><div><b>서버에 연결되지 않습니다</b><small>{net ? '이 기기는 네트워크에 붙어 있고, 서버만 답하지 않습니다' : '이 기기의 네트워크가 끊겼습니다. Wi-Fi 나 유선을 확인하세요'}</small></div>
        <span className="act"><button type="button" className="btnp sb" disabled={checking} onClick={() => setCheck((n) => n + 1)}>다시 점검</button></span></div>
      {wait != null && <Fact k={ROBOT} name={`임무 중 로봇은 ${wait} 초 뒤 그 자리에 멈춥니다`} small={`${since ? `${clock(new Date(since))} 부터 · ` : ''}연결 끊김 대기 시간 ${wait} 초`}
        r={since ? `남은 ${Math.max(0, Math.ceil(wait - (Date.now() - since) / 1000))} 초` : `${wait} 초`} attr={{ 'data-u9-wait': wait }} />}
    </> : <>
      <div className="b5-h">끊기면</div>
      <Fact k={WARN} name="위쪽 가운데에 까닭과 할 일이 뜹니다" small="서버 연결 끊김 · 다시 연결 중" />
      {wait != null && <Fact k={ROBOT} name={`임무 중 로봇은 ${wait} 초 뒤 그 자리에 멈춥니다`} small="설정 · 로봇 · 연결 끊김 대기 시간" r={`${wait} 초`} attr={{ 'data-u9-wait': wait }} />}
    </>}</div>
    <div data-u9-cuts><div className="b5-h">최근 끊김</div>
      {!cuts.length && <Fact k={CLOCK} name={CUT_ZERO} small="이 기기 기준 · 끊기면 시각과 까닭이 여기 쌓입니다" attr={{ 'data-u9-cut-zero': '' }} />}
      {cuts.slice(cutPage * cutPer, cutPage * cutPer + cutPer).map((c) => <Fact key={c.start} k={CLOCK} name={`${c.denied ? '서버 연결 거부' : '서버 답 없음'}${c.why ? ` · ${c.why}` : ''}`} small={when(new Date(c.start).toISOString(), true)}
        r={c.end != null ? durSay(c.end - c.start) : '끊김 중'} attr={{ 'data-u9-cutrow': '' }} />)}</div></div></div>
  </div>;
}

/** 현장 혼잡 시간(u9_8). 혼잡 시간 = 조직 설정 busy_hours(요일 막대 · 06:00 ~ 22:00 · 시간당 87.5 px), 중복 점검 기준 = dup_inspect_min(분 · 30 분씩).
 *  총괄만 고침(PATCH 기존 길 · busy_hours 는 목록 전체). 옛 서버라 값이 없으면 지어내지 않고 비움 · 까닭 한 줄(W183). 바꾼 기록은 서버 값이 없다 */
const DAYS: [BusyHour['day'], string][] = [['mon', '월'], ['tue', '화'], ['wed', '수'], ['thu', '목'], ['fri', '금'], ['sat', '토'], ['sun', '일']];
// 막대 눈금 06:00 ~ 24:00(1400 px). 기본 혼잡 시간의 밤 교대 21:45 ~ 22:30 까지 막대로 보이게 22 시 끝에서 늘림(12/02 A4)
const H0 = 6, H1 = 24, PX_H = 1400 / (H1 - H0);
/** 혼잡 칸 이름 폭 어림(12.5 px 굵은 한글 한 자 ≈ 13 px · 칸 안 여백 8 px 둘) */
export const crowdLabelW = (s: string) => [...s].reduce((n, ch) => n + (/[가-힣]/.test(ch) ? 13 : 7.5), 0) + 16;
/** 칸보다 긴 이름을 쓸 자리(한 요일 · px): 오른쪽 → 왼쪽 → 아래 → 위 가운데 다른 칸 · 먼저 쓴 이름과 겹치지 않는 첫 자리. in = 칸 안에 들어감.
 *  오른쪽만 보면 붙은 칸 위에 이름이 겹쳤다(06:30 아침 교대 · 07:00 출근 집중, 12/21) */
export type CrowdSpot = { at: 'in' | 'right' | 'left' | 'below' | 'above'; x: number };
export function crowdSpots(cells: { l: number; w: number; need: number }[], width = 1400): CrowdSpot[] {
  const used: [string, number, number][] = [], hit = (a: number, b: number, c: number, d: number) => a < d && b > c;
  return cells.map(({ l, w, need }, i) => {
    if (w >= need) return { at: 'in', x: l };
    const free = (a: number) => a >= 0 && a + need <= width && !cells.some((o, k) => k !== i && hit(a, a + need, o.l, o.l + o.w));
    const mid = Math.max(0, Math.min(width - need, l + w / 2 - need / 2));
    const all: [CrowdSpot['at'], number, boolean][] = [['right', l + w + 6, free(l + w + 6)], ['left', l - 6 - need, free(l - 6 - need)], ['below', mid, true], ['above', mid, true]];
    const line = (at: string) => at === 'left' || at === 'right' ? 'row' : at;
    const [at, x] = all.find(([k, a, ok]) => ok && !used.some(([u, c, d]) => u === line(k) && hit(a, a + need, c, d))) ?? all[2];
    used.push([line(at), x, x + need]);
    return { at, x };
  });
}
/** 혼잡 시간 기본 이름(서버 shift.py 정본 busy_hours): 사용자가 넣은 이름이 아니라 영어 판에서 사전으로 바꿈. 다른 이름은 사용자 글이라 translate="no"(FIX-LIST 다듬기 38) */
export const BUSY_DEFAULT = ['아침 교대', '출근 집중', '점심 집중', '저녁 교대'];
const busyLab = (label: string) => BUSY_DEFAULT.includes(label) ? <span>{label}</span> : <span translate="no">{label}</span>;
const hours = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h + m / 60; };
export function Crowd({ admin, cancel, mobile = false }: { admin: boolean; cancel?: AbortSignal; mobile?: boolean }) {
  const org = useOrgSettings(cancel), list = org.v?.busy_hours, dup = org.v?.dup_inspect_min;
  const lang = useLang();
  const [why, setWhy] = useState(''), [add, setAdd] = useState<BusyHour | null>(null), [addWhy, setAddWhy] = useState('');
  const [editing, setEditing] = useState<BusyHour | null>(null), [revision, setRevision] = useState(0);
  const audit = useLoad(
    () => admin ? accountEvents(['ORG_SETTINGS_UPDATED'], (entry) => ('busy_hours' in entry.data || 'dup_inspect_min' in entry.data), 4, cancel) : Promise.resolve(null),
    [admin, revision, cancel],
  );
  const changes = audit.v;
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
      <div className="tl2" style={{width:"1400px"}}>{(() => {
        const cells = (list ?? []).filter((x) => x.day === d).map((x) => {
          const a = Math.max(H0, hours(x.start)), b = Math.min(H1, hours(x.end));
          const shown = lang === 'en' && BUSY_DEFAULT.includes(x.label) ? en(x.label) ?? x.label : x.label;   // 칸 넓이는 보이는 글로 잼
          return { x, l: (a - H0) * PX_H, w: (b - a) * PX_H, need: crowdLabelW(shown) };
        }).filter((c) => c.w > 0), spots = crowdSpots(cells);
        return cells.map(({ x, l, w, need }, i) => {
        const canEdit = admin && hours(x.start) >= H0 && hours(x.end) <= H1;
        // C6(팀장 12/02 14:30 · 12/03 그림 「아…」 「저…」): 칸이 이름보다 좁으면 이름을 칸 밖에 다 씀(줄임표 없음 · 자리는 crowdSpots)
        const { at, x: sx } = spots[i], out = at !== 'in';
        const pos: CSSProperties = at === 'left' ? { right: `${1400 - l + 6}px` } : at === 'right' ? { left: `${l + w + 6}px` }
          : { left: `${sx}px`, width: `${need}px`, justifyContent: 'center', lineHeight: '14px', ...(at === 'below' ? { top: 'calc(100% - 5px)', bottom: 'auto' } : { top: 'auto', bottom: 'calc(100% - 5px)' }) };
        const lab = busyLab(x.label), key = `${x.start}-${x.end}-${x.label}`;
        return <Fragment key={key}><b style={{left:`${l}px`,width:`${w}px`}} title={`${x.start} ~ ${x.end}`} data-crowd-out={out || undefined}>
          {canEdit ? <button className="st-crowd-edit" type="button" aria-label={`${x.label} 고치기`} disabled={org.busy} onClick={() => edit(x)}>{out ? null : lab}</button> : out ? null : lab}</b>
          {out && (canEdit ? <button type="button" className="st-crowd-lab" style={pos} tabIndex={-1} aria-hidden="true" disabled={org.busy} onClick={() => edit(x)} data-crowd-lab={at}>{lab}</button>
            : <span className="st-crowd-lab" style={pos} data-crowd-lab={at}>{lab}</span>)}</Fragment>;
        });
      })()}</div></div>)}
    {scheduleRows.length > 0 && <ul className="st-crowd-rows">
      {scheduleRows.map((entry) => <li className="rw" key={`${entry.day}-${entry.start}-${entry.end}-${entry.label}`} data-busy>
        <span>{DAYS.find(([day]) => day === entry.day)?.[1]}{' '}{entry.start} ~ {entry.end}</span>{' '}
        <b>{busyLab(entry.label)}</b>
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
      <div style={{fontSize:"14.5px",fontWeight:700}}>기준 시간 안에 같은 곳을 다시 점검하면 알림을 남깁니다. 혼잡 시간 안이면 알림에 그 이름을 함께 적습니다.
        <div className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"6px"}} data-why>{dup != null ? (admin ? '30 분 ~ 24 시간 · 30 분씩 바꿉니다. 기본 4 시간.' : ONLY_ADMIN) : '기준 시간을 저장하는 서버 기능이 아직 없습니다(시안 기본 4 시간).'}</div></div></div></div>
  <div className="pane" style={{left:"1272px",top:"804px",width:"624px",height:grow(252)}}>
    <div className="ph"><span className="ttl">바꾼 기록</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    {!admin ? <Why>{ONLY_ADMIN}</Why> : audit.err ? <Why alert>{audit.err}</Why> : changes?.length
      ? changes.map((entry) => <div key={entry.id} className="rw" data-crowd-audit>
        <span>{'busy_hours' in entry.data ? '혼잡 시간' : '중복 점검 기준'}</span><time dateTime={entry.at}>{when(entry.at, true)}</time>
      </div>) : <Why>{changes ? CROWD_LOG_ZERO : LOG_LOADING}</Why>}</div>
  </div>;
}

/** 설정 > 시스템(B5 12/02 · 시안 m5). 앱 내려받기 = 서버 <files_root>/apps/<mobile|pc|agent>/ 의 설치 파일(GET /system/info · 받기 GET /system/apps/<kind>).
 *  모바일 QR = 10 분짜리 링크(POST /system/apps/mobile/link · 폰은 로그인 없이 받음). 이 앱 = 웹 빌드 커밋 · 서버 COMMIT · 앱 판.
 *  실기 로봇 = 로봇 연결 프로그램 hello 의 기종 · 펌웨어 · 판(이 서버가 켜진 뒤 받은 것). 노트북 연결 프로그램 · 서버 주소 보기는 뺌(팀장 16:38) */
const FW_PER = 6;
const DL_IC = ic(<><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" /></>, 17);
const COPY_IC = ic(<><rect width="14" height="14" x="8" y="8" rx="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></>, 17);
const PHONE_IC = ic(<><rect width="14" height="20" x="5" y="2" rx="2" /><path d="M12 18h.01" /></>);
const CHIP = (s: number) => ic(<><rect width="16" height="16" x="4" y="4" rx="2" /><rect width="6" height="6" x="9" y="9" rx="1" /><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2" /></>, s);
const MON = (s: number) => ic(<><rect width="20" height="14" x="2" y="3" rx="2" /><path d="M8 21h8" /><path d="M12 17v4" /></>, s);
const mb = (n: number) => `${(n / 1048576).toFixed(n >= 104857600 ? 0 : 1)} MB`;
/** 시스템 쪽 날짜 = 시안 꼴 MM/DD(12/02) */
const mmdd = (iso: string) => { const d = new Date(iso); return `${two(d.getMonth() + 1)}/${two(d.getDate())}`; };
const appLine = (a?: AppDownload) => (a?.available ? [a.version, a.built_at && mmdd(a.built_at), a.size != null && mb(a.size)].filter(Boolean).join(' · ') : '');
const NO_FILE = '서버에 설치 파일이 아직 없습니다';
/** 「이 PC 에 설치」 줄 아래 까닭 한 줄(지금 브라우저 상태) */
export const PC_INSTALL: Record<PcInstall, string> = {
  ready: '설치 파일 없이 이 브라우저가 지금 웹을 앱 창으로 설치합니다',
  app: '지금 이 창이 설치된 앱입니다',
  done: '설치했습니다. 바탕화면 · 시작 메뉴의 FOOTHOLD 로 여세요',
  none: '이 브라우저가 설치를 주지 않습니다. 이미 설치했거나 Chrome · Edge 가 아닌 경우입니다',
};
/** 서버 답이 계약 꼴(apps 목록)이 아니면 받지 않은 것으로(옛 · 다른 서버) */
const sysShape = (v: SystemInfo | undefined): SystemInfo | undefined => (v && Array.isArray(v.apps) ? { ...v, robots: Array.isArray(v.robots) ? v.robots : [] } : undefined);
export function System({ cancel }: { cancel?: AbortSignal }) {
  const info = useLoad(() => orAbsent(api.systemInfo(cancel)).then(sysShape), []);
  // 서버에 이 몫이 없음(길 없음 · 다른 꼴): 앱 내려받기 · 펌웨어 칸은 숨기고 이 앱 칸은 웹 판 한 줄만(「안 됨」 글 없음 · 조정 12/02 17:55)
  // 읽는 중에는 서버 몫 칸(앱 내려받기 · 서버 판 · 펌웨어)을 그리지 않는다: 값 없는 빈 칸이 떴다가 서버가 이 몫이 없으면 칸째 접혀 틀이 튀었음(점검 M04c · S06)
  const gone = ('v' in info && !info.v) || (!('v' in info) && !info.err);
  const mobile = info.v?.apps.find((a) => a.kind === 'mobile'), pc = info.v?.apps.find((a) => a.kind === 'pc');
  const bundle = info.v?.apps.find((a) => a.kind === 'agent');   // Jetson 로봇 에이전트 묶음(12/04 · 로그인한 사람만 받음, QR 링크 없음)
  const link = useLoad(() => (mobile?.available ? orAbsent(api.appLink('mobile', cancel)) : Promise.resolve(null)), [mobile?.available, mobile?.version]);
  const qr = typeof link.v?.url === 'string' && link.v.url ? qrGraphic(new URL(link.v.url, location.href).href) : null;
  const robots = info.v?.robots ?? [], [pg, setPg] = useState(0), at = Math.min(pg, Math.max(0, Math.ceil(robots.length / FW_PER) - 1));
  const web = import.meta.env.FH_WEB_COMMIT as string | undefined, built = import.meta.env.FH_WEB_BUILT as string | undefined;
  const agent = robots.map((r) => r.agent_version).filter((v): v is string => !!v).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  const pwa = usePcInstall();
  // 설치 한 줄(12/04 16:24 팀장): 누를 때마다 서버가 10 분 · 한 번용 열쇠를 새로 만든다. 알림은 단추 자리(「폰으로 보내기」 와 같은 꼴)
  const [cmd, setCmd] = useState<'idle' | 'busy' | 'ok' | 'err'>('idle');
  const copyInstall = async () => {
    setCmd('busy');
    try {
      const l = await api.agentInstall(cancel);
      const line = `curl -fsSL '${new URL(l.url, location.href).href}' | bash -s -- '${location.origin}'`;
      if (!navigator.clipboard) throw new Error('clipboard');
      await navigator.clipboard.writeText(line);
      setCmd('ok');
    } catch { setCmd('err'); }
    window.setTimeout(() => setCmd('idle'), 6000);
  };
  const none = <span className="mu2" data-none>받기 전</span>;   // 아직 알려 오지 않은 값 = 회색 「받기 전」(팀장 빈 칸 규칙 11/30 21:32 · 「없음」 금지). 값만 translate="no" 로 감싸 「받기 전」 은 영어 판에서 바뀜(FIX-LIST 다듬기 38)
  return <>
  <div className="hd"><span className="ttl">시스템</span><p>이 앱과 로봇의 판, 앱 설치 파일</p></div>
  {!gone && <div className="pane" style={{left:"368px",top:"160px",width:"1000px",height:"440px"}} aria-label="앱 내려받기" data-u9-system>
    <div className="ph"><span className="ttl">앱 내려받기</span></div>
    {info.err && <Why alert>{info.err}</Why>}
    <div className="b5-app" data-app="mobile">
      {qr ? <span className="qr"><svg viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="모바일 앱 내려받기 QR" data-u9-qr><path d={qr.path} fill="#111" /></svg></span>
        : <span className="qr off">{mobile && !mobile.available ? '설치 파일 0 개' : 'QR'}</span>}
      <div className="t"><b>{PHONE_IC}모바일 앱 · Android</b>
        <small>{link.v ? '폰 카메라로 QR 을 찍으면 설치 파일을 받습니다. 조종 · 스캔 · 기록용, 가로 화면 · QR 은 10 분 동안' : '폰 카메라로 QR 을 찍으면 설치 파일을 받습니다. 조종 · 스캔 · 기록용, 가로 화면'}</small>
        <small data-why={!mobile?.available || undefined}>{mobile ? (mobile.available ? appLine(mobile) : NO_FILE) : ''}</small></div>
      <span className="act">{mobile?.available ? <a className="btns sb" href="/api/v1/system/apps/mobile" download={mobile.filename ?? undefined} data-u9-dl="mobile">{DL_IC}APK 받기</a>
        : <button type="button" className="btns sb" disabled>{DL_IC}APK 받기</button>}</span></div>
    <div className="b5-app" data-app="pc">
      <span className="av2 b5-ic">{MON(46)}</span>
      <div className="t"><b>{MON(22)}{pc?.available ? 'PC 앱 · 설치 파일' : 'PC 앱 · 이 PC 에 설치'}</b>
        <small>관제 PC 에 설치하면 브라우저 창 없이 앱 창 하나로 열립니다. 바탕화면 아이콘이 생기고 이 서버로 바로 들어옵니다</small>
        <small data-why={!pc?.available || undefined} data-pc-install={pc?.available ? undefined : pwa}>{pc?.available ? `${pc.filename} · ${appLine(pc)}` : PC_INSTALL[pwa]}</small></div>
      {/* 설치 파일(Windows · Ubuntu)은 앱 완성 뒤(팀장 12/03 12:22). 그 전에는 (가) 「이 PC 에 설치」 = 지금 웹을 앱 창으로(12/02 16:38 · FIX-LIST 다듬기 39) */}
      <span className="act">{pc?.available ? <a className="btnp sb" href="/api/v1/system/apps/pc" download={pc.filename ?? undefined} data-u9-dl="pc">{DL_IC}설치 파일 받기</a>
        : <button type="button" className="btnp sb" disabled={pwa !== 'ready'} onClick={() => void pcInstall()} data-u9-install="pc">{MON(16)}이 PC 에 설치</button>}</span></div>
    {bundle && <div className="b5-app" data-app="agent">
      <span className="av2 b5-ic">{CHIP(46)}</span>
      <div className="t"><b>{CHIP(22)}로봇 에이전트 · Jetson</b>
        <small>{cmd === 'ok' ? '복사했습니다. 10 분 안에 Jetson 터미널에 붙여 넣으세요 (한 번만 쓰임)' : cmd === 'err' ? '복사하지 못했습니다. 다시 누르세요' : 'Go2 EDU Jetson 용. 「설치 명령 복사」 한 줄을 Jetson 터미널에 붙여 넣으면 설치 · 자동 시작까지 합니다'}</small>
        <small data-why={!bundle.available || undefined}>{bundle.available ? <span translate="no">{[appLine(bundle), bundle.sha256 && `sha256 ${bundle.sha256.slice(0, 12)}`].filter(Boolean).join(' · ')}</span> : NO_FILE}</small></div>
      <span className="act"><button type="button" className="btnp sb" disabled={!bundle.available || !bundle.sha256 || cmd === 'busy'} onClick={() => void copyInstall()} data-u9-install="agent" data-done={cmd === 'ok' || undefined}>{COPY_IC}{cmd === 'ok' ? '복사됨 · 10 분' : '설치 명령 복사'}</button>
        {bundle.available ? <a className="btns sb" href="/api/v1/system/apps/agent" download={bundle.filename ?? undefined} data-u9-dl="agent">{DL_IC}묶음 받기</a>
        : <button type="button" className="btns sb" disabled>{DL_IC}묶음 받기</button>}
        {bundle.guide ? <a className="btns sb" href="/api/v1/system/apps/agent/guide" download="INSTALL-KO.md" data-u9-dl="agent-guide">{DL_IC}설치 안내</a>
          : <button type="button" className="btns sb" disabled>{DL_IC}설치 안내</button>}</span></div>}
  </div>}
  <div className="pane" style={{left:gone ? "368px" : "1392px",top:"160px",width:"504px",height:gone ? "auto" : "440px"}} aria-label="이 앱" data-u9-versions>
    <div className="ph"><span className="ttl">이 앱</span></div>
    <div className="rw"><div>관제 앱 (웹) · 이 화면</div><span className="r" style={{marginLeft:"auto",fontSize:"14px"}} data-v="web">{web ? <span translate="no">{[web, built && mmdd(built)].filter(Boolean).join(' · ')}</span> : none}</span></div>
    {!gone && <><div className="rw"><div>서버</div><span className="r" style={{marginLeft:"auto",fontSize:"14px"}} data-v="server">{info.v?.server_version ? <span translate="no">{info.v.server_version.slice(0, 8)}</span> : info.v ? none : ''}</span></div>
    <div className="rw"><div>모바일 앱 최신 판</div><span className="r" style={{marginLeft:"auto",fontSize:"14px"}} data-v="mobile">{mobile?.available ? <span translate="no">{[mobile.version, mobile.built_at && mmdd(mobile.built_at)].filter(Boolean).join(' · ')}</span> : info.v ? none : ''}</span></div>
    <div className="rw"><div>로봇 쪽 FOOTHOLD 최신 판</div><span className="r" style={{marginLeft:"auto",fontSize:"14px"}} data-v="agent">{agent ? <span translate="no">{agent}</span> : info.v ? none : ''}</span></div></>}
  </div>
  {!gone && <div className="pane" style={{left:"368px",top:"624px",width:"1528px",height:grow(432)}} aria-label="실기 로봇 펌웨어" data-u9-fw>
    <div className="ph"><span className="ttl">실기 로봇 펌웨어</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}><Pager n={robots.length} per={FW_PER} at={at} go={setPg} /></span></div>
    {robots.length > 0 && <table className="b5-tbl b5-fw"><thead><tr><th>로봇</th><th>기종</th><th>펌웨어</th><th>로봇 쪽 FOOTHOLD 판</th><th>마지막 확인</th></tr></thead>
      <tbody>{robots.slice(at * FW_PER, at * FW_PER + FW_PER).map((r) => <tr key={r.robot_id} data-fw={r.robot_id}>
        <td><b translate="no">{r.name}</b></td><td className="v mu">{r.robot_model ? <span translate="no">{r.robot_model}</span> : none}</td><td className="v">{r.firmware ? <span translate="no">{r.firmware}</span> : none}</td>
        <td className="v">{r.agent_version ? <span translate="no">{r.agent_version}</span> : none}</td><td className="v mu">{r.seen_at ? when(r.seen_at, true) : none}</td></tr>)}</tbody></table>}
    {info.v && robots.length > 0 && <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"14px"}}>로봇 연결 프로그램이 서버에 붙을 때 알려 주는 값입니다. 서버를 다시 켠 뒤 아직 붙지 않은 로봇은 「받기 전」 으로 보입니다.</p>}
  </div>}</>;
}
