import type { ScreenAction } from '../../contracts/ts';

export const ACTION_NAMES: Record<ScreenAction['action'], string> = {
  Sit: '앉기', RiseSit: '앉은 자세에서 일어서기', StandUp: '일어서기', StandDown: '엎드리기',
  BalanceStand: '균형 서기', RecoveryStand: '쓰러짐에서 일어나기', StopMove: '동작 정지 요청',
  Hello: '악수', Greet: '인사', Stretch: '기지개', Content: '기쁨 표현', Heart: '하트', Dance1: '춤 1', Dance2: '춤 2',
  Scrape: '발 긁기', Euler: '몸 기울이기', SpeedLevel: '속도 단계', SwitchJoystick: '조이스틱 입력', Pose: '자세 모드',
  StaticWalk: '정적 걸음', TrotRun: '뛰는 걸음', EconomicGait: '절약 걸음', FreeWalk: '자유 걸음',
  FreeAvoid: '자유 회피', ClassicWalk: '기본 걸음', CrossStep: '교차 걸음', SwitchAvoidMode: '회피 모드 바꾸기',
  AutoRecoverySet: '자동 일어나기 설정', AutoRecoveryGet: '자동 일어나기 조회', CheckMode: '현재 모드 조회', SelectMode: '모드 전환',
  Damp: '힘 빼기 · 주저앉음', FrontFlip: '앞 공중제비', LeftFlip: '왼쪽 공중제비', BackFlip: '뒤 공중제비',
  FrontJump: '앞으로 점프', FrontPounce: '앞으로 덮치기', HandStand: '물구나무', WalkUpright: '직립 걸음', FreeJump: '자유 점프', FreeBound: '자유 도약',
};

export const ACT_WAIT = '서버 접수 · 로봇의 결과를 기다리고 있습니다.';
export const POSE_LOST = '로봇에서 결과를 받지 못했습니다. 현장에서 로봇을 확인하세요.';

export const actionName = (action: unknown) => typeof action === 'string' && Object.prototype.hasOwnProperty.call(ACTION_NAMES, action)
  ? ACTION_NAMES[action as ScreenAction['action']]
  : undefined;

export function actionTimeoutText(action: ScreenAction['action']) {
  return `${ACTION_NAMES[action]} · ${POSE_LOST}`;
}
