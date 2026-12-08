// 점검 v2(팀장 12/08 18:54 시안 B2-robot-v2): 서버 · foothold-robot 두 줄을 「연결」 한 줄로 합치는 규칙
import { describe, expect, it } from 'vitest';
import { checkExtra, checkHead, joinLink } from '../screens/u4/robotu4';
import type { Robot } from '../fake';
import { seqLines, type SeqLine } from '../screens/readycheck';
const L = (key: string, state: SeqLine['state'], value: string, fix?: string): SeqLine => ({ key, name: key, state, value, why: key, ...(fix ? { fix } : {}) });
describe('joinLink', () => {
  it('둘 다 통과 = 연결 한 줄 통과 · 값은 서버 응답 · 작은 글은 foothold-robot 값', () => {
    const out = joinLink([L('server', 'ok', '응답 30 ms'), L('agent', 'ok', '켜짐 · 판 1.4'), L('wifi', 'ok', 'X')]);
    expect(out.map((x) => [x.key, x.name, x.state, x.value, x.sub])).toEqual([['server', '연결', 'ok', '응답 30 ms', 'foothold-robot 켜짐 · 판 1.4'], ['wifi', 'wifi', 'ok', 'X', undefined]]);
  });
  it('로봇 쪽이 막히면 한 줄이 막힘 · 값과 할 일은 로봇 쪽 것', () => {
    const [one] = joinLink([L('server', 'ok', '응답 30 ms'), L('agent', 'blocked', '응답 없음', '전원 확인')]);
    expect([one.state, one.value, one.fix]).toEqual(['blocked', '응답 없음', '전원 확인']);
  });
});
describe('checkExtra (2 차 · 옛 상세의 자세 · 장치 · 위치)', () => {
  it('값이 없으면 셋 다 「미수신」', () => {
    expect(checkExtra({ id: 'a', name: 'A', online: false, sim: false } as unknown as Robot, null, null)).toEqual([['자세', '미수신'], ['장치', '미수신'], ['위치', '미수신']]);
  });
  it('기울기 · 상태 번호 · 장치 상태 코드 · 좌표를 사람 말로', () => {
    const r = { id: 'a', name: 'A', online: true, sim: false, robotInfo: { attitude: { roll: 0.15, pitch: -0.1 }, error_code: 37, fallen: false },
      devices: [{ key: 'l', kind: 'LIDAR', label: 'QA 라이다', state: 'ERROR', status_code: { raw: 17, level: 'ERROR' } }, { key: 'c', kind: 'CAMERA_RGB', label: '앞 카메라', state: 'OK' }],
      location: { floor_id: 'none', x: 13.44, y: -5.71 } } as unknown as Robot;
    expect(checkExtra(r, null, null)).toEqual([['자세', 'roll +8.6° · pitch -5.7° · 상태 번호 37'], ['장치', 'QA 라이다 오류 상태 코드 17'], ['위치', 'x 13.4 · y -5.7 m']]);
  });
});
describe('점검 판정 · 장치 오류 (3 차 · Codex 19:42)', () => {
  const r = { id: 'a', name: 'A', online: true, sim: false, devices: [] } as unknown as Robot;
  const ok = { metrics: { lidar_hz: 10, cam_fps: 14 } };
  const lidar = (state: string, level?: string) => ({ key: 'l', kind: 'LIDAR', label: 'QA 라이다', state, ...(level ? { status_code: { raw: 17, level, reason: null } } : {}) });
  it('목록이 비어도 실시간 프레임에 ERROR 가 있으면 센서 줄이 막히고 「모두 통과」 가 아님', () => {
    const l = joinLink(seqLines(r, true, { ...ok, devices: [lidar('ERROR', 'ERROR')] } as never, false));
    expect(l.find((x) => x.key === 'sensors')).toMatchObject({ state: 'blocked', value: 'QA 라이다 오류' });
    expect(checkHead(l, '19:50', null)).not.toMatch(/모두 통과/);
  });
  it('상태는 OK 여도 상태 코드 등급 ERROR 면 막힘 · ACCEPTED 는 통과', () => {
    expect(seqLines(r, true, { ...ok, devices: [lidar('OK', 'ERROR')] } as never, false).find((x) => x.key === 'sensors')?.state).toBe('blocked');
    expect(seqLines(r, true, { ...ok, devices: [lidar('OK', 'ACCEPTED')] } as never, false).find((x) => x.key === 'sensors')?.state).toBe('ok');
  });
});
