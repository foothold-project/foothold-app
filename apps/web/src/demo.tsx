// 채용 데모 화면 조각 (데모 서버에서만 그린다).
// - 로그인 화면 「데모 시작」: 데모 게이트웨이가 index.html 에 넣는 <meta name="fh-demo"> 가 있을 때만. 운영 빌드 · 운영 주소에는 이 표지가 없어 요청도 그림도 없다.
// - 띠 · 가이드 · 기록 탭 안내 줄: 서버 세션 features.demo 가 true 일 때만 (운영 서버는 이 칸을 싣지 않는다).
// 모양은 운영 앱의 띠(.u6 .band) · 단추(.btn) · 색 변수를 그대로 쓴다.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { demoFeature } from './api';
import { rt, useRt } from './rt';

/** 데모 서버에서 막아 둔 일 (서버 demo_mode BLOCKED · 게이트웨이 허용 목록 밖). 단추는 숨기지 않고 회색 잠금 + 이유 한 줄 (팀장 취향) */
export const demoLocked = () => demoFeature.get();
export const DEMO_LOCK = {
  account: '채용 데모에서는 계정 이름 · 비밀번호를 바꿀 수 없습니다',
  users: '채용 데모에서는 사용자 추가 · 고치기를 막아 두었습니다. 이름은 바꾼 사본입니다',
  robot: '채용 데모에서는 로봇 연결 끊기 · 삭제를 막아 두었습니다',
  upload: '채용 데모에서는 파일을 올릴 수 없습니다. 구역 · 금지 구역 · 이름 편집은 됩니다',
  // 지도 스캔: 데모 시뮬 로봇은 이 층에 시뮬이 없어 고를 로봇이 없고, 서버도 slam/start 를 막는다 (H18 에서 눌러 잼)
  scan: '채용 데모에서는 지도 스캔을 할 수 없습니다. 스캔은 실제 로봇이 층을 돌며 만듭니다',
  floor: '채용 데모에서는 지도 스캔과 파일 올리기를 할 수 없습니다. 구역 · 금지 구역 · 이름 편집은 됩니다',
} as const;
export const demoMarker = () => typeof document !== 'undefined' && !!document.querySelector('meta[name="fh-demo"]');
const VIDEO = 'https://foothold-project.vercel.app/hiring-demo#/video';   // 데모 PC 가 꺼져도 열리는 독립 호스팅 (foothold-site)

/** 로그인 화면 「데모 시작」: 공용 데모 계정 세션을 받고 다시 연다 (세션 쿠키는 서버가 건다) */
export function DemoStart({ phone = false }: { phone?: boolean }) {
  const [busy, setBusy] = useState(false), [why, setWhy] = useState('');
  const go = async () => {
    setBusy(true); setWhy('');
    try {
      const r = await fetch('/api/v1/demo/session', { method: 'POST', credentials: 'same-origin' });
      if (r.ok) { sessionStorage.removeItem(GUIDE_SEEN); location.hash = '#/control'; location.reload(); return; }
      setWhy(r.status === 429 ? '데모 시작 요청이 많습니다. 잠시 뒤 다시 눌러 주세요.' : '지금은 데모를 열 수 없습니다. 영상으로 보기를 이용해 주세요.');
    } catch { setWhy('데모 서버에 닿지 못했습니다. 영상으로 보기를 이용해 주세요.'); }
    setBusy(false);
  };
  return <div className="fh-demo-start" data-demo-start>
    <button type="button" className={phone ? 'prim' : 'btn pri'} disabled={busy} onClick={go}>{busy ? '여는 중' : '데모 시작'}</button>
    <p>계정 없이 공용 데모 계정으로 들어갑니다. 시뮬 로봇만 있고 실제 로봇에는 연결하지 않습니다. <a href={VIDEO}>영상으로 보기</a></p>
    {why && <p role="alert">{why}</p>}
  </div>;
}

const two = (n: number) => String(n).padStart(2, '0');
const clock = (iso: string | null | undefined) => { if (!iso) return null; const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : `${two(d.getHours())}:${two(d.getMinutes())}`; };

function useResetAt(on: boolean) {
  const [at, setAt] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const read = () => fetch('/api/v1/demo', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null))
      .then((d: { reset_at?: string | null } | null) => { if (alive) setAt(clock(d?.reset_at)); }).catch(() => {});
    read();
    const t = setInterval(read, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [on]);
  return at;
}

const useHash = () => useSyncExternalStore((f) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, () => location.hash);

/** 데모 띠 · 가이드 · 기록 탭 안내 줄. features.demo 가 아니면 아무것도 그리지 않는다.
 *  PC 는 무대(.proto) 머리줄 안 탭과 오른쪽 묶음 사이 빈 곳 (화면 배치를 밀지 않는다), 폰은 화면 아래에 붙는다. 말풍선은 무대 배율 밖(body)에 그린다 */
export function DemoChrome({ phone }: { phone: boolean }) {
  const on = useSyncExternalStore(demoFeature.sub, demoFeature.get);
  const at = useResetAt(on), hash = useHash(), stopped = useStopped(useBots(on));
  const [open, setOpen] = useState(false);
  useEffect(() => { if (on && !sessionStorage.getItem(GUIDE_SEEN)) { sessionStorage.setItem(GUIDE_SEEN, '1'); setOpen(true); } }, [on]);
  if (!on) return null;
  return <>
    <div className="fh-demo-band" data-demo-band data-phone={phone || undefined} role="note">
      <button type="button" className="btn" data-demo-guide aria-expanded={open} onClick={() => setOpen((o) => !o)}>가이드</button>
      {stopped ? <b data-demo-stopped>{STOPPED}</b> : <><b>모의 기체 · 실제 로봇 미연결</b>
      <span data-demo-reset>{at ? `${at} 에 처음 상태로` : '30 분 뒤 처음 상태로'}</span>
      {hash.startsWith('#/history') && <b className="fh-demo-sample" data-demo-sample>이 기록도 그때 지워집니다</b>}
      <a href={VIDEO} data-demo-video>영상으로 보기</a></>}
    </div>
    {stopped && !phone && <div className="fh-demo-still" role="note">{STOPPED}</div>}
    {open && createPortal(<Guide steps={phone ? PHONE_STEPS : STEPS} at={at} close={() => setOpen(false)} />, document.body)}
  </>;
}

export const GUIDE_SEEN = 'fh-demo.guide';
/** 글에 넣는 지금 값: at = 되돌리는 시각, busy = 조종해 볼 로봇이 임무 중, mine = 지금 조종하는 중, taken = 다른 방문자가 조종하는 중, still = 사람이 누른 정지로 서 있음 (still 은 그 단계가 가리키는 로봇) */
/** crew: 관제 타일에서 센 임무 중 · 나머지 (null = 타일이 아직 없음 → 대수를 말하지 않음, 없음 = 세지 않는 단계) */
type Now = { at: string | null; busy: boolean; mine: boolean; taken?: boolean; still?: boolean; crew?: Crew | null };
/** sel · keep 의 {bot} = 방문자가 조종해 볼 로봇 (시뮬 로봇 3) 의 id. bot: 이 단계는 로봇 탭에서 그 로봇을 고른 채 연다. drive: 임무 중이면 말풍선에 「임무 멈추고 조종하기」 를 둔다 */
/** crew: 이 단계 글의 「임무 중」 이름 · 대수를 그 순간 관제 타일 배지에서 센다 (readCrew · 되돌린 직후 시뮬이 하나씩 뜨는 동안에도 화면과 같은 수) */
type Step = { hash: string; sel: string[]; text: string | ((now: Now) => string); keep?: string; inside?: boolean; bot?: boolean; drive?: boolean; crew?: boolean };
/** 마지막 단계: 되돌리는 시각을 글 안에 넣는다 (머리줄 글은 앱 알림이 뜨는 동안 숨는다) */
const LAST = ({ at }: Now) => `로봇이 하는 임무와 방금 하신 조작이 이 목록에 기록으로 남습니다. 이 체험 환경은 ${at ? `${at} 에` : '30 분마다'} 처음 상태로 돌아가고, 그때 이 기록도 지워집니다. 처음부터 다시 보려면 「가이드」 를 누르세요.`;
const KEYS = 'W · S 는 앞뒤, A · D 는 돌기, 정지는 Space 이고 언제나 먼저입니다.';
/** 데모에서만 저절로 풀린다. 운영도 그렇다고 읽히지 않게 늘 두 문장을 함께 쓴다 (demo_mode.Shared) */
export const STOPPED = '정지 중 · 데모에서는 2 분 뒤 저절로 풀립니다. 운영에서는 사람이 풀 때까지 유지됩니다';
const STILL = '시뮬 로봇 3 은 정지해 있습니다.', STILL_BUSY = `${STILL} 아래 「임무 멈추고 조종하기」 를 누르면 조종권을 받고, 정지를 풀어 걸을 수 있습니다.`;
const STILL_FREE = `${STILL} 「조종 시작」 을 누르면 정지를 풀고 조종할 수 있습니다.`;
const TAKEN = '시뮬 로봇 3 은 지금 다른 방문자가 조종하고 있습니다. 그 방문자가 떠나거나 2 분 동안 입력이 없으면 조종권이 풀립니다. 그동안 왼쪽 목록에서 데모 로봇 1 · 2 를 보거나, 잠시 뒤 「조종 시작」 을 눌러 보세요.';
export const STOP_AND_DRIVE = '임무 멈추고 조종하기';
/** 말풍선은 머리줄과 가리킨 요소를 덮지 않는다. keep: 함께 비킬 요소. inside: 가리킨 요소가 화면을 거의 다 차지해 그 안의 빈 곳 (keep 밖) 에 놓는다.
 *  설계안 6 절 초안을 실제 화면 요소에 맞춘 단계. sel 은 앞에서부터 처음 보이는 요소를 가리킨다 */
export const STEPS: Step[] = [
  { hash: '#/control', sel: ['.proto .wall[aria-label="로봇 타일"]', '[data-sum]'], keep: '.proto .tile', inside: true, crew: true,
    text: ({ still, crew }) => still ? '여러 대를 한 화면에서 봅니다. 지금은 정지한 로봇이 있습니다. 로봇마다 배터리 · 상태를 여기서 볼 수 있습니다. 다른 방문자의 로봇도 함께 보입니다.'
      : crew === null ? '여러 대를 한 화면에서 봅니다. 로봇마다 배터리 · 상태를 여기서 볼 수 있습니다. 다른 방문자의 로봇도 함께 보입니다.'
      : crew && !crew.run.length ? '여러 대를 한 화면에서 봅니다. 지금은 로봇들이 다음 임무를 기다리는 중입니다. 로봇마다 배터리 · 상태를 여기서 볼 수 있습니다. 다른 방문자의 로봇도 함께 보입니다.'
      : `여러 대를 한 화면에서 봅니다. 데모 로봇 1 · 2 는 임무 중인 로봇입니다.${crew?.wait ? ` 나머지 ${crew.wait} 대는 다음 임무를 기다리는 중입니다.` : ''} 임무를 수행하며 움직이는 모습과 배터리 · 상태를 여기서 볼 수 있습니다. 다른 방문자의 로봇도 함께 보입니다.` },
  { hash: '#/control', sel: ['.proto .tile.sim'], keep: '.proto .tile',
    text: '시뮬 로봇 3 은 직접 조종해 볼 수 있는 로봇입니다. 타일을 두 번 누르면 로봇 탭에서 열립니다. 조종은 다음 단계들에서 해 봅니다.' },
  { hash: '#/fleet', sel: ['[data-u4-metrics]', '.views[aria-label="로봇 보기"]'], bot: true,
    text: '센서 흐름과 지도 · 라이다입니다. 카메라 화면은 시뮬 로봇이 모의 공장에서 보는 장면입니다.' },
  { hash: '#/fleet', sel: ['[data-u4-drive]'], keep: '.joybig', bot: true, drive: true,
    text: ({ busy, mine, taken, still }) => (taken ? TAKEN : still && !mine ? (busy ? STILL_BUSY : STILL_FREE) : busy ? `시뮬 로봇 3 은 지금 임무 중입니다. 아래 「${STOP_AND_DRIVE}」 를 누르면 임무를 멈추고 조종권을 받습니다.`
      : mine ? `시뮬 로봇 3 을 조종하고 있습니다. ${KEYS} 다 쓰면 「조종 끝내기」 를 누르고 「임무 이어 하기」 를 고르세요. 로봇이 임무로 돌아갑니다.`
      : `「조종 시작」 으로 조종권을 받고 걸어 보세요. ${KEYS} 다 쓰면 「조종 끝내기」 로 놓습니다.`) },
  { hash: '#/missions', sel: ['.pane.tl[aria-label="오늘 일정"]', '[data-schedule-add]'],
    text: '임무 탭의 오늘 일정입니다. 빈 시간에 임무를 넣습니다.' },
  { hash: '#/missions', sel: ['[data-day-rehearse-open]'], keep: '.pane.tl, .pane.u6-schedule-side',
    text: '「하루 모의 실행」 으로 맡기기 전에 하루를 미리 돌려 봅니다. 모의 실행 중에는 실제 로봇이 움직이지 않습니다.' },
  { hash: '#/history', sel: ['[data-open-report]', '[data-open-run-report]', '.u8-rows'], keep: '[data-open-run-report], .u8-rows > *',
    text: '지난 모의 실행 보고서에서 걸린 곳과 까닭을 봅니다.' },
  { hash: '#/history', sel: ['.u8-rows [data-ev]', '[data-tile]'],
    text: LAST },
];

/** 글의 로봇 이름은 지금 떠 있는 자료에서 채운다 (운영 사본 데모 H16 · mai 12/24 「가」). 글은 공개 데모 이름으로 적어 두고 바꿔 넣는다.
 *  공개 데모 (데모 로봇 1 · 2, 시뮬 로봇 3) 에서는 글이 한 글자도 바뀌지 않는다. 셋 이상이면 「K-02 등 6 대」 처럼 줄인다 */
const BOT = '시뮬 로봇 3', DEMOS = '데모 로봇 1 · 2';
const batchim = (word: string) => {
  const c = word.trim().slice(-1), code = c.charCodeAt(0) - 0xac00;
  return code >= 0 && code < 11172 ? code % 28 !== 0 : /[013678LMNRlmnr]$/.test(c);   // 숫자는 읽는 소리 (영 · 일 · 삼 · 육 · 칠 · 팔)
};
const josa = (word: string, base: string) => (batchim(word) ? ({ 는: '은', 를: '을' } as Record<string, string>)[base] ?? base : ({ 은: '는', 을: '를' } as Record<string, string>)[base] ?? base);
export function groupNames(names: string[]): string {
  if (names.length >= 3) return `${names[0]} 등 ${names.length} 대`;
  const parts = names.map((n) => /^(.*\S) (\d+)$/.exec(n));
  if (names.length === 2 && parts[0] && parts[1] && parts[0][1] === parts[1][1]) return `${parts[0][1]} ${parts[0][2]} · ${parts[1][2]}`;
  return names.join(' · ');
}
export function fillNames(text: string, bot?: string, demos?: string[]): string {
  const put = (from: string, to: string | undefined) => (to ? (t: string) => t.replace(new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: (은|는|을|를))?`, 'g'),
    (_m, j?: string) => (j ? `${to} ${josa(to, j)}` : to)) : (t: string) => t);
  return put(DEMOS, demos?.length ? groupNames(demos) : undefined)(put(BOT, bot)(text));
}

/** 관제 첫 화면의 임무 중 · 그 밖: run = 배지가 임무 중 · 임무 멈춤인 로봇 이름 (머리줄 「임무 중」 수와 같은 셈, 화면 차례), wait = 나머지 대수 */
export type Crew = { run: string[]; wait: number };
export function crewOf(tiles: { name: string; badge: string | null }[]): Crew | null {
  if (!tiles.length) return null;
  const run = tiles.filter((t) => t.badge === 'run' || t.badge === 'paused').map((t) => t.name);
  return { run, wait: tiles.length - run.length };
}
/** 지금 화면에 그려진 관제 타일 (이름 data-t · 배지 data-badge) 을 읽는다. 타일이 아직 없으면 null */
export const readCrew = (root: ParentNode = document) => crewOf([...root.querySelectorAll<HTMLElement>('.proto .tile[data-t]')].map((e) => ({ name: e.dataset.t ?? '', badge: e.querySelector<HTMLElement>('[data-badge]')?.dataset.badge ?? null })));

/** 폰 (조종 · 스캔 · 기록 범위) 은 폰 화면의 요소를 가리키는 따로 된 단계 */
export const PHONE_STEPS: Step[] = [
  { hash: '#/home', sel: ['[data-p4-cell="fleet"]'],
    text: ({ still }) => `로봇 칸에서 맡은 로봇을 봅니다. ${still ? '지금은 정지한 로봇이 있습니다.' : '데모 로봇 1 · 2 는 임무 중인 로봇이고,'} 시뮬 로봇 3 은 직접 조종해 볼 수 있습니다. 「데모」 · 「시뮬」 표시가 붙은 로봇은 모두 모의 기체입니다.` },
  { hash: '#/fleet', sel: ['[data-p4-bot="{bot}"] [data-p4-drive]', '[data-p4-drive]'], keep: '[data-p4-bot="{bot}"]',
    text: '시뮬 로봇 3 의 「조종」 을 누르면 출발 전 점검을 거쳐 조종 화면이 열립니다. 거기서 「조종」 을 누르고 임무 중이면 「일시정지하고 조종」 을 누른 뒤, 왼쪽 스틱으로 걷고 오른쪽 스틱으로 돕니다. 정지는 언제나 먼저입니다.' },
  { hash: '#/history', sel: ['[data-tile]'], keep: '[data-tile]',
    text: '기록에서 지난 사건을 봅니다.' },
  { hash: '#/history', sel: ['.u8-rows [data-ev]', '[data-tile]'],
    text: LAST },
];

// 크기가 있어도 숨긴 것 (visibility) 은 가리키지 않는다: 알림이 뜬 동안 빈 자리를 가리켰다 (12/21)
const visible = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(e).visibility !== 'hidden'; };
export const find = (sel: string[]) => { for (const s of sel) { const e = [...document.querySelectorAll(s)].find(visible); if (e) return e; } return null; };

type Box = { x: number; y: number; w: number; h: number };
const rectOf = (e: Element): Box => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
/** 가리킨 요소에 가장 가까운 빈 자리: 머리줄 · 띠 · 가운데 알림 창 · 가리킨 요소 · keep 요소를 덮지 않는 곳. 없으면 화면 아래 가운데 */
export function spot(box: Box | null, W: number, H: number, keep?: string, inside = false): { left: number; top: number } {
  const last = { left: (innerWidth - W) / 2, top: Math.max(12, box ? innerHeight - H - 12 : (innerHeight - H) / 2) };
  if (!box) return last;
  const hard = [...document.querySelectorAll(['.proto > .bar', '.fh-demo-band[data-phone]', '[data-handover] > .g', keep].filter(Boolean).join(','))].filter(visible).map(rectOf);
  if (!inside) hard.push(box);
  const G = 12, gap = (a: number, al: number, b: number, bl: number) => Math.max(0, b - (a + al), a - (b + bl));
  let best = last, cost = Infinity;   // 폰 화면의 제목 줄은 60px 위에 있다
  for (let top = document.querySelector('.fh-demo-band[data-phone]') ? 60 : G; top <= innerHeight - H - G; top += 8) for (let left = G; left <= innerWidth - W - G; left += 8) {
    if (hard.some((o) => left < o.x + o.w + G && left + W + G > o.x && top < o.y + o.h + G && top + H + G > o.y)) continue;
    const c = Math.hypot(gap(left, W, box.x, box.w), gap(top, H, box.y, box.h)) * 10 + Math.hypot(left + W / 2 - box.x - box.w / 2, top + H / 2 - box.y - box.h / 2);
    if (c < cost) { cost = c; best = { left, top }; }
  }
  return best;
}

type Bot = { id: string; name?: string; simulation?: boolean; demo?: boolean };
function useBots(on: boolean) {
  const [bots, setBots] = useState<Bot[]>([]);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    fetch('/api/v1/robots', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null))
      .then((d: { items?: Bot[] } | null) => { if (alive && d?.items) setBots(d.items.filter((b) => b.simulation)); }).catch(() => {});
    return () => { alive = false; };
  }, [on]);
  return bots;
}
/** 사람이 누른 정지로 서 있는 로봇이 있는가 (자동 잠금 · 넘어짐은 아니다) */
function useStopped(bots: Bot[]) {
  useRt();
  return bots.some((b) => { const s = rt.get(b.id).state; return s?.latched === true && s.latch_reason === 'USER_STOP'; });
}

function Guide({ steps, at, close }: { steps: Step[]; at: string | null; close: () => void }) {
  const [i, setI] = useState(() => Number(sessionStorage.getItem(GUIDE_SEEN + '.step')) || 0);
  const [box, setBox] = useState<Box | null>(null), [crew, setCrew] = useState<Crew | null>(null);
  const step = steps[Math.min(i, steps.length - 1)], bots = useBots(true);
  // 방문자가 조종해 볼 로봇 = 데모 표시가 없는 시뮬 로봇 (시뮬 로봇 3)
  const mineBots = bots.filter((b) => !b.demo).slice(0, 1), bot = mineBots[0]?.id ?? '';
  const stopped = useStopped(bots), parked = useStopped(mineBots);
  useRt();
  const live = bot ? rt.get(bot) : null, busy = live?.holder?.type === 'RUN', run = live?.state?.run?.run_id;
  const picked = useRef(false), going = useRef(0);   // going: 임무를 멈춘 뒤 앱의 「조종 시작」 이 열리기를 기다리는 끝 시각
  useEffect(() => { picked.current = false; going.current = 0; }, [step]);
  useEffect(() => { sessionStorage.setItem(GUIDE_SEEN + '.step', String(i)); if (!location.hash.startsWith(step.hash)) location.hash = step.hash; }, [i, step.hash]);
  useLayoutEffect(() => {
    let alive = true;
    const place = () => {
      if (!alive) return;
      const card = step.bot && bot && !picked.current ? document.querySelector<HTMLElement>(`[data-robot-row="${bot}"]`) : null;
      if (card) { picked.current = true; if (!card.classList.contains('on')) card.click(); }
      const go = going.current ? document.querySelector<HTMLElement>('[data-u4-drive="take"]') : null;
      if (go && go.getAttribute('aria-disabled') !== 'true') { going.current = 0; go.click(); }
      else if (going.current && Date.now() > going.current) going.current = 0;
      const e = find(step.sel.map((x) => x.replace('{bot}', bot))); setBox(e ? rectOf(e) : null);
      if (step.crew) { const c = readCrew(), k = c ? `${c.run.join(',')}|${c.wait}` : ''; setCrew((o) => ((o ? `${o.run.join(',')}|${o.wait}` : '') === k ? o : c)); }
    };
    place();
    const t = setInterval(place, 400);
    addEventListener('resize', place);
    return () => { alive = false; clearInterval(t); removeEventListener('resize', place); };
  }, [step, bot]);
  // 말풍선 높이는 글 길이에 따라 다르다: 그린 뒤 재서 자리를 다시 고른다
  const tip = useRef<HTMLDivElement>(null), [H, setH] = useState(170);
  useLayoutEffect(() => { const h = tip.current?.offsetHeight; if (h && h !== H) setH(h); });
  const W = Math.min(340, innerWidth - 24);
  const { left, top } = spot(box, W, H, step.keep?.replace('{bot}', bot), step.inside);
  const light = document.querySelector('.proto.light, .fh.light') ? ' light' : '';
  return <div className={`fh${light}`} style={{ display: 'contents' }}>
    {box && <div className="fh-demo-ring" aria-hidden style={{ left: box.x - 4, top: box.y - 4, width: box.w + 8, height: box.h + 8 }} />}
    <div ref={tip} className="fh-demo-tip" role="dialog" aria-label="데모 가이드" data-demo-tip={i + 1} style={{ left, top, width: W }}>
      <span className="mu2">{`${i + 1} / ${steps.length}`}</span>
      <p>{fillNames(typeof step.text === 'function' ? step.text({ at, busy, still: step.drive ? parked : stopped, mine: !!live?.lease, taken: live?.holder?.type === 'USER' && !live.lease, crew: step.crew ? crew : undefined }) : step.text,
        mineBots[0]?.name, step.crew && crew?.run.length ? crew.run : bots.filter((b) => b.demo).map((b) => b.name ?? '').filter(Boolean))}</p>
      {step.drive && busy && run && <div className="fh-demo-tip-row">
        <button type="button" className="btn pri" data-demo-stop-drive onClick={() => { if (rt.pauseRun(bot, run)) going.current = Date.now() + 10_000; }}>{STOP_AND_DRIVE}</button>
      </div>}
      <div className="fh-demo-tip-row">
        <button type="button" className="btn" disabled={i === 0} onClick={() => setI(i - 1)} data-demo-prev>이전</button>
        {i < steps.length - 1
          ? <button type="button" className="btn pri" onClick={() => setI(i + 1)} data-demo-next>다음</button>
          : <button type="button" className="btn pri" onClick={() => { setI(0); close(); }} data-demo-done>끝</button>}
        <button type="button" className="btn" onClick={close} data-demo-close>닫기</button>
      </div>
    </div>
  </div>;
}
