// W90 1130 폰 시안 u2_1 · u2_4 · u2_5 · u14_1 · u2_2 · u2_3 · u13_4 · u13_5 · u3_3: 화면 부품을 바로 그려 시안 DOM · 받은 값만 · 영어 한글 0 · 앱 머리줄 숨김 규칙을 본다.
// 가짜 api(vi.spyOn) · 실기 없음 · jsdom 은 배치를 재지 않아 css 는 글로 본다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiFail } from '../api';
import { PhonePairOffer } from '../screens/phone-offer';
import { PairDone, PairName, PhoneCheck, NO_VALUE } from '../screens/phonepair';
import { NoRobot } from '../screens/norobot';
import { setLang, syncLang } from '../lang';
import type { Robot } from '../fake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
const draw = async (el: JSX.Element) => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); await act(async () => root!.render(el)); };
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const hangul = (el: HTMLElement) => {
  const left: string[] = [], tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) if (/[가-힣]/.test(n.nodeValue!)) left.push(n.nodeValue!);
  el.querySelectorAll('*').forEach((e) => { for (const a of ['aria-label', 'title', 'alt']) { const v = e.getAttribute(a); if (v && /[가-힣]/.test(v)) left.push(`@${a}=${v}`); } });
  return left;
};
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const offer = (networks: unknown[] | Error = []) => {
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue({ offer_id: 'o', code: 'q'.repeat(24), expires_at: inMin(5) });
  vi.spyOn(api, 'pairingOffer').mockResolvedValue({ offer_id: 'o', state: 'WAITING', expires_at: inMin(5), robot_serial: null, pairing_id: null, robot_id: null });
  const s = vi.spyOn(api, 'settings');
  if (networks instanceof Error) s.mockRejectedValue(networks); else s.mockResolvedValue({ networks } as never);
};
const wifi = (ssid: string, priority: number) => ({ kind: 'WIFI', ssid, priority, apn: null, note: '' });

describe('u2_1 폰 QR(시안 값 · 받은 값만)', () => {
  it('Wi-Fi 이름 = 서버 설정의 현장 Wi-Fi(우선순위 순 · 고르개) · 지어낸 이름 없음 · 시안 줄 · 30 cm 그림 · 6 자리 칸 · 정직한 QR 글', async () => {
    offer([wifi('SITE-B', 2), { kind: 'LTE', ssid: null, priority: 0, apn: 'x', note: '' }, wifi('SITE-A', 1)]);
    await draw(<PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />); await settle();
    const s = box.querySelector<HTMLElement>('[data-pair="waiting"]')!;
    expect(s.className).toBe('proto pv u2 u2-offer');
    expect(s.querySelector('.g.dk.top b')!.textContent).toBe('로봇 연결');
    expect(s.querySelector('.g.dk.top button.bk[aria-label="닫기"]')).not.toBeNull();
    expect(s.querySelectorAll('[data-pair-steps] .steps i')).toHaveLength(3);
    expect(s.querySelectorAll('[data-pair-steps] [data-on]')).toHaveLength(1);
    expect(s.querySelector('.field2[data-wifi="named"] .u2-wifi-name')!.textContent).toBe('SITE-A');
    expect([...s.querySelectorAll('.u2-wifi-pick option')].map((o) => o.textContent)).toEqual(['SITE-A', 'SITE-B']);
    expect(s.textContent).not.toContain('FACTORY');
    expect(s.querySelector('.howto .beam span')!.textContent).toBe('약 30 cm');
    expect(s.querySelector('.howto .bot img')!.getAttribute('src')).toMatch(/^\/proto-assets\//);
    expect(s.querySelectorAll('.digits b')).toHaveLength(6);
    expect(s.querySelector('#u2-digits-lab')!.textContent).toBe('로봇이 못 읽으면: 로봇이 말해 주는 6 자리를 여기에');   // W113 · 옛 노트북 글 뺌
    expect(s.textContent).not.toContain('노트북');
    expect(s.querySelector('[data-qr-keep]')!.textContent).toBe('한 번만 쓰는 연결 코드가 담겨 있으니 사진으로 남기지 마세요');
    expect(s.textContent).not.toContain('Wi-Fi 비밀번호');   // 서버 offer QR 에는 비밀번호가 없음(pairing.py · 1회용 코드)
    expect(s.querySelector('.g.u2-qr svg[role="img"][aria-label="로봇 연결 QR"]')).not.toBeNull();
  });
  it('현장 Wi-Fi 가 없거나 못 받으면 빈 상태 글(고르개 없음)', async () => {
    offer([]);
    await draw(<PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />); await settle();
    expect(box.querySelector('.field2[data-wifi="none"]')!.textContent).toBe('등록된 현장 Wi-Fi 없음');
    expect(box.querySelector('.u2-wifi-pick')).toBeNull();
    act(() => root!.unmount()); box.remove();
    offer(new ApiFail(403, 'FORBIDDEN', 'x'));
    await draw(<PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />); await settle();
    expect(box.querySelector('.field2[data-wifi="none"]')!.textContent).toBe('현장 Wi-Fi 이름을 받지 못했습니다');
  });
  it('6 자리 칸: 숫자만 · 여섯째에서 claim 한 번 · 채운 여섯 칸 그대로 · 실패면 칸 아래 까닭 한 줄 · 칸 비우고 첫 칸 초점 (W113 후속)', async () => {
    offer();
    let end: (why: string) => void = () => {};
    const claim = vi.fn((_c: string) => new Promise<string>((r) => { end = r; }));
    await draw(<PhonePairOffer close={() => {}} claim={claim} ready={() => {}} />); await settle();
    const input = box.querySelector<HTMLInputElement>('[data-pair-digits]')!;
    const set = (v: string) => act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); });
    const shown = () => [...box.querySelectorAll('.digits b')].map((b) => b.textContent).join('');
    set('12a3');
    expect(shown()).toBe('123');
    expect(claim).not.toHaveBeenCalled();
    set('482913');
    expect(claim).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenCalledWith('482913');
    expect(shown()).toBe('482913');   // 기다리는 동안 채운 여섯 칸이 보임(시안 s12_phone_code_filled)
    expect(box.querySelector('[data-pair="waiting"]')).not.toBeNull();
    await act(async () => { end('로봇이 말해 주는 새 코드로 다시 하세요.'); await new Promise((r) => setTimeout(r, 5)); });
    expect(box.querySelector('[data-pair-digits-why]')!.textContent).toBe('로봇이 말해 주는 새 코드로 다시 하세요.');
    expect(shown()).toBe('');
    expect(document.activeElement).toBe(input);
    expect(box.querySelector('[data-pair="waiting"]')).not.toBeNull();
  });
  it('u14_1: 30 초 동안 못 읽으면 오른쪽 칸 자리에 시안 .qf(제목 · 세 줄 · 새 QR 받기 · 계속 기다리기), 계속 기다리기 = 다시 안내 칸', async () => {
    vi.useFakeTimers();
    offer();
    await draw(<PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    const qf = box.querySelector<HTMLElement>('.u2-offer > section.qf[data-qr-fail]')!;
    expect(qf.querySelector('h2')!.textContent).toBe('QR 을 30 초 동안 읽지 못했습니다');
    expect(qf.querySelectorAll('li')).toHaveLength(3);
    expect([...qf.querySelectorAll('.ft button')].map((b) => `${b.className}:${b.textContent}`)).toEqual(['b1:새 QR 받기', 'b2:계속 기다리기']);
    expect(box.querySelector('[data-pair-steps-card]')).toBeNull();
    await act(async () => qf.querySelector<HTMLButtonElement>('.b2')!.click());
    expect(box.querySelector('[data-qr-fail]')).toBeNull();
    expect(box.querySelector('[data-pair-steps-card]')).not.toBeNull();
  });
  it('u2_5: 폰이 오프라인 = 한 칸 창 · 세 줄 · 「핫스팟으로 바꾸기」 → 안내 · 「다시 점검」 = 새 QR 요청', async () => {
    const on = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const issue = vi.spyOn(api, 'newPairingOffer').mockRejectedValue(new ApiFail(0, 'NETWORK', 'x'));
    vi.spyOn(api, 'settings').mockRejectedValue(new ApiFail(0, 'NETWORK', 'x'));
    await draw(<PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />); await settle();
    const s = box.querySelector<HTMLElement>('[data-pair="network"]')!;
    expect(s.className).toBe('proto pv u2 u2-offer u25');
    expect([...s.querySelectorAll('[data-chk-row]')].map((r) => r.getAttribute('data-state'))).toEqual(['bad', 'wait', 'wait']);
    const b = s.querySelector<HTMLButtonElement>('button.prim[data-hotspot="show"]')!;
    expect(b.textContent).toBe('핫스팟으로 바꾸기');
    await act(async () => b.click());
    expect(s.querySelector('.sub')!.textContent).toContain('개인용 핫스팟');
    expect(issue).toHaveBeenCalledTimes(1);
    on.mockReturnValue(true);
    await act(async () => s.querySelector<HTMLButtonElement>('button.prim[data-hotspot="again"]')!.click()); await settle();
    expect(issue).toHaveBeenCalledTimes(2);
  });
  it('영어: u2_1 · u14_1 · u2_5 에 한글 0', async () => {
    vi.useFakeTimers();
    const stop = syncLang(document.body); act(() => setLang('en'));
    try {
      offer([wifi('SITE-A', 0)]);
      await draw(<PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />); await settle();
      expect(hangul(box)).toEqual([]);
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(box.querySelector('[data-qr-fail]')).not.toBeNull();
      expect(hangul(box)).toEqual([]);
      act(() => root!.unmount()); box.remove();
      vi.restoreAllMocks();
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      vi.spyOn(api, 'newPairingOffer').mockRejectedValue(new ApiFail(0, 'NETWORK', 'x'));
      vi.spyOn(api, 'settings').mockRejectedValue(new ApiFail(0, 'NETWORK', 'x'));
      await draw(<PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />); await settle();
      expect(box.querySelector('[data-pair="network"]')).not.toBeNull();
      expect(hangul(box)).toEqual([]);
    } finally { act(() => setLang('ko')); stop(); }
  });
});

const R = (p: Partial<Robot> = {}) => ({ id: 'r-a', name: 'K-01', online: false, status: null, battery: null, devices: [], owner: 'o1', ownerName: '이운영', ...p }) as unknown as Robot;

describe('u2_2 · u2_3 · u2_4 (phonepair)', () => {
  it('u2_2 폰 QR 길: 시안 기종 줄 · 세 확인 줄 · 알약 「로봇이 QR 을 읽었습니다」 · 「처음으로」 없음', async () => {
    await draw(<PairName fromOffer serial="B42D-1" expires={inMin(9)} name="Go2-0001" setName={() => {}} busy={false} msg="" submit={(e) => e.preventDefault()} close={() => {}} />);
    const s = box.querySelector<HTMLElement>('[data-pair="name"]')!;
    expect(s.querySelector('.g.pill')!.textContent).toBe('로봇이 QR 을 읽었습니다');
    expect(s.querySelector('.sub')!.textContent).toBe('로봇 몸통 아래 기체번호와 같은지 보세요.');
    expect(s.querySelector('[data-pair-model]')!.textContent).toBe(NO_VALUE);
    expect([...s.querySelectorAll('[data-chk-row]')].map((r) => r.getAttribute('data-chk-row'))).toHaveLength(3);
    expect([...s.querySelectorAll('[data-chk-row]')].every((r) => r.getAttribute('data-state') === 'ok')).toBe(true);
    expect(s.textContent).not.toContain('처음으로');
  });
  it('u2_3: 오른쪽 칸 여섯 줄 · 담당 = 받은 값 · 없는 값은 「서버에 값 없음」 · 단추 위아래', async () => {
    await draw(<PairDone fromOffer name="K-01" again={false} robot={R({ online: true, battery: 0.71 } as Partial<Robot>)} user={{ id: 'o1' } as never} scan={() => {}} toMine={() => {}} close={() => {}} />);
    const s = box.querySelector<HTMLElement>('[data-pair="done"]')!;
    expect(s.querySelector('[data-pair-done] .h')!.textContent).toBe('K-01을 연결했습니다');
    expect([...s.querySelectorAll('[data-done-row]')].map((d) => d.getAttribute('data-done-row'))).toEqual(['site', 'server', 'robot', 'mode', 'battery', 'owner']);
    expect(s.querySelector('[data-done-row="site"]')!.textContent).toContain(NO_VALUE);
    expect(s.querySelector('[data-done-row="owner"]')!.textContent).toContain('이운영');
    const [scan, mine] = [s.querySelector<HTMLElement>('button.scanb')!, s.querySelector<HTMLElement>('button.prim')!];
    expect(parseFloat(scan.style.bottom)).toBeGreaterThan(parseFloat(mine.style.bottom));   // 시안: 지도 스캔 위 · 내 로봇 보기 아래
  });
  it('u2_4 PhoneCheck: PC 점검(readycheck checks)과 같은 판정 · 첫 막힘 제목 · 다시 점검', async () => {
    const again = vi.fn();
    await draw(<PhoneCheck r={R()} server again={again} back={() => {}} />);
    const s = box.querySelector<HTMLElement>('[data-pair="check"]')!;
    expect(s.querySelector('.g.top b')!.textContent).toBe('K-01 순서 점검');
    expect(s.querySelector('[role="alert"]')!.textContent).toBe('에이전트 막힘');
    const rows = [...s.querySelectorAll('[data-chk-row]')].map((r) => `${r.getAttribute('data-chk-row')}:${r.getAttribute('data-state')}`);
    expect(rows).toEqual(['wifi:wait', 'server:ok', 'agent:bad', 'policy:wait', 'body:wait', 'sensors:wait', 'power:wait']);
    await act(async () => s.querySelector<HTMLButtonElement>('button.prim')!.click());
    expect(again).toHaveBeenCalledTimes(1);
  });
  it('영어: u2_2 · u2_3 · u2_4 에 한글 0', async () => {
    const stop = syncLang(document.body); act(() => setLang('en'));
    try {
      await draw(<><PairName fromOffer serial="B42D-1" expires={inMin(9)} name="Go2-0001" setName={() => {}} busy={false} msg="" submit={(e) => e.preventDefault()} close={() => {}} />
        <PairDone fromOffer name="K-01" again={false} robot={R()} user={{ id: 'o1' } as never} scan={() => {}} toMine={() => {}} close={() => {}} />
        <PhoneCheck r={R()} server again={() => {}} back={() => {}} /></>);
      await settle();
      expect(hangul(box).filter((t) => !t.includes('이운영'))).toEqual([]);   // 사람 이름은 서버 값 그대로
    } finally { act(() => setLang('ko')); stop(); }
  });
});

describe('u13_4 · 머리줄 숨김 규칙', () => {
  it('u13_4: 단추 하나(로봇 연결) · 시뮬 단추 · 노트북 글 없음', async () => {
    await draw(<NoRobot role="OPERATOR" light={false} add={() => {}} sim={() => {}} />);
    const s = box.querySelector<HTMLElement>('[data-u13="no-robot"]')!;
    expect([...s.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['로봇 연결']);
    expect(s.textContent).not.toMatch(/시뮬|노트북/);
  });
  it('시안에 머리줄이 없는 폰 화면(u2 · u13_4 · u3_3)은 앱 머리줄을 숨기고, 조종권 요청 창(u13_5)은 위 오른쪽 아이콘을 흐리게 · App.tsx 는 그대로', async () => {
    const css = async (f: string) => (await import(`../screens/${f}.css?raw`)).default as string;
    expect(await css('u2.app')).toContain('.fh.phone:has(.proto.pv.u2)>.fh-head{display:none}');
    expect(await css('u13.app')).toContain('.fh.phone:has(.proto.pv.u134)>.fh-head{display:none}');
    expect(await css('u33.app')).toContain('.fh.phone:has(.proto.pv.u33)>.fh-head{display:none}');
    expect(await css('u135.app')).toContain('.fh.phone:has([data-takeover]) .fh-head[data-u1] :is(.u1-top,.u1-bell){filter:blur(3px);opacity:.55}');
    // @media · @container 묶음은 여러 줄(한 줄 묶음 금지)
    for (const f of ['u2.app', 'u13.app', 'u33.app', 'u135.app', 'phone-offer']) expect(await css(f), f).not.toMatch(/@(media|container)[^{\n]*\{[^\n}]*\{/);
  });
});
