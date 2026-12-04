// 화면 언어(시안 u9_6): 사전으로 그려진 글을 바꿈 · React 가 글을 바꿔도 따라감 · 한국어로 되돌림 · translate="no" 는 그대로 · 이 기기에 기억
// 1 차 범위(머리줄 · 설정): 영어로 고르면 설정 모든 묶음 · 머리줄에 한글이 남지 않음(서버 값 · 이름 빼고)
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { applyLang, en, langPref, setLang, syncLang } from '../lang';
import { App } from '../App';
import { USERS, type Robot } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, stop: (() => void) | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); stop?.(); stop = null; act(() => setLang('ko')); localStorage.clear(); });
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const hangul = (el: Element) => {
  const out: string[] = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (/[가-힣]/.test(n.nodeValue!) && !n.parentElement!.closest('[translate="no"]')) out.push(n.nodeValue!.trim());
  el.querySelectorAll('[aria-label],[title],[placeholder]').forEach((e) => { if (e.closest('[translate="no"]')) return; for (const a of ['aria-label', 'title', 'placeholder']) { const v = e.getAttribute(a); if (v && /[가-힣]/.test(v)) out.push('@' + v); } });
  return out;
};

describe('사전 · 규칙', () => {
  it('LIST 56: 기록 화면 「예행 보고서」 단추 · 사건 줄 묶음 「외 N 건」 도 영어로 (격리 5361 영어 화면에 한글로 남았음)', () => {
    expect(en('예행 보고서')).toBe('Rehearsal report');
    expect(en('외 12 건')).toBe('+12 more');
  });
  it('LIST 56 (Codex 재검증 01:48): 묶음 도움말(title)도 영어로 · 한국어 조사 「사건을」', () => {
    expect(en('이날 같은 연결 사건을 이 줄에 묶었습니다')).toBe('Same-day link events are grouped into this row');
    expect(en('이날 같은 로그인 사건을 이 줄에 묶었습니다')).toBe('Same-day login events are grouped into this row');
    // 영어 화면 전수(격리 5361 임무 탭): 로봇 묶음 이름표 · 서버 STALE 글
    expect(en('K-11 외 3')).toBe('K-11 +3');
    expect(en('지도가 바뀌었습니다. 지금 승인 판에서 다시 저장하세요.')).toBe('The map changed. Save again on the current approved version.');
  });
  it('Codex 재검증 05:02 영어 화면 남은 고정 글 표: 로봇 설정 · 점검 · 임무 편집 · 하루 모의 실행 · 실제 보고서 빈 안내 · 폰 홈 · 시뮬 고정물', () => {
    const table: [string, string][] = [
      ['Wi-Fi 바꾸기', 'Change Wi-Fi'], ['연결 때 받음', 'Received on pairing'], ['마지막 연결 12/04 08:40', 'Last connected 12/04 08:40'],
      ['05:55 · 2 번째에서 멈춤', '05:55 · stopped at step 2'], ['05:55 · 1 곳 받기 전', '05:55 · 1 not received yet'], ['05:55 · 모두 통과', '05:55 · all passed'],
      ['시뮬 L1 라이다 없음', 'No sim L1 LiDAR'], ['최고 27 °C', 'Max 27 °C'], ['K-02 · K-03 · K-04 외 4', 'K-02 · K-03 · K-04 +4'],
      ['임무 목록 (Esc)', 'Mission list (Esc)'], ['줄을 끌거나 Alt + 위 · 아래', 'Drag a row or press Alt + Up · Down'], ['할 일 종류', 'Task kind'],
      ['투입 시간 06:30 ~ 07:10 바꾸기', 'Change start window 06:30 ~ 07:10'], ['끌면 멈춤', 'Drag to pause'],
      ['모의 실행 중 · 시뮬 · 60 배', 'Simulating · Sim · 60×'], ['일시정지됨 · 시뮬 · 60 배', 'Paused · Sim · 60×'],
      ['0/124 회 끝 · 남은 22 분 19 초', '0/124 runs done · 22 min 19 s left'], ['3/124 회 끝 · 이어 가면 남은 1 시간 2 분', '3/124 runs done · if resumed, 1 h 2 min left'],
      ['0/124 회 끝 · 지금 4 대 · 남은 22 분 19 초', '0/124 runs done · 4 running now · 22 min 19 s left'], ['124/124 회 끝 · 지금 0 대 · 다 돌았습니다', '124/124 runs done · 0 running now · all done'],
      ['07:00 ~ 다음 날 07:00 · 13 대', '07:00 ~ next day 07:00 · 13 robots'], ['임무 중 4', 'On mission 4'], ['끝남 0', 'Done 0'], ['끝까지', 'To the end'],
      ['겹침 0 곳', 'Overlaps: 0'], ['같은 길 같은 시각 2 m 안 0 곳', 'Same path, same time, within 2 m: 0'], ['충전소 입구 몰림 1 번', 'Dock entrance crowding: 1'],
      ['1 분 안 같은 입구 0 번', 'Same entrance within 1 min: 0'], ['끝 배터리 35 % 아래 0', 'End battery below 35 %: 0'], ['많게 8 · 적게 0.7 시간', 'Most 8 · least 0.7 h'],
      ['11 회 · 4.8 시간', '11 runs · 4.8 h'], ['12/5 0시', '12/5 00:00'], ['모의 실행 시각', 'Simulation time'], ['빈 시간', 'Idle time'],
      ['로봇마다 맡은 양 앞 쪽', 'Load per robot, previous page'],
      ['아직 실제 임무 실행 기록이 없습니다. 임무가 돌면 가장 최근 실행을 예행과 같은 지점끼리 맞대어 여기 보입니다.', 'No real mission runs yet. When a mission runs, the latest run shows here, matched point by point with the rehearsal.'],
      ['오늘 사건 50', "Today's events: 50"], ['위험 0 · 주의 0', 'Danger 0 · Caution 0'],
      ['막혀서 멈췄습니다 · 지도 점선 칸 · 시뮬에만 있는 고정물', 'Stopped: blocked · dashed box on the map · fixed obstacle in the sim only'], ['시뮬에만 있는 고정물', 'Fixed obstacle in the sim only'],
      ['이 층 점유판 없음', 'No occupancy map for this floor'], ['· 로봇 13 대 · 124 회', '· 13 robots · 124 runs'], ['모의 실행 · 운영일 일정 전체', 'Simulation · full operating-day schedule'],
      ['오늘 사건 50 · 위험 0 · 주의 5', "Today's events 50 · Danger 0 · Caution 5"], ['관절 온도 주의', 'Joint temperature caution'], ['홈 메뉴', 'Home menu'],
    ];
    for (const [ko, want] of table) expect([ko, en(ko)]).toEqual([ko, want]);
  });

  it('Codex 재검증 02:34 영어 화면 남은 앱 문구 표: 지도 편집 · 조종 지도 · 로봇 점검 · 설정 · 임무 지도 · 새 임무 · 예행 · 임무 보고서 · 설정 System', () => {
    const want: [string, string][] = [
      // 지도 편집 · 조종 지도
      ['고른 것 ·', 'Selected ·'], ['크기', 'Size'], ['시뮬 물체 1', 'Sim objects 1'], ['시뮬 물체 · 14 × 9.0 × 1.6 m', 'Sim object · 14 × 9.0 × 1.6 m'],
      ['무엇을 왜 바꿨는지', 'What changed and why'], ['3D 는 보기만 · 편집 도구를 고르면 2D 로 돌아갑니다', '3D is view only · picking an edit tool returns to 2D'],
      ['빈 곳에 떠 있는 작은 점을 지웁니다', 'Removes small points floating in empty space'], ['시뮬에만 있는 상자를 지도에 놓습니다 · 실측 그림은 그대로', 'Places a sim-only box on the map · the measured map stays as is'],
      ['새 펌프 · 시뮬에만 있는 물체', '새 펌프 · sim-only object'],
      ['시뮬 물체 새 펌프', 'Sim object 새 펌프'], ['시뮬 물체 새 펌프 지우기', 'Remove sim object 새 펌프'], ['가로(m)', 'Width (m)'], ['돌림(도, 반시계 +)', 'Rotation (deg, counterclockwise +)'], ['이 요소 지우기', 'Remove this element'],
      ['지도를 누르면 시뮬 상자를 놓습니다', 'Tap the map to place a sim box'], ['점선은 시뮬에만 있는 것 · 실측 점은 그대로 둡니다', 'Dashed boxes exist only in sim · measured points stay as they are'],
      // 로봇 점검 · 설정
      ['시뮬 세계', 'Sim world'], ['운용', 'Operation'], ['판 받기 전', 'Version not received yet'], ['시뮬 L1 라이다', 'Sim L1 LiDAR'],
      ['큰 공장 1층 · 마당과 배관 · x 184.00 m · y -266.00 m · 방향 0°', 'Large Factory Floor 1 · Yard and Piping · x 184.00 m · y -266.00 m · heading 0°'],
      // 임무 지도 · 새 임무
      ['계산 중', 'Calculating'], ['지나가기', 'Pass through'], ['1 지점', '1 point'], ['5 지점 · 1.2 km', '5 points · 1.2 km'], ['F-A 임무', 'F-A mission'], ['F-A 임무 · 04:36까지 · 72 %', 'F-A mission · until 04:36 · 72 %'],
      // 예행 · 임무 보고서
      ['12월 4일 하루', '12/4 day'], ['예행 보고서 · 12월 3일 하루', 'Rehearsal report · 12/3 day'], ['123 번', '123 runs'], ['74.4 시간', '74.4 h'], ['62 곳', '62 spots'],
      ['35 % 아래 0 번', '0 below 35 %'], ['K-03 · K-12 엇갈림 · 간격 1.6 m', 'K-03 · K-12 crossing · gap 1.6 m'], ['K-07 · K-05 1 분 안 같은 입구', 'K-07 · K-05 same entrance within 1 min'],
      ['21:34 에 저장한 하루 모의 실행 · 실제 임무가 끝나면 같은 지점끼리 맞댑니다', 'Day simulation saved at 21:34 · compared point by point once the real mission ends'],
      ['실제 도착', 'Actual arrival'], ['예행 보고서 없음', 'No rehearsal report'], ['임무 탭에서 모의 실행 다시', 'Simulate again in the Missions tab'], ['임무 끝난 뒤', 'After the mission'],
      ['다음 임무 안내 · 오늘 Verify-0234 near-aisle run 0 번 남음', 'Next mission guide · 0 Verify-0234 near-aisle run runs left today'],
      ['오늘 Verify-0234 near-aisle run 남은 출동 0 번', '0 Verify-0234 near-aisle run runs left today'],
      // 설정 → System
      ['로봇 에이전트 · Jetson', 'Robot agent · Jetson'], ['설치 명령 복사', 'Copy install command'], ['묶음 받기', 'Bundle'], ['설치 안내', 'Guide'],
    ];
    expect(want.map(([k]) => [k, en(k)])).toEqual(want);
    expect(en('물체 1')).toBeNull();   // 저장된 물체 이름(서버 값)은 그대로
  });
  it('그림 대체 글(alt)도 영어로 · 한국어로 되돌림', async () => {
    box = document.createElement('div'); document.body.append(box); stop = syncLang(box);
    act(() => { root = createRoot(box); root.render(<img alt="찍은 사진" />); });
    act(() => setLang('en')); await flush();
    expect(box.querySelector('img')!.getAttribute('alt')).toBe('Photos');
    act(() => setLang('ko')); await flush();
    expect(box.querySelector('img')!.getAttribute('alt')).toBe('찍은 사진');
  });
  it('글 그대로 · 앞뒤 빈칸 유지 · 값이 섞인 글은 규칙 · 모르는 글과 한글 없는 글은 null', () => {
    expect(en('설정')).toBe('Settings');
    expect(en(' 모두 정지 ')).toBe(' Stop all ');
    expect(en('로봇 8 대 연결')).toBe('8 robots connected');
    expect(en('K-01 정지')).toBe('Stop K-01');
    expect(en('오늘 19:35')).toBe('Today 19:35');
    expect(en('11/20 에 바꿈')).toBe('Changed 11/20');
    expect(en('김OO(총괄)')).toBe('김OO (Admin)');
    expect(en('운영자 A')).toBeNull();
    expect(en('K-01')).toBeNull();
  });
  it('관제 · 로봇 탭 값 글: 관절 이름 두 꼴 · 단계 · 타일 · 분 · 건수', () => {
    expect(en('위험 · 오른쪽 앞다리 고관절 71 °C')).toBe('Danger · Front-right hip 71 °C');
    expect(en('앞 오른 고관절 71 °C · 경고')).toBe('Front-right hip 71 °C · Warning');
    expect(en('왼쪽 뒷다리 무릎')).toBe('Rear-left knee');
    expect(en('오른쪽 앞다리 고관절이 71 °C 입니다.')).toBe('Front-right hip is 71 °C.');
    expect(en('K-01 타일')).toBe('K-01 tile');
    expect(en('K-02 · 정지 잠금')).toBe('K-02 · stop latched');
    expect(en('약 108 분')).toBe('about 108 min');
    expect(en('알림 안 읽음 77건')).toBe('77 unread alerts');
    expect(en('50 만 m²')).toBe('500,000 m²');
    expect(en('연결 · 시스템')).toBe('Link · system');
    expect(en('공정 C 배관 밑')).toBeNull();   // 서버가 준 자리 이름은 그대로
  });
});

describe('조종 단추 글 「조종」 · 「다시 시작」 · 확인 창 · 이어 가기 안내', () => {
  it('화면 글(robotact · run.tsx · phone.ts RESUME_REJECTED · screens/sim.tsx)이 모두 사전 · 규칙에 있음', async () => {
    const { RESTART_ASK, RESTART_TEXT } = await import('../robotact');
    for (const k of ['조종', '다시 시작', '일어서기', '취소', RESTART_TEXT, '먼저 조종을 누르세요.', '먼저 다시 시작을 누르세요.', '이어가려면 조종을 누르세요.',
      '이어가려면 정지 잠금을 확인한 뒤 다시 시작을 누르세요.', '조종 → 다시 시작 뒤 키보드로 움직입니다', '아직 이어갈 수 없습니다. 로봇의 목표 취소 확인을 기다렸다가 조종 → 다시 시작 → 손을 뗀 뒤 다시 누르세요.',
      '실행 중에는 수동 조종이 막혀 있습니다. 수동으로 바꾸려면 일시정지 → 로봇이 멈춘 뒤 조종 → 다시 시작.']) expect(en(k), k).toBeTruthy();
    expect(en(RESTART_ASK('K-01'))).toBe('Stand K-01 up?');
  });
});

describe('그려진 글 바꾸기', () => {
  function Demo() {
    const [n, setN] = useState(0);
    return <div><b data-a>설정</b><button type="button" aria-label="비상 정지" onClick={() => setN(n + 1)}>{n ? '모두 정지' : '정지'}</button>
      <span translate="no" data-keep>정지됨</span><i data-name>운영자 A</i></div>;
  }
  it('영어 → 바뀜, React 가 글을 바꾸면 다시 바뀜, 한국어 → 원래 글, 고른 값은 이 기기에 기억', async () => {
    box = document.createElement('div'); document.body.append(box);
    stop = syncLang(box);
    act(() => { root = createRoot(box); root.render(<Demo />); });
    expect(box.querySelector('[data-a]')!.textContent).toBe('설정');
    act(() => setLang('en')); await flush();
    expect(langPref()).toBe('en'); expect(localStorage.getItem('fh.lang')).toBe('en'); expect(document.documentElement.lang).toBe('en');
    expect(box.querySelector('[data-a]')!.textContent).toBe('Settings');
    expect(box.querySelector('button')!.textContent).toBe('Stop');
    expect(box.querySelector('button')!.getAttribute('aria-label')).toBe('Emergency stop');
    expect(box.querySelector('[data-keep]')!.textContent).toBe('정지됨');
    expect(box.querySelector('[data-name]')!.textContent).toBe('운영자 A');
    await act(async () => { box.querySelector('button')!.click(); }); await flush();
    expect(box.querySelector('button')!.textContent).toBe('Stop all');
    act(() => setLang('ko')); await flush();
    expect(box.querySelector('[data-a]')!.textContent).toBe('설정');
    expect(box.querySelector('button')!.textContent).toBe('모두 정지');
    expect(box.querySelector('button')!.getAttribute('aria-label')).toBe('비상 정지');
  });
  it('저장을 못 읽으면 한국어', () => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = () => { throw new Error('x'); };
    try { expect(langPref()).toBe('ko'); } finally { Storage.prototype.getItem = get; }
  });
  it('applyLang 은 ko 에서 처음 보는 글을 건드리지 않음', () => {
    const d = document.createElement('div'); d.textContent = '설정'; applyLang(d, 'ko'); expect(d.textContent).toBe('설정');
  });
});

describe('1 차 범위: 머리줄 · 설정(시안 u9)', () => {
  const R = (id: string, name: string): Robot => ({ id, name, owner: 'u-lee', ownerName: 'x', battery: 70, online: true, seenAt: '', status: 'IDLE', sim: false });
  it('표시 › 언어에서 English 를 누르면 지금 표가 옮겨 가고, 설정 묶음 일곱 · 머리줄에 한글이 남지 않음(이름 빼고)', async () => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/settings';
    box = document.createElement('div'); document.body.append(box);
    stop = syncLang(box);
    const admin = USERS.find((u) => u.role === 'ORG_ADMIN')!;
    act(() => { root = createRoot(box); root.render(<App user={admin} robots={[R('k1', 'K-01')]} />); });
    await flush();
    await act(async () => { document.getElementById('nav-display')!.click(); }); await flush();
    const eng = box.querySelector<HTMLElement>('[role=radio][aria-label="English"]')!;
    expect(eng.getAttribute('aria-checked')).toBe('false');
    await act(async () => { eng.click(); }); await flush();
    expect(eng.getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem('fh.lang')).toBe('en');
    const names = new Set([admin.name, admin.name.slice(-1), admin.name[0], '한국어', `@${admin.name} (Admin)`, '@한국어']);
    for (const p of ['display', 'account', 'users', 'network', 'crowd', 'alerts', 'controls']) {
      await act(async () => { document.getElementById(`nav-${p}`)!.click(); }); await flush();
      expect([p, hangul(box).filter((t) => !names.has(t))]).toEqual([p, []]);
    }
    expect([...box.querySelectorAll('.bar .tabs > span')].map((e) => e.textContent)).toEqual(['Control', 'Robots', 'Maps', 'Missions', 'History', 'Settings']);
    // 정지 글 보기 칸은 일부러 두 언어 그대로
    await act(async () => { document.getElementById('nav-display')!.click(); }); await flush();
    expect(box.textContent).toContain('정지 잠금'); expect(box.textContent).toContain('Stop latched'); expect(box.textContent).toContain('The robot has stopped');   // W128 이름 하나
  });
});
