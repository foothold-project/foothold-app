// W188 · 한국어 판에 남은 개발자 말(웹)
// 1) 「Classic Mode」 등은 팀장 승인 시안 말이라 그대로(주관 19:51 정정)
// 2) 「STOP 을 …」 → 「STOP 단추를 …」(단추 이름 그대로) · 「정지 잠금을 확인한 뒤」(잠금 뜻) · 단추 라벨 STOP 은 그대로
// 4) 폰 설정: 「서버 값이 아직 없습니다」 빈 상태 글 없음 · 시스템 = 회색 단추 + 까닭 한 줄 · 조작 칸 NO_SAVE 도
// 5) 동작 시험 결과: 모르는 원인 코드 · 동작 이름을 영어 그대로 보이지 않음
// 영어 판은 같은 키로(lang.en.ts)
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import { NO_SAVE } from '../screens/controls';
import { ACT_UNKNOWN_REASON, actionResultText } from '../screens/actiontrial';

const SRC = import.meta.glob<string>(['../screens/settingsu9.tsx', '../screens/phonepair.tsx', '../screens/settings.tsx', '../session.tsx', '../simdrive.tsx', '../run.tsx', '../phone.ts', '../screens/actiontrial.tsx'],
  { eager: true, query: '?raw', import: 'default' });
const src = (name: string) => { const k = Object.keys(SRC).find((x) => x.endsWith(`/${name}`)); if (!k) throw new Error(name); return SRC[k].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, ''); };

describe('[W188] 「STOP 을 …」', () => {
  it('사용자 글에 「STOP 을」 없음(단추 라벨 STOP 은 그대로)', () => {
    for (const f of ['session.tsx', 'simdrive.tsx', 'run.tsx', 'phone.ts', 'actiontrial.tsx']) expect(src(f), f).not.toMatch(/STOP ?을/);
    expect(src('session.tsx')).toContain('data-held-stop onClick={stop}>STOP</button>');
  });
  it('새 글과 영어 판', () => {
    expect(src('session.tsx')).toContain('다시 반납하거나 STOP 단추를 누르세요.');
    expect(src('simdrive.tsx')).toContain('다시 반납하거나 STOP 단추를 누르세요.');
    expect(src('run.tsx')).toContain('이어가려면 정지 잠금을 확인한 뒤 다시 시작을 누르세요.');
    expect(src('phone.ts')).toContain('실행을 더는 일시정지할 수 없습니다 · STOP 단추로 멈추세요');
    expect(en('조종권 반납을 확인하지 못했습니다 · 입력은 0 입니다. 다시 반납하거나 STOP 단추를 누르세요.')).toBe('Could not confirm control release · input is 0. Release again or press STOP.');
    expect(en('이어가려면 정지 잠금을 확인한 뒤 다시 시작을 누르세요.')).toBe('To resume, check the stop lock, then press Resume.');
    expect(en('실행을 더는 일시정지할 수 없습니다 · STOP 단추로 멈추세요')).toBe('The run can no longer be paused · use STOP to stop it');
  });
});

describe('[W188] 폰 설정 빈 상태 글', () => {
  it('「서버 값이 아직 없습니다」 없음 · 시스템 칸은 PC 만(폰은 W187 로 뺌) · 회색 항목 까닭 한 줄 (주관 19:58)', () => {
    const s = src('settings.tsx');
    expect(s).not.toContain('서버 값이 아직 없');
    expect(s).toMatch(/c\.only && panel\('sys'/);
    expect(s).toContain('서버 주소 · 버전 · 점검 결과는 아직 받을 수 없습니다.');
    expect(en('서버 주소 · 버전 · 점검 결과는 아직 받을 수 없습니다.')).toBe('Server address · version · check results are not available yet.');
  });
});

describe('[W188] 조작 칸 · 동작 시험 결과', () => {
  it('조작 칸 NO_SAVE: 빈 상태 글 없이 바꿀 곳 한 줄', () => {
    expect(NO_SAVE).toBe('속도 값은 아래 시뮬 값에서 바꿉니다.');
    expect(en(NO_SAVE)).toBe('Change speeds in the sim values below.');
  });
  const r = (code: string, status: 'REJECTED' | 'FAILED' | 'SUCCEEDED', action = 'Sit') => actionResultText({ request_id: 'a', action, status, code, sdk_code: null, mode: null, enabled: null } as Parameters<typeof actionResultText>[0]);
  it('모르는 원인 코드는 한 줄 사람 말 · 영어 코드 이름 없음', () => {
    expect(r('WEIRD_NEW_CODE', 'REJECTED')).toBe(`앉기: 거부 · ${ACT_UNKNOWN_REASON}`);
    expect(r('WEIRD_NEW_CODE', 'FAILED')).not.toContain('WEIRD');
    expect(r('WEIRD_NEW_CODE', 'SUCCEEDED')).toBe('앉기: 성공');
    expect(r('WEIRD_NEW_CODE', 'FAILED', 'NewAction')).toBe(`알 수 없는 동작: 실패 · ${ACT_UNKNOWN_REASON}`);
    expect(en(r('WEIRD_NEW_CODE', 'REJECTED'))).toBe('Sit: Rejected · The robot did not do the action');
    expect(en(r('WEIRD_NEW_CODE', 'SUCCEEDED'))).toBe('Sit: Succeeded');
  });
});
