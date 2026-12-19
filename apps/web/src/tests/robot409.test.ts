// S2 2 단계 409(W4 07:14 · 서버 f3b7e8c4): 로봇 바꾸기 · 연결 끊기 · 다시 연결 · 보관 · 되살리기 거절 코드를 쉬운 글로. 서버 글을 그대로 내보이지 않는다
import { describe, expect, it } from 'vitest';
import { ApiFail } from '../api';
import { ROBOT_409, restoreFail } from '../screens/robotarchive';
import { robotFail } from '../screens/settings';

const fail = (code: string, status = 409) => new ApiFail(status, code, `server text ${code}`);
describe('로봇 409 쉬운 글', () => {
  it('네 코드 모두 robotFail(로봇 설정 · 담당 넘기기 · 연결 끊기 · 보관) 에서 서버 글 대신 쉬운 글', () => {
    for (const code of ['SIM_ROBOT_IDLE', 'SIM_SLOT_BUSY', 'ROBOT_CHANGE_PENDING', 'PAIRING_REQUIRED']) {
      expect(ROBOT_409[code]).toBeTruthy();
      expect(robotFail(fail(code))).toBe(ROBOT_409[code]);
    }
    expect(robotFail(fail('SIM_SLOT_BUSY'))).toBe('시뮬을 시작하거나 정리하는 중입니다. 끝난 뒤 다시 시도하세요.');
  });
  it('되살리기도 같은 표(ROBOT_CHANGE_PENDING) · 옛 코드 그대로', () => {
    expect(restoreFail(fail('ROBOT_CHANGE_PENDING'))).toBe(ROBOT_409.ROBOT_CHANGE_PENDING);
    expect(restoreFail(fail('ROBOT_NAME_TAKEN'))).toContain('같은 이름의 로봇');
  });
  it('모르는 코드 · 409 아닌 같은 코드는 예전처럼', () => {
    expect(robotFail(fail('OTHER'))).toBe('server text OTHER');
    expect(robotFail(fail('SIM_SLOT_BUSY', 400))).toBe('server text SIM_SLOT_BUSY');
  });
});
