// 채용 데모 화면 조각 (데모 서버에서만 그린다).
// - 로그인 화면 「데모 시작」: 데모 게이트웨이가 index.html 에 넣는 <meta name="fh-demo"> 가 있을 때만. 운영 빌드 · 운영 주소에는 이 표지가 없어 요청도 그림도 없다.
// - 띠 · 가이드 · 기록 샘플 줄: 서버 세션 features.demo 가 true 일 때만 (운영 서버는 이 칸을 싣지 않는다).
// 모양은 운영 앱의 띠(.u6 .band) · 단추(.btn) · 색 변수를 그대로 쓴다.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { demoFeature } from './api';

export const demoMarker = () => typeof document !== 'undefined' && !!document.querySelector('meta[name="fh-demo"]');
const VIDEO = '/video/';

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

/** 데모 띠 · 가이드 · 기록 샘플 줄. features.demo 가 아니면 아무것도 그리지 않는다.
 *  PC 는 무대(.proto) 머리줄 안 탭과 오른쪽 묶음 사이 빈 곳 (화면 배치를 밀지 않는다), 폰은 화면 아래에 붙는다. 말풍선은 무대 배율 밖(body)에 그린다 */
export function DemoChrome({ phone }: { phone: boolean }) {
  const on = useSyncExternalStore(demoFeature.sub, demoFeature.get);
  const at = useResetAt(on), hash = useHash();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (on && !sessionStorage.getItem(GUIDE_SEEN)) { sessionStorage.setItem(GUIDE_SEEN, '1'); setOpen(true); } }, [on]);
  if (!on) return null;
  return <>
    <div className="fh-demo-band" data-demo-band data-phone={phone || undefined} role="note">
      <button type="button" className="btn" data-demo-guide aria-expanded={open} onClick={() => setOpen((o) => !o)}>가이드</button>
      <b>모의 기체 · 실제 로봇 미연결</b>
      <span data-demo-reset>{at ? `${at} 에 처음 상태로` : '30 분 뒤 처음 상태로'}</span>
      {hash.startsWith('#/history') && <b className="fh-demo-sample" data-demo-sample>이 기록은 샘플입니다</b>}
      <a href={VIDEO} data-demo-video>영상으로 보기</a>
    </div>
    {open && createPortal(<Guide steps={phone ? PHONE_STEPS : STEPS} close={() => setOpen(false)} />, document.body)}
  </>;
}

export const GUIDE_SEEN = 'fh-demo.guide';
type Step = { hash: string; sel: string[]; text: string; keep?: string; inside?: boolean };
/** 말풍선은 머리줄과 가리킨 요소를 덮지 않는다. keep: 함께 비킬 요소. inside: 가리킨 요소가 화면을 거의 다 차지해 그 안의 빈 곳 (keep 밖) 에 놓는다.
 *  설계안 6 절 초안을 실제 화면 요소에 맞춘 단계. sel 은 앞에서부터 처음 보이는 요소를 가리킨다 */
export const STEPS: Step[] = [
  { hash: '#/control', sel: ['.proto .wall[aria-label="로봇 타일"]', '[data-sum]'], keep: '.proto .tile', inside: true,
    text: '여러 대를 한 화면에서 봅니다. 배터리 · 상태 · 임무를 비교해 보세요. 다른 방문자의 로봇도 함께 보입니다.' },
  { hash: '#/control', sel: ['.proto .tile.sim'], keep: '.proto .tile',
    text: '시뮬 로봇 타일입니다. 타일을 누르면 로봇 탭에서 그 로봇을 자세히 봅니다.' },
  { hash: '#/fleet', sel: ['[data-u4-metrics]', '.views[aria-label="로봇 보기"]'],
    text: '센서 흐름과 지도 · 라이다입니다. 카메라 화면은 시뮬 로봇이 모의 공장에서 보는 장면입니다.' },
  { hash: '#/fleet', sel: ['[data-u4-drive]'], keep: '.joybig',
    text: '「조종 시작」 으로 조종권을 받고 걸어 보세요. W · S 는 앞뒤, A · D 는 돌기, 정지는 Space 이고 언제나 먼저입니다. 다 쓰면 「조종 끝내기」 로 놓습니다.' },
  { hash: '#/missions', sel: ['.pane.tl[aria-label="오늘 일정"]', '[data-schedule-add]'],
    text: '임무 탭의 오늘 일정입니다. 빈 시간에 임무를 넣습니다.' },
  { hash: '#/missions', sel: ['[data-day-rehearse-open]'], keep: '.pane.tl, .pane.u6-schedule-side',
    text: '「하루 모의 실행」 으로 맡기기 전에 하루를 미리 돌려 봅니다. 모의 실행 중에는 실제 로봇이 움직이지 않습니다.' },
  { hash: '#/history', sel: ['[data-open-report]', '[data-open-run-report]', '.u8-rows'], keep: '[data-open-run-report], .u8-rows > *',
    text: '지난 모의 실행 보고서에서 걸린 곳과 까닭을 봅니다.' },
  { hash: '#/history', sel: ['[data-demo-sample]'],
    text: '이 기록은 샘플입니다. 띠에 적힌 시각에 이 체험은 처음 상태로 돌아갑니다. 처음부터 보려면 가이드를 다시 누르세요.' },
];

/** 폰 (조종 · 스캔 · 기록 범위) 은 폰 화면의 요소를 가리키는 따로 된 단계 */
export const PHONE_STEPS: Step[] = [
  { hash: '#/home', sel: ['[data-p4-cell="fleet"]'],
    text: '로봇 칸에서 맡은 로봇을 봅니다. 「데모」 · 「시뮬」 표시가 붙은 로봇은 모두 모의 기체입니다.' },
  { hash: '#/fleet', sel: ['[data-p4-drive]'],
    text: '「조종」 을 누르면 출발 전 점검을 거쳐 조종 화면이 열립니다. 거기서 「조종」 을 누른 뒤 왼쪽 스틱으로 걷고 오른쪽 스틱으로 돕니다. 정지는 언제나 먼저입니다.' },
  { hash: '#/history', sel: ['[data-tile]'], keep: '[data-tile]',
    text: '기록에서 지난 사건을 봅니다.' },
  { hash: '#/history', sel: ['[data-demo-sample]'],
    text: '이 기록은 샘플입니다. 띠에 적힌 시각에 이 체험은 처음 상태로 돌아갑니다. 처음부터 보려면 가이드를 다시 누르세요.' },
];

const visible = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
const find = (sel: string[]) => { for (const s of sel) { const e = [...document.querySelectorAll(s)].find(visible); if (e) return e; } return null; };

type Box = { x: number; y: number; w: number; h: number };
const rectOf = (e: Element): Box => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
/** 가리킨 요소에 가장 가까운 빈 자리: 머리줄 · 띠 · 가리킨 요소 · keep 요소를 덮지 않는 곳. 없으면 화면 아래 가운데 */
export function spot(box: Box | null, W: number, H: number, keep?: string, inside = false): { left: number; top: number } {
  const last = { left: (innerWidth - W) / 2, top: Math.max(12, box ? innerHeight - H - 12 : (innerHeight - H) / 2) };
  if (!box) return last;
  const hard = [...document.querySelectorAll(['.proto > .bar', '.fh-demo-band[data-phone]', keep].filter(Boolean).join(','))].filter(visible).map(rectOf);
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

function Guide({ steps, close }: { steps: Step[]; close: () => void }) {
  const [i, setI] = useState(() => Number(sessionStorage.getItem(GUIDE_SEEN + '.step')) || 0);
  const [box, setBox] = useState<Box | null>(null);
  const step = steps[Math.min(i, steps.length - 1)];
  useEffect(() => { sessionStorage.setItem(GUIDE_SEEN + '.step', String(i)); if (!location.hash.startsWith(step.hash)) location.hash = step.hash; }, [i, step.hash]);
  useLayoutEffect(() => {
    let alive = true;
    const place = () => { if (!alive) return; const e = find(step.sel); setBox(e ? rectOf(e) : null); };
    place();
    const t = setInterval(place, 400);
    addEventListener('resize', place);
    return () => { alive = false; clearInterval(t); removeEventListener('resize', place); };
  }, [step]);
  // 말풍선 높이는 글 길이에 따라 다르다: 그린 뒤 재서 자리를 다시 고른다
  const tip = useRef<HTMLDivElement>(null), [H, setH] = useState(170);
  useLayoutEffect(() => { const h = tip.current?.offsetHeight; if (h && h !== H) setH(h); });
  const W = Math.min(340, innerWidth - 24);
  const { left, top } = spot(box, W, H, step.keep, step.inside);
  const light = document.querySelector('.proto.light, .fh.light') ? ' light' : '';
  return <div className={`fh${light}`} style={{ display: 'contents' }}>
    {box && <div className="fh-demo-ring" aria-hidden style={{ left: box.x - 4, top: box.y - 4, width: box.w + 8, height: box.h + 8 }} />}
    <div ref={tip} className="fh-demo-tip" role="dialog" aria-label="데모 가이드" data-demo-tip={i + 1} style={{ left, top, width: W }}>
      <span className="mu2">{`${i + 1} / ${steps.length}`}</span>
      <p>{step.text}</p>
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
