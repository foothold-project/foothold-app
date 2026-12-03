import { expect, it } from 'vitest';
import { EN } from '../lang.en';
import { KINDS } from '../screens/missionsu6edit';

it('임무 지도에서 고르는 할 일은 승인된 다섯 종류 + 가스 측정(상위 · 팀장 12/02 14:52)이다', () => {
  expect(KINDS.map(({ k, label }) => [k, label])).toEqual([
    ['MOVE', '여기로 가기'],
    ['WAIT', '기다리기'],
    ['GAUGE_READ', '게이지 사진'],
    ['PHOTO', '사진'],
    ['OPERATOR_CONFIRM', '운영자 확인'],
    ['GAS_MEASURE', '가스 측정'],
  ]);
  expect(KINDS.filter(({ k }) => k === 'GAUGE_READ' || k === 'OPERATOR_CONFIRM')
    .map(({ label }) => EN[label])).toEqual(['Gauge photo', 'Operator check']);
});
