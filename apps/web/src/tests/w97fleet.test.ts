// W97 관제 PC(시안 u5_1 ~ u5_6 · u12_1) 맞춤: 충전 · 점검 온도 칩 · 끊긴 로봇 마지막 온도 · 경보 문장 · 지도 목록 줄 · 타일 자리 바뀜 움직임 · 점검 몸 어둡게 · 밝은 판 끊김 판
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { alarmSay, lastHot, rowWord, slideTiles, SLIDE_MS, tempChipOn, type TileFacts } from '../proto/u5';
import { PAD_DIM, dimPadBody } from '../proto/tileview';
import type { Robot } from '../fake';
import { en } from '../lang';
import u5Css from '../proto/u5.css?raw';
import u5src from '../proto/u5.tsx?raw';

const robot = (id: string, over: Partial<Robot> = {}): Robot => ({ id, name: id, owner: 'u-lee', ownerName: '이OO', battery: 80, online: true, seenAt: '14:05:20', status: 'IDLE', ...over } as Robot);
const tf = (x: Robot, over: Partial<TileFacts> = {}) => ({ x, demo: true, charging: false, job: null, level: null, sim: false, lostNow: false, lostAt: null, onRun: false, paused: null, driving: false, hot: null, mission: null, ...over } as unknown as TileFacts);
const q12 = (hi: number) => [40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, hi];

describe('W97 관제 타일', () => {
  it('정면 온도 칩: 충전 · 점검 타일은 뒤집기 전에는 없음(문턱 넘으면 있음) · 뒤집기면 모두 · 그 밖은 늘', () => {
    const chg = tf(robot('c'), { charging: true }), mnt = tf(robot('m'), { job: { kind: 'maint', text: '점검 중' } });
    expect([tempChipOn(chg, false), tempChipOn(mnt, false), tempChipOn(chg, true), tempChipOn(mnt, true)]).toEqual([false, false, true, true]);
    expect(tempChipOn(tf(robot('h'), { charging: true, hot: { t: 63, j: 'FL_calf_joint' } }), false)).toBe(true);
    expect(tempChipOn(tf(robot('i')), false)).toBe(true);
  });
  it('끊긴 로봇 마지막 관절 온도(시안 u5_4 K-07): 연결과 상관없이 robot_info 최고값 · 없으면 null · 영어', () => {
    const r = robot('k7', { online: false, robotInfo: { temperature: { joints: q12(43) } } } as Partial<Robot>);
    expect(lastHot(r)).toBe(50);
    expect(lastHot(robot('k8'))).toBeNull();
    expect(en('최고 관절 온도 50 °C (마지막)')).toBe('Hottest joint 50 °C (last)');
    expect(u5src).toContain('{f.lostNow && !front ? <div className="lk">');   // 뒤집기면 「다시 연결 중」 막 대신 모형 + 온도
  });
  it('경보 칸 문장(시안 u5_5 꼴): 관절 글 + 입니다 · 할 일은 HEAT_SAY 를 마침표로 · 영어', () => {
    expect(alarmSay('뒤 왼 종아리 72 °C', 'crit')).toBe('뒤 왼 종아리 72 °C 입니다. 곧 보호 동작으로 주저앉습니다. 앉혀서 식히세요.');
    expect(alarmSay(null, 'guard')).toBe('과열로 멈춤. 50 도 아래까지 세우지 마세요.');
    expect(en(alarmSay(null, 'crit'))).toBe('About to sit down to protect itself. Sit it down to cool.');
    expect(en(alarmSay('뒤 왼 종아리 72 °C', 'crit'))).toMatch(/^.+72 °C\. About to sit down to protect itself\. Sit it down to cool\.$/);
  });
  it('지도 보기 목록 오른쪽(시안 u5_3): 임무 중이면 임무 이름 · 끊김 · 충전은 상태 낱말', () => {
    const run = tf(robot('r', { status: 'RUNNING' }), { onRun: true, mission: { name: '공정 순찰 A', done: 2, total: 4 } });
    expect(rowWord(run)).toBe('공정 순찰 A');
    expect(rowWord(tf(robot('l', { online: false }), { lostNow: true, mission: { name: '야간 순찰', done: 2, total: 5 } }))).toBe('다시 연결 중');
    expect(rowWord(tf(robot('c'), { charging: true }))).toBe('충전 중');
    expect(u5src).toContain("data-row-icon={f.sim ? 'box' : 'dog'}");   // 시뮬은 상자 아이콘
  });
  it('타일 자리 바뀜(시안 u12_1): 옛 자리에서 새 자리로 0.6 초 미끄러짐 · 처음 · 같은 자리는 움직이지 않음', () => {
    const wall = document.createElement('div');
    const mk = (id: string, x: number, y: number) => { const t = document.createElement('div'); t.className = 'tile'; t.dataset.robot = id; t.getBoundingClientRect = () => ({ left: x, top: y } as DOMRect); const calls: unknown[][] = []; t.animate = ((...a: unknown[]) => { calls.push(a); return {} as Animation; }) as never; wall.append(t); return calls; };
    const a = mk('a', 0, 0), b = mk('b', 400, 0);
    const first = slideTiles(wall, new Map());
    expect([a.length, b.length]).toEqual([0, 0]);
    const moved = new Map(first); moved.set('a', { x: 400, y: 0 });   // a 가 오른쪽에 있다가 앞으로
    slideTiles(wall, moved);
    expect(a.length).toBe(1); expect(b.length).toBe(0);
    expect(a[0][0]).toEqual([{ transform: 'translate(400px,0px)' }, { transform: 'none' }]);
    expect(a[0][1]).toEqual({ duration: SLIDE_MS, easing: 'cubic-bezier(.2,.8,.2,1)' });
  });
  it('점검 몸 어둡게: 어둠 판 점 바닥에서만 주광 · 하늘 빛을 줄임 · 밝은 판 · 충전은 그대로', () => {
    const h = new THREE.HemisphereLight(0xffffff, 0x000000, 1), k = new THREE.DirectionalLight(0xffffff, 2);
    dimPadBody(true, false, h, k); expect([h.intensity, k.intensity]).toEqual([PAD_DIM.hemi, 2 * PAD_DIM.key]);
    const h2 = new THREE.HemisphereLight(0xffffff, 0x000000, 1), k2 = new THREE.DirectionalLight(0xffffff, 2);
    dimPadBody(true, true, h2, k2); dimPadBody(false, false, h2, k2); expect([h2.intensity, k2.intensity]).toEqual([1, 2]);
  });
  it('화면 둘레 빨간 테(시안 u5_5) · 밝은 판 끊김 판 글이 읽힘(밝은 막 · 진한 글)', () => {
    expect(u5Css).toContain('.u5 .alarm{position:absolute;inset:64px 0 0 0;pointer-events:none;box-shadow:inset 0 0 0 3px rgba(255,77,79,.65),inset 0 0 80px rgba(255,77,79,.18);z-index:4}');
    expect(u5Css).toContain('.proto.light .u5 .lk{background:rgba(246,247,246,.82);color:#1F2421}');
    expect(u5Css).toContain('.proto.light .u5 .lk small{color:#5E6662}');
  });
});
