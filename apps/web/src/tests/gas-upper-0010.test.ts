// 가스 측정 「상위」(팀장 12/02 14:52 · 12/03 23:55 「임무에 안 들어가 있다」): 서버 GAS_MEASURE 임무를 웹이 알아보고 고르며 상위 표지 · 보고에 가상 값
import { expect, it } from 'vitest';
import type { Mission, RunStepResult } from '../../../contracts/ts';
import { isUpper, jobTitle, kindForAction, missionKind } from '../screens/missionkinds';
import { ofKind } from '../screens/missionsu6edit';
import { gasText, result } from '../screens/runreport';

const job = (name: string, steps: { action: string; params?: object }[]) =>
  ({ id: name, name, version: 1, steps, archived_at: null }) as unknown as Mission;
const gas = job('v3 가스 normal · c1bea8', [{ action: 'GAS_MEASURE', params: { spot: 'normal', seconds: 60, alert_rate: 0.009 } }]);
const gaitGas = job('v3 걷기 · 가스 underground · 0a0a0a', [{ action: 'GAIT_SWITCH', params: { gait: 'ame2' } }, { action: 'GAS_MEASURE', params: { spot: 'underground' } }]);

it('GAS_MEASURE 임무는 가스 측정 종류 · 상위 · 고를 수 있음 (전에는 알 수 없는 일이라 목록에서 빠짐)', () => {
  expect(kindForAction('GAS_MEASURE')).toBe('GAS_MEASURE');
  expect(missionKind(gas)).toBe('GAS_MEASURE');
  expect(missionKind(gaitGas)).toBe('GAS_MEASURE');   // 앞의 걷기 모드 바꾸기는 준비 단계
  expect(isUpper(missionKind(gas))).toBe(true);
  expect(isUpper('PHOTO')).toBe(false);
  expect(jobTitle(gas)).toBe('가스 측정');
  expect(ofKind([gas], 'GAS_MEASURE')).toBe(gas);
});

it('실행 보고 결과 줄에 가스 판정 · 평균 (가상 값)', () => {
  const steps = [{ action: 'GAS_MEASURE', status: 'SUCCEEDED', gas: { virtual: true, level: 'NORMAL', channels: [
    { gas: 'O2', unit: '%', avg: 20.9 }, { gas: 'CO', unit: 'ppm', avg: 3 }, { gas: 'H2S', unit: 'ppm', avg: 0.4 }] } }] as unknown as RunStepResult[];
  expect(gasText(steps)).toBe('가스 상위 · 가상 값 정상 · O2 20.9 % · CO 3 ppm · H2S 0.40 ppm');
  expect(result({ mode: 'EXECUTED', steps })).toBe('단계 1 개 마침 · 가스 상위 · 가상 값 정상 · O2 20.9 % · CO 3 ppm · H2S 0.40 ppm');
  expect(gasText([{ action: 'PHOTO', status: 'SUCCEEDED' }] as unknown as RunStepResult[])).toBe('');
});
