// 채용 데모 화면 조각 (데모 서버에서만 그린다).
// - 로그인 화면 「데모 시작」: 데모 게이트웨이가 index.html 에 넣는 <meta name="fh-demo"> 가 있을 때만. 운영 빌드 · 운영 주소에는 이 표지가 없어 요청도 그림도 없다.
// - 띠 · 가이드 · 기록 샘플 줄: 서버 세션 features.demo 가 true 일 때만 (운영 서버는 이 칸을 싣지 않는다).
// 모양은 운영 앱의 띠(.u6 .band) · 단추(.btn) · 색 변수를 그대로 쓴다.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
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
    {/* 폰 (844 × 390 카드) 은 로그인 단추와 같은 .prim 한 줄만: 설명 글까지 넣으면 카드가 화면 높이를 넘는다 */}
    <button type="button" className={phone ? 'prim' : 'btn pri'} disabled={busy} onClick={go}>{busy ? '여는 중' : '데모 시작'}</button>
    {!phone && <p>계정 없이 공용 데모 계정으로 들어갑니다. 시뮬 로봇만 있고 실제 로봇에는 연결하지 않습니다. <a href={VIDEO}>영상으로 보기</a></p>}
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
 *  PC 는 무대(.proto) 안 머리줄 바로 아래, 폰은 화면 아래에 붙는다. 말풍선은 무대 배율 밖(body)에 그린다 */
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
      <span data-demo-reset>{at ? `이 체험은 ${at} 에 처음 상태로 돌아갑니다` : '처음 들어온 뒤 30 분이 지나면 처음 상태로 돌아갑니다'}</span>
      {hash.startsWith('#/history') && <b className="fh-demo-sample" data-demo-sample>이 기록은 샘플입니다</b>}
      <a href={VIDEO} data-demo-video>영상으로 보기</a>
    </div>
    {open && createPortal(<Guide steps={phone ? PHONE_STEPS : STEPS} close={() => setOpen(false)} />, document.body)}
  </>;
}

export const GUIDE_SEEN = 'fh-demo.guide';
type Step = { hash: string; sel: string[]; text: string };
/** 설계안 6 절 초안을 실제 화면 요소에 맞춘 단계. sel 은 앞에서부터 처음 보이는 요소를 가리킨다 */
export const STEPS: Step[] = [
  { hash: '#/control', sel: ['.proto .wall[aria-label="로봇 타일"]', '[data-sum]'],
    text: '여러 대를 한 화면에서 봅니다. 배터리 · 상태 · 임무를 비교해 보세요. 다른 방문자의 로봇도 함께 보입니다.' },
  { hash: '#/control', sel: ['.proto .tile.sim'],
    text: '시뮬 로봇 타일입니다. 타일을 누르면 로봇 탭에서 그 로봇을 자세히 봅니다.' },
  { hash: '#/fleet', sel: ['[data-u4-metrics]', '.views[aria-label="로봇 보기"]'],
    text: '센서 흐름과 지도 · 라이다입니다. 시뮬 로봇은 카메라 영상을 보내지 않아 라이다만 보입니다.' },
  { hash: '#/fleet', sel: ['[data-u4-drive]'],
    text: '「조종 시작」 으로 조종권을 받고 W · S · A · D 로 움직여 봅니다. 정지 (Space) 는 언제나 먼저입니다. 다 쓰면 「조종 끝내기」 를 누릅니다.' },
  { hash: '#/missions', sel: ['.pane.tl[aria-label="오늘 일정"]', '[data-schedule-add]'],
    text: '임무 탭의 오늘 일정입니다. 빈 시간에 임무를 넣습니다.' },
  { hash: '#/missions', sel: ['[data-day-rehearse-open]'],
    text: '「하루 모의 실행」 으로 맡기기 전에 하루를 미리 돌려 봅니다. 모의 실행 중에는 실제 로봇이 움직이지 않습니다.' },
  { hash: '#/history', sel: ['[data-open-report]', '[data-open-run-report]', '.u8-rows'],
    text: '지난 모의 실행 보고서에서 걸린 곳과 까닭을 봅니다.' },
  { hash: '#/history', sel: ['[data-demo-sample]'],
    text: '이 기록은 샘플입니다. 띠에 적힌 시각에 이 체험은 처음 상태로 돌아갑니다. 처음부터 보려면 가이드를 다시 누르세요.' },
];

/** 폰 (조종 · 스캔 · 기록 범위) 은 폰 화면의 요소를 가리키는 따로 된 단계 */
export const PHONE_STEPS: Step[] = [
  { hash: '#/home', sel: ['[data-p4-cell="fleet"]'],
    text: '로봇 칸에서 맡은 로봇을 봅니다. 「데모」 · 「시뮬」 표시가 붙은 로봇은 모두 모의 기체입니다.' },
  { hash: '#/fleet', sel: ['[data-p4-drive]'],
    text: '「조종」 을 누르면 출발 전 점검이 열리고, 「조종 시작」 으로 조종권을 받아 스틱으로 움직입니다. 정지는 언제나 먼저입니다.' },
  { hash: '#/history', sel: ['[data-tile]'],
    text: '기록에서 지난 사건을 봅니다.' },
  { hash: '#/history', sel: ['[data-demo-sample]'],
    text: '이 기록은 샘플입니다. 띠에 적힌 시각에 이 체험은 처음 상태로 돌아갑니다. 처음부터 보려면 가이드를 다시 누르세요.' },
];

const visible = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
const find = (sel: string[]) => { for (const s of sel) { const e = [...document.querySelectorAll(s)].find(visible); if (e) return e; } return null; };

function Guide({ steps, close }: { steps: Step[]; close: () => void }) {
  const [i, setI] = useState(() => Number(sessionStorage.getItem(GUIDE_SEEN + '.step')) || 0);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const step = steps[Math.min(i, steps.length - 1)];
  useEffect(() => { sessionStorage.setItem(GUIDE_SEEN + '.step', String(i)); if (!location.hash.startsWith(step.hash)) location.hash = step.hash; }, [i, step.hash]);
  useLayoutEffect(() => {
    let alive = true;
    const place = () => { if (!alive) return; const e = find(step.sel); if (e) { const r = e.getBoundingClientRect(); setBox({ x: r.left, y: r.top, w: r.width, h: r.height }); } else setBox(null); };
    place();
    const t = setInterval(place, 400);
    addEventListener('resize', place);
    return () => { alive = false; clearInterval(t); removeEventListener('resize', place); };
  }, [step]);
  // 말풍선은 가리킨 요소 아래 (모자라면 위), 화면 밖으로 나가지 않게 자른다
  const W = Math.min(340, innerWidth - 24), H = 170;
  const left = box ? Math.max(12, Math.min(box.x, innerWidth - W - 12)) : (innerWidth - W) / 2;
  const below = box ? box.y + box.h + 12 : innerHeight / 2 - H / 2;
  const top = box && below + H > innerHeight - 12 ? Math.max(12, box.y - H - 12) : Math.min(below, innerHeight - H - 12);
  const light = document.querySelector('.proto.light, .fh.light') ? ' light' : '';
  return <div className={`fh${light}`} style={{ display: 'contents' }}>
    {box && <div className="fh-demo-ring" aria-hidden style={{ left: box.x - 4, top: box.y - 4, width: box.w + 8, height: box.h + 8 }} />}
    <div className="fh-demo-tip" role="dialog" aria-label="데모 가이드" data-demo-tip={i + 1} style={{ left, top, width: W }}>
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
