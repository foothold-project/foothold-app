// 실기 Go2 서버 경유 시험 조종(10-30 SERVER-DRIVE-WEB·ADD1 — ADR-002 예외: 서버가 켠 시험 로봇만, PC 웹만). 로봇 탭 상세 서랍에 붙는다.
// 허용 여부는 서버 목록의 server_drive_allowed 만 본다(웹은 추측하지 않음). 조종권·잠금 해제·STOP·명령은 rt.ts(화면 WS) 그대로 — 새 경로 없음.
// 명령은 서버·에이전트 표의 SI 값 9개만(그 밖 조합은 0), 누르는 동안만. 뗌·초점 잃음·가려짐·연결 끊김·STOP = 바로 0 + 안내, 다시 누를 때까지 재개 없음.
// 로봇 상세 서랍에는 작게(STOP·정지 단계·잠금 해제·조종 시작/끝내기), «조종 화면 열기» = 전체화면 모달(카메라·라이다 drivemedia.ts·조작부·상태줄, 다시 누르거나 Esc 로 복귀).
// 그 안에도 STOP 이 가장 크게. 키 조종은 패널이 열린 동안 그대로
import { useEffect, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type KeyboardEvent as KeyEv, type PointerEvent, type ReactNode } from 'react';
import { dropVoiceDrive, voiceAxes } from './voice';
import { ASK_APPROVAL, CMD_MS, DRIVE_CUT, GATE_STOP_TEXT, STOP_UNKNOWN_TEXT, USE_RECALL, holdWhy, leaseNow, serverTakes, simDriveOk, inputGen, metaCut, rt, stopLine, stopReach, undelivered, useLive, type Live } from './rt';
import { typing, useStopPress } from './App';
import { Chip, DriveButton, inApp, type Ctx } from './screens';
import { STALLED } from './simdrive';
import { NoteText } from './proto/toasts';
import { FeedDot, LidarMap } from './lidarmap';
import { DEPTH_GRADIENT, depthField, depthM, nearest, paint, upField } from './depthcolor';
import { REPORT_STALE_MS, go2Pose, type Pose } from './go2model';
import { DriveInputNote } from './driveinput';
import type { Look } from './lidar3d';
import { DEPTH_HINT, NO_SIGNAL, depthFeedText, depthPtAt, useDepthFeed, type DepthPt, feedTone, hasPicture, driveFeedHeld, driveFeedText, useDriveFeed, useFeedClock, type DriveCh, type DriveFeed } from './drivemedia';
import { driveBlock, type Robot, type Tone, batPct } from './fake';
import { api, measureFeature } from './api';
import { ActionTrial } from './screens/actiontrial';
import { POSE_LOST } from './actioncopy';
import { GAIT_KEYS, gaitKey, useGait } from './gait';
import { realCaps, simTune, useTuneSettings } from './phone';
import { deadzone, keyStick, stickVelocity, teleopCaps, type Stick as TeleStick, type TeleopKey } from '../../contracts/teleop';
import type { GaitName, OrgSettings, UnlockRefused } from '../../contracts/ts';
import orgSettingsSchema from '../../contracts/schema/OrgSettings.json';
import { LATCH_LINE } from './stopcopy';
import { SCREEN_CMD_SOURCE, VOICE_CMD_SOURCE, inputSource, keyCode } from './padkeys';

/** 누름 하나: up·down = 전후(W·↑ / S·↓), left·right = 옆걸음(← / →), rotl·rotr = 제자리 회전(A / D). 모든 조종 화면 한 배치(팀장 11-28 17:25 · Q · E 없음) */
export type Tok = 'up' | 'down' | 'left' | 'right' | 'rotl' | 'rotr';
/** 계약 JSON 스키마 중 OrgSettings 가 쓰는 낱말만 읽는다. 검증 낱말: type(object · array · string · number · integer · boolean · null) · required · properties ·
 *  additionalProperties · anyOf · enum · minimum · maximum · items · minItems · maxItems · minLength · maxLength · pattern · $ref(같은 스키마 $defs 만).
 *  설명 낱말(title · description · default · $id · $schema · $defs)은 무시. 그 밖 낱말 · 모르는 type · 못 푸는 $ref 는 거절(엄격함 그대로) */
type Schema = { type?: string; required?: string[]; properties?: Record<string, Schema>; additionalProperties?: boolean | Schema; anyOf?: Schema[]; minimum?: number; maximum?: number;
  enum?: unknown[]; items?: Schema; maxItems?: number; minItems?: number; minLength?: number; maxLength?: number; pattern?: string; $ref?: string; $defs?: Record<string, Schema> };
const NOTE = new Set(['title', 'description', 'default', '$id', '$schema', '$defs']);
const KNOWN = new Set(['type', 'required', 'properties', 'additionalProperties', 'anyOf', 'enum', 'minimum', 'maximum', 'items', 'maxItems', 'minItems', 'minLength', 'maxLength', 'pattern', '$ref']);
const plain = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o);
/** JS 가 못 읽는 pattern(다른 정규식 문법)은 예외 대신 거절 */
const match = (p: string, v: string) => { try { return new RegExp(p, 'u').test(v); } catch { return false; } };
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
/** 시험에서 작은 스키마로 엄격함을 바로 보려고 내보냄(검토 06:58) */
export const fits = (f: Schema, v: unknown, root: Schema = f): boolean => {
  if (Object.keys(f).some((k) => !NOTE.has(k) && !KNOWN.has(k))) return false;   // 모르는 검증 낱말 = 거절
  if (f.$ref != null) {
    const m = /^#\/\$defs\/([^/]+)$/.exec(f.$ref), d = m && root.$defs && has(root.$defs, m[1]) ? root.$defs[m[1]] : null;
    if (!d || !fits(d, v, root)) return false;
  }
  if (f.anyOf && !f.anyOf.some((x) => fits(x, v, root))) return false;
  if (f.enum && !f.enum.some((x) => x === v)) return false;
  switch (f.type) {
    case undefined: return f.$ref != null || !!f.anyOf || !!f.enum;   // 낱말 없는 빈 스키마는 받지 않음
    case 'null': return v === null;
    case 'boolean': return typeof v === 'boolean';
    case 'number': case 'integer':
      return typeof v === 'number' && Number.isFinite(v) && (f.type !== 'integer' || Number.isInteger(v)) && v >= (f.minimum ?? -Infinity) && v <= (f.maximum ?? Infinity);
    case 'string':
      return typeof v === 'string' && [...v].length >= (f.minLength ?? 0) && [...v].length <= (f.maxLength ?? Infinity) && (f.pattern == null || match(f.pattern, v));
    case 'array':
      return Array.isArray(v) && v.length >= (f.minItems ?? 0) && v.length <= (f.maxItems ?? Infinity) && (!f.items || v.every((x) => fits(f.items!, x, root)));
    case 'object': {
      if (!plain(v)) return false;
      const p = f.properties ?? {}, more = f.additionalProperties ?? true;
      return (f.required ?? []).every((k) => has(v, k)) && Object.entries(v).every(([k, x]) =>
        has(p, k) ? fits(p[k], x, root) : typeof more === 'boolean' ? more : fits(more, x, root));
    }
    default: return false;   // 모르는 type
  }
};
/** 조직 설정은 계약(OrgSettings 스키마) 전체로 검증된 객체만 «받음» — 본문 없는 200·배열·필수 칸 빠짐·모르는 칸·타입 틀림(real_max_vx: "0")·범위 밖·
 *  model_overrides 안쪽 타입 틀림은 못 받음과 같다(RV-424·425·426 ①). 선택 칸이 빠지면 서버 기본값과 같은 상한으로 본다(realCaps) */
/** 맨 위 칸 중 계약에 없는 칸(새 서버가 더한 칸)은 보지 않는다: bundle5g voice_reply_output · 앞서 busy_hours 처럼 서버가 칸을 하나 더하면 isSettings false → 입력 0 이 풀리지 않던 것(조정 22:43 #31).
 *  아는 칸의 필수 · 타입 · 범위 · 안쪽 칸 엄격함은 그대로. 속도 상한은 서버도 따로 거른다 */
const SETTINGS_SCHEMA = { ...(orgSettingsSchema as Schema), additionalProperties: true } as Schema;
export const isSettings = (o: unknown): o is OrgSettings => fits(SETTINGS_SCHEMA, o);
export const KEY: Record<string, Tok> = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', KeyA: 'rotl', KeyD: 'rotr' };
/** 옆걸음(← / →)이 조직 속도 설정(옆 상한·빠른 조종 끔)에 막혀 0 을 보낼 때 까닭 한 줄. 폰(drive.tsx)·PC 같은 문구 */
export const SIDE_BLOCK = '옆걸음은 조직 속도 설정(옆 상한)이 허락하지 않아 입력을 0으로 보냅니다.';
/** 표에 없는 키 조합(W+Q·A+Q·W+S·Q+E 등)은 0. 말없이 멈추지 않게 까닭 한 줄(폰·PC 같은 문구) */
export const COMBO_BLOCK = '이 키 조합은 함께 보낼 수 없어 입력을 0으로 보냅니다.';
export const MAX_TURN_RATE = orgSettingsSchema.properties.real_max_wz.maximum;
/** 서버·에이전트 허용 표(SERVER-DRIVE-ADD1 A) — [vx m/s, vy m/s, wz rad/s]. 정확히 이 값만, 표 밖 조합은 0 */
export const TABLE: Record<string, [number, number, number]> = {
  '': [0, 0, 0], up: [1.5, 0, 0], down: [-1.5, 0, 0], left: [0, 1, 0], right: [0, -1, 0],
  rotl: [0, 0, MAX_TURN_RATE], rotr: [0, 0, -MAX_TURN_RATE], 'rotl+up': [1.5, 0, MAX_TURN_RATE], 'rotr+up': [1.5, 0, -MAX_TURN_RATE],
};
export function permitted(axes: [number, number, number], o: Partial<OrgSettings> | null) {
  const [vx, vy, wz] = axes, c = realCaps(o);
  return vx <= c.real_max_vx && vx >= -c.real_max_vx_back && Math.abs(vy) <= c.real_max_vy && Math.abs(wz) <= c.real_max_wz
    && !(o?.real_no_fast_server_drive && (vx || vy));
}
/** 실기에서 서버 경유 허용(목록 server_drive)·조직 속도 설정을 아직 확인하지 못함 — 그동안 입력은 0(RB-PHONE-REAL-TABLE-FIX, 폰·PC 같은 문구) */
export const REAL_WAIT = '서버 경유 조종 허용·조직 속도 설정을 확인하는 중이라 입력을 0으로 보냅니다.';
const id = (held: Iterable<Tok>) => [...held].sort().join('+');
export const command = (held: Iterable<Tok>) => TABLE[id(held)] ?? TABLE[''];
/** 시뮬(데모 포함) 서버 경유 = 공용 식 contracts/teleop(폰 데모 drive.tsx · 직결 phone.ts · 에이전트 · 리모컨과 같은 식). 실기는 위 고정 명령표 그대로 */
const TOK_KEY: Record<Tok, TeleopKey> = { up: 'forward', down: 'back', left: 'left', right: 'right', rotl: 'turn_left', rotr: 'turn_right' };
const asRec = (o: Partial<OrgSettings> | null) => o as Record<string, unknown> | null;
/** 누른 키 · 단추 → 막대 자리 [전후, 옆, 돌기](teleop keyStick · 화면 손잡이도 이 자리에 그림). 실기는 부호만(고정 표라 끝까지) */
export function tokStick(held: Iterable<Tok>, o: Partial<OrgSettings> | null, sim: boolean): TeleStick {
  const k = [...held];
  if (sim) return keyStick(k.map((t) => TOK_KEY[t]), teleopCaps(asRec(o), true), o?.sim_key_vx as number);
  const d = (a: Tok, b: Tok) => Number(k.includes(a)) - Number(k.includes(b));
  return [d('up', 'down'), d('left', 'right'), d('rotl', 'rotr')];
}
/** 보낼 [vx, vy, wz]: 시뮬 = stickVelocity(tokStick, teleopCaps(설정, 시뮬), deadzone(설정)) · 조합 제한 없음 · 실기 = command(표에 없는 조합 0) */
export function axesOf(held: Iterable<Tok>, o: Partial<OrgSettings> | null, sim: boolean, an?: TeleStick | null): [number, number, number] {
  if (!sim) return command(held);
  // 시뮬 · 데모는 표에 없는 조합(옆 + 돌기 · 앞 + 옆 …)도 막지 않음 — 팀장 결정: 축을 앱이 막지 않고 조합은 정책 몫(반대 키는 keyStick 이 0)
  const k = tokStick(held, o, true), m: TeleStick = an ? [an[0] || k[0], an[1] || k[1], an[2] || k[2]] : k;   // 손잡이가 민 축은 그 기울기(비례), 아니면 키 자리
  // 데드존은 손잡이(아날로그) 축에만. 키 자리(keyStick)는 sim_key_vx 가 되는 자리라 문턱에 먹히지 않게 0 으로(Codex 16a04452 P2-4)
  const caps = teleopCaps(asRec(o), true), va = stickVelocity(m, caps, deadzone(asRec(o))), vk = stickVelocity(m, caps, 0);
  return va.map((v, i) => (an && an[i] ? v : vk[i])).map((v) => Math.round(v * 1e6) / 1e6 || 0) as [number, number, number];
}
/** 상한 검사: 시뮬 = teleopCaps 안 · 실기 = permitted(조직 real_* · 빠른 조종 끔) */
export function allowedAxes(a: [number, number, number], o: Partial<OrgSettings> | null, sim: boolean) {
  if (!sim) return permitted(a, o);
  const [vx, vy, wz] = a, c = teleopCaps(asRec(o), true);
  return vx <= c.max_vx && vx >= -c.max_vx_back && Math.abs(vy) <= c.max_vy && Math.abs(wz) <= c.max_wz;
}
/** 누른 것이 있는데 표에 없는 조합인가 */
export const unknownCombo = (held: Iterable<Tok>) => { const k = id(held); return k !== '' && !(k in TABLE); };
/** 화면 단추 8개(+ 손 뗌 = 0) — 키와 같은 표 */
const PAD: [Tok[], string, string][] = [
  [['rotl', 'up'], '↑+A', `앞+왼쪽 회전 최대 ${MAX_TURN_RATE} rad/s`], [['up'], 'W·↑', '앞 1.5'], [['rotr', 'up'], '↑+D', `앞+오른쪽 회전 최대 ${MAX_TURN_RATE} rad/s`],
  [['left'], '←', '옆 왼쪽 1'], [['down'], 'S·↓', '뒤 1.5'], [['right'], '→', '옆 오른쪽 1'],
  [['rotl'], 'A', `제자리 왼쪽 최대 ${MAX_TURN_RATE} rad/s`], [['rotr'], 'D', `제자리 오른쪽 최대 ${MAX_TURN_RATE} rad/s`],
];
export const TRIAL = '실기 · 서버 경유 시험 · 미검증';
/** 입력 0 안내 — 화면이 보낸 0 일 뿐 로봇 정지 확인이 아니다(F-COM-01: 확인 없이 «멈췄습니다» 금지). 정지 확인은 stopLine 만 */
export const SD_NOTE = {
  blur: '창 초점 빠짐 · 조종 입력 0 · 다시 누르면 이어짐',
  hidden: '창 가려짐 · 조종권 반납 · 조종 시작부터 다시',
  link: '서버 연결 끊김 · 입력 0 전달 모름 · 현장 확인',
  stop: LATCH_LINE,   // STOP 뒤 = 정지 잠금 한 줄(stopcopy 상수 · 로봇 탭 섬과 같은 글 · W176 app-lx 합의)
};
/** 잠금 · 출력 0 · 수평 속도 0 이 이 연결로 보고됨(stopLine 「로봇 정지 확인」 의 몸 쪽 근거 · speed null 은 아님) */
export const restLatched = (s: Live['state']) => s?.connection === 'ONLINE' && s.latched === true && !!s.applied?.length && s.applied.every((v) => v === 0) && s.speed != null && s.speed < 0.05;
/** 사람 STOP 확인 = 서버가 마지막 STOP 을 에이전트가 적용했다고 보고(stop_applied true · 관문 열림) + restLatched. 05 API 「사람 STOP 확인은 true 일 때만」 */
export const stopConfirmed = (s: Live['state']) => stopReach(s) === 'applied' && restLatched(s);
export { stopLine } from './rt';   // STOP 상태 한 줄은 rt 에(앱 오류 안내 화면도 같은 글 · Codex 7cf00b95)
/** 자세 멈춤(app-lx 검토 · 03:48): 일어서기 · 엎드리기 도중 STOP 을 받으면 몸이 그 자리에 붙잡히고 posture.state 는 TRANSITIONING 으로 남음.
 *  posture_result 가 STOPPED(계약 밖 · 서버가 보냄) 또는 FAILED 이면 «바꾸는 중» 이 아니라 멈춤으로 읽는다. 화면 글만 · 명령 · 이동 잠금은 그대로 */
export const POSTURE_HALTED = '자세 멈춤 · 일어서기나 엎드리기로 다시';
export const postureHalted = (s: { posture?: { state?: string | null } | null; posture_result?: { status: string } | null } | null | undefined) =>
  s?.posture?.state === 'TRANSITIONING' && (s.posture_result?.status === 'STOPPED' || s.posture_result?.status === 'FAILED');

/** 자세 단추(11-16): 일어서기·엎드리기 — 계약 ScreenPosture.action 으로 보내고, 결과는 로봇이 보고한 state.posture_result 로 안다 */
export const POSE = {
  up: { act: 'stand_up', name: '일어서기', doing: '일어서는 중…', done: '일어섰습니다.', fail: '일어서지 못했습니다' },
  down: { act: 'stand_down', name: '엎드리기', doing: '엎드리는 중…', done: '엎드렸습니다. 이제 전원을 꺼도 됩니다.', fail: '엎드리지 못했습니다' },
} as const;
type PoseKey = keyof typeof POSE;
const POSE_KEY = { stand_up: 'up', stand_down: 'down' } as const;
/** 로봇이 알린 자세 명령 거부·실패 사유(계약 PostureResult.code)를 쉬운 말로. 모르는 값은 현장 확인 안내 */
const POSE_WHY: Record<string, string> = {
  ROBOT_SLOW: '로봇 응답 느림. 잠시 뒤 다시 누르세요.',
  MOVING: '로봇이 움직이고 있습니다. 멈춘 뒤 다시 누르세요.',
  BUSY: '다른 자세 동작을 하는 중입니다. 끝난 뒤 다시 누르세요.',
  NOT_AUTHORIZED: '조종권이 없습니다. 조종 시작부터 다시 하세요.', AUTHORITY_LOST: '동작 중에 조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.',
  LEASE_CHANGED: '동작 중에 조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.',
  STOPPED: '정지 요청으로 동작을 멈췄습니다. 현장에서 로봇을 확인하세요.', DISCONNECTED: '로봇 연결이 끊겼습니다. 현장에서 로봇을 확인하세요.',
  FEEDBACK_UNAVAILABLE: '로봇이 자세를 알려 주지 않습니다. 현장에서 로봇을 확인하세요.',
  TIMEOUT: '시간 안에 끝나지 않았습니다. 현장에서 로봇을 확인하세요.', SDK_REJECTED: '로봇이 동작을 받지 않았습니다. 잠시 뒤 다시 누르세요.',
  STOOD_NOT_WALKABLE: '로봇은 섰지만 걷기 허용 상태가 아닙니다. 현장에서 로봇 상태를 확인하세요.',
  LOWLEVEL_UNSUPPORTED: '저수준 (START) 제어 중에는 엎드리기만 쓸 수 있습니다.',
  RUNNER_NOT_CONNECTED: 'START 실행기와 아직 연결되지 않았습니다. 리모컨 L2+A 로 엎드리세요.',
  RUNNER_SEND_FAILED: 'START 실행기에 보내지 못했습니다. 리모컨 L2+A 로 엎드리세요.',
  LATCHED: LATCH_LINE,   // 정지 잠금 중 자세 거절(app-lx 01:31 · 동작 ACT_LATCHED 와 같은 글 하나 · W123)
};
/** 20초(POSE_WAIT_MS) 안에 최종 결과가 없을 때 */
export { POSE_LOST } from './actioncopy';
export const poseWhy = (code?: string | null) => POSE_WHY[code ?? ''] ?? '로봇이 동작을 하지 못했습니다. 현장에서 로봇을 확인하세요.';
/** 자세 명령 뒤 이 시간 안에 로봇의 결과 보고가 없으면 «확인하지 못함». 로봇 쪽 동작 시한보다 길게(실기 동작 시간에 맞춰 고치는 값) */
export const POSE_WAIT_MS = 20000;
export const POWER_HINT = '전원을 끄기 전에 엎드리게 하세요.';
/** 잠금 해제 요청 뒤 이 시간 안에 잠금이 안 풀리면 «미확인» */
export const UNLOCK_WAIT_MS = 3000;
/** 에이전트 잠금 해제 거절 사유(contracts UnlockRefused, #213 · agent session/safety core 코드) → 사람 말. 코드 글자는 화면에 내지 않는다(C2 · W147) */
const MOVING_WHY = '로봇이 아직 움직임';
const UNLOCK_WHY: Record<string, string> = {
  GENERATION_MISMATCH: LATCH_LINE, INVALID_GENERATION: LATCH_LINE,   // 그 사이 새 정지 · 잠금은 조종 시작으로 푼다(C6)
  STILL_MOVING: MOVING_WHY, STOP_UNCONFIRMED: MOVING_WHY,
  POLICY_NOT_RUNNING: '엎드린 상태라 로봇이 정지 확인을 못 함',
  STATE_STALE: '로봇 상태가 늦게 와서 풀지 못함 · 연결 확인 뒤 조종 시작',   // app-lx 19:31: 남는 거절은 상태 끊김 하나   // W181 · app-lx ad38c2cb: 엎드림(정책 안 돎)은 「미확인」 이 아니라 이 뜻
  LEASE_UNCONFIRMED: '조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.', LEASE_MISMATCH: '조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.', NO_CONTROLLER: '조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.',
};
export const UNLOCK_WHY_ELSE = '로봇이 잠금을 풀지 않음 · 현장에서 로봇 확인';
/** 거절 사유 한 줄 + 움직임이면 넘은 축 값/기준 */
export function refusedText(r: UnlockRefused | null | undefined) {
  if (!r?.reason) return '';
  const why = UNLOCK_WHY[r.reason] ?? UNLOCK_WHY_ELSE;
  const ax = why === MOVING_WHY ? (r.axes ?? []).map((a) => `${a.axis} ${a.value} ${a.unit} > 기준 ${a.limit} ${a.unit}`).join(', ') : '';
  return `${why}${ax ? ` · ${ax}` : ''}`;
}
/** 서로 다른 컴퓨터의 시각을 빼지 않고, 각 연결에서 측정한 왕복만 표시한다. */
export function ResponseLine({ state: s, screenMs }: { state: Live['state']; screenMs: number | null }) {
  const current = useRef({ state: s, screenMs }); current.current = { state: s, screenMs };
  const [sample, setSample] = useState(current.current);
  useEffect(() => { const timer = setInterval(() => setSample(current.current), 1000); return () => clearInterval(timer); }, []);
  const h = s?.connection === 'ONLINE' ? sample.state?.response_health : null;
  const ms = (value: number | null | undefined) => value == null ? '측정 대기' : `${Math.round(value)} ms`;
  return <div className="lbl mono" data-sd-latency>
    로봇 응답: {h?.last_timed_out ? '0.1초 넘음' : ms(h?.last_ms)}
    {h && h.sample_count > 0 && <> (최근 {h.sample_count}회 중앙값 {h.median_timed_out ? '시간 초과 포함' : ms(h.median_ms)})</>}
    {' · '}로봇 컴퓨터↔서버: {ms(s?.connection === 'ONLINE' ? sample.state?.latency_ms : null)}
    {' · '}서버↔이 화면: {ms(screenMs == null ? null : sample.screenMs)}
  </div>;
}
export function SlowResponse({ health }: { health: NonNullable<Live['state']>['response_health'] }) {
  if (!health?.slow) return null;
  const at = health.last_timeout_at ? new Date(health.last_timeout_at).toLocaleTimeString('ko-KR', { hour12: false }) : '모름';
  return <p className="dv-note" role="status" data-sd-slow>로봇 응답 느림 · 최근 3초 {health.timeout_count}회 · 마지막 {at}</p>;
}
/** 대화상자 밖을 inert(초점·누름 막음) — 대화상자 조상 줄의 형제 모두. 돌려줄 때 원래대로 */
function inertOutside(el: HTMLElement) {
  const done: Element[] = [];
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement)
    for (const x of n.parentElement?.children ?? []) if (x !== n && !x.hasAttribute('inert')) { x.setAttribute('inert', ''); done.push(x); }
  return () => done.forEach((x) => x.removeAttribute('inert'));
}
/** Tab·Shift+Tab 을 대화상자 안에서 돌림 */
function trapTab(e: KeyEv<HTMLElement>) {
  if (e.key !== 'Tab') return;
  const f = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), summary, [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => {
    const closed = el.closest('details:not([open])');
    return !closed || el.tagName === 'SUMMARY' && el.parentElement === closed;
  });
  if (!f.length) return;
  const i = f.indexOf(document.activeElement as HTMLElement);
  e.preventDefault(); f[e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i + 1) % f.length].focus();
}
const CH_NAME: Record<DriveCh, string> = { rgb: '카메라', lidar: '라이다', depth: '깊이' };
/** 조종 화면 큰 화면 고르기 — 채널 셋 + «상자»(라이다 받은 판을 5 cm 상자로, 11-20 RB-UNITREE-LOOK-FIX) */
type Big = DriveCh | 'box';
const BIG_NAME: Record<Big, string> = { ...CH_NAME, box: '상자' };
/** 깊이 범례(W69 · 팀장 12:59): 그림 오른쪽 아래 작은 막대 + 양끝 숫자 「0.2 m」 「5 m」(가까움 → 멂) · 띠는 그림을 다시 칠한 색 목록 그대로(depthcolor DEPTH_GRADIENT).
 *  범위는 받은 프레임의 depth_min_m·depth_max_m(소수 한 자리 · 끝 .0 뺌). 옛 판(W58): 바닥 가운데 긴 한 줄 「가까움 0.2 m ▬ 멂 5 m」 */
export const DepthLegend = ({ range: [a, b] }: { range: [number, number] }) => <div className="dv-depth-legend" aria-label="깊이 색 범례" data-sd-depth-legend>
  <span aria-hidden="true" className="dv-depth-bar" style={{ background: DEPTH_GRADIENT }} /><span className="dv-depth-ends"><span>{`${depthM(a)} m`}</span><span>{`${depthM(b)} m`}</span></span>
</div>;
export type DepthMode = 'over' | 'pure';
/** 겹쳐 보기 · 깊이만 고른 것(화면을 바꿔도 이어 감) */
let depthMode: DepthMode = 'over';
/** 겹쳐 보기 자리(근사): 깊이를 앞 카메라 판 가운데에 빈틈없이 덮어 둠(cover). 두 카메라는 자리 · 방향 · 화각이 달라 정확한 정합이 아님(옛: 화각 비율 87/120 폭 → 잘린 선이 보임 · mai 13:46) */
export const DEPTH_OVER_NOTE = '카메라와 깊이는 자리를 대략 맞춰 겹친 것입니다';
/** 뎁스 그림(W69): 받은 JPEG(서버 TURBO 색)을 거리로 되돌려 고르게 한 뒤(depthcolor) 두 배 크기 canvas 에 부드럽게 늘려 그림. 원래 비율 그대로 칸 안에 다(contain · 카메라 큰 칸과 같은 크기).
 *  under = 앞 카메라 그림이 있으면 기본은 그 위에 옅은 깊이 + 경계선(겹쳐 보기) · 작은 단추로 깊이만. 가장 가까운 곳 「앞 0.4 m」 + 그림 안 작은 표식.
 *  canvas 를 못 쓰면(그리기 실패 · 시험 환경) 받은 그림을 그대로 */
const DEPTH_ALT = '깊이 카메라 · 가까울수록 밝은 주황, 멀수록 어두운 남색';
function DepthPic({ src, range, under, held, dim }: { src: string; range: [number, number]; under?: string; held: boolean; dim?: number }) {
  const cv = useRef<HTMLCanvasElement>(null), [ok, setOk] = useState(false), [ar, setAr] = useState(4 / 3), [car, setCar] = useState(16 / 9);
  const [mode, setMode] = useState<DepthMode>(depthMode), over = mode === 'over' && !!under;
  const [near, setNear] = useState<ReturnType<typeof nearest>>(null);
  const [lo, hi] = range;
  useEffect(() => {
    let live = true;
    const im = new Image();
    im.onload = () => {
      const c = cv.current, w = im.naturalWidth, h = im.naturalHeight;
      if (!live || !c || !w || !h) return;
      setAr(w / h);
      try {
        const off = document.createElement('canvas'); off.width = w; off.height = h;
        const g = off.getContext('2d', { willReadFrequently: true }), o = c.getContext('2d');
        if (!g || !o) return setOk(false);
        g.drawImage(im, 0, 0);
        const d = g.getImageData(0, 0, w, h), fd = depthField(d);
        setNear(nearest(fd, [lo, hi]));
        // 폭 960 px 안팎으로 거리 판 자체를 부드럽게 키운 뒤 그 크기에서 칠함(받은 160 × 120 · 320 × 240 … 어느 것이든): 투명도 테두리 · 0.5 m 윤곽이 칸 모양 계단 없이
        // 그 위 화면 크기까지는 브라우저가 부드럽게(image-rendering auto). 고리(nearest)도 같은 판 · 같은 칸 가운데 좌표
        const up = Math.max(2, Math.ceil(960 / w)), uf = upField(fd, up);
        if (c.width !== uf.w || c.height !== uf.h) { c.width = uf.w; c.height = uf.h; }
        const big = o.createImageData(uf.w, uf.h); paint(uf, big.data, over, [lo, hi]); o.putImageData(big, 0, 0);
        setOk(true);
      } catch { setOk(false); }
    };
    im.src = src;
    return () => { live = false; im.onload = null; };
  }, [src, over, lo, hi]);
  const alt = `${DEPTH_ALT}${held ? ' (마지막 그림)' : ''}`;
  const pick = (m: DepthMode) => { depthMode = m; setMode(m); };
  // --ar = 보이는 판 비율(겹쳐 보기 = 카메라 · 깊이만 = 깊이): 판 자리 · 오른쪽 아래 작은 칸을 그 판 안에 두는 CSS(drive.css · cqh · cqw)가 씀
  // --har = 오른쪽 아래 작은 칸 자리 기준 비율: 카메라 그림이 있으면 두 보기 모두 카메라 판 기준(겹쳐 보기 · 깊이만 바꿔도 작은 칸이 같은 자리 · 리더 13:44)
  return <div className="dv-depth" style={{ ['--ar' as string]: over ? car : ar, ['--har' as string]: under ? car : ar }} data-sd-depth-wrap data-depth-mode={over ? 'over' : 'pure'}>
    <div className="dv-depth-frame" style={{ opacity: dim }}>
      {over && <img className="dv-depth-cam" src={under} alt="" draggable={false} onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth && i.naturalHeight) setCar(i.naturalWidth / i.naturalHeight); }} data-sd-depth-cam />}
      <div className="dv-depth-area" style={over ? { ['--kr' as string]: car / ar } : undefined}>
        <img src={src} alt={alt} draggable={false} hidden={ok} data-sd-depth />
        <canvas ref={cv} role="img" aria-label={alt} hidden={!ok} data-sd-depth-canvas />
        {ok && near && <i className="dv-depth-mark" style={{ left: `${(near.x * 100).toFixed(1)}%`, top: `${(near.y * 100).toFixed(1)}%` }} aria-hidden="true" data-sd-depth-mark />}
      </div>
    </div>
    <div className="dv-depth-hud" data-sd-depth-hud>
      {ok && near && <b className="dv-depth-near" data-sd-depth-near>{`앞 ${depthM(near.m)} m`}</b>}
      {under && <div className="dv-depth-mode" role="group" aria-label="깊이 보기" title={DEPTH_OVER_NOTE} data-sd-depth-mode>
        <button type="button" aria-pressed={over} onClick={() => pick('over')}>겹쳐 보기</button><button type="button" aria-pressed={!over} onClick={() => pick('pure')}>깊이만</button></div>}
      <DepthLegend range={range} />
    </div>
  </div>;
}

/** 새 깊이 그림(W122 · depth_v2 · 시안 #s2): 서버가 이미 색칠한 그림(Spectral_r)을 그대로 · 원래 비율로 칸 안에 다(contain · DepthPic 과 같은 판).
 *  거리 점(D435i)마다 그 자리에 작은 「1.8 m」 · 범례 · 겹쳐 보기 · 「앞 N m」 없음(v2 는 색이 거리 눈금이 아님)
 *  0 m 로 보일 점(0.05 m 아래 · 반올림 0)은 그리지 않음(W178 · 가짜 「0 m」 금지) */
const DEPTH_V2_ALT = '깊이 그림 · 숫자는 그 자리까지 거리';
function DepthV2Pic({ src, pts, held, dim }: { src: string; pts: DepthPt[]; held: boolean; dim?: number }) {
  const [wh, setWh] = useState<[number, number]>([4, 3]);
  const alt = `${DEPTH_V2_ALT}${held ? ' (마지막 그림)' : ''}`;
  return <div className="dv-depth" style={{ ['--ar' as string]: wh[0] / wh[1], ['--har' as string]: wh[0] / wh[1] }} data-sd-depth-wrap data-depth-mode="v2">
    <div className="dv-depth-frame" style={{ opacity: dim }}>
      <div className="dv-depth-area">
        <img src={src} alt={alt} draggable={false} onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth && i.naturalHeight) setWh([i.naturalWidth, i.naturalHeight]); }} data-sd-depth data-held={held ? '' : undefined} />
        {pts.map((p, k) => { const at = depthM(p.m) !== '0' && depthPtAt(p, wh[0], wh[1]); return at && <b key={k} className="dv-depth-pt" style={{ left: `${(at[0] * 100).toFixed(1)}%`, top: `${(at[1] * 100).toFixed(1)}%` }} data-sd-depth-pt>{`${depthM(p.m)} m`}</b>; })}
      </div>
    </div>
  </div>;
}

/** 서버 경유 조종 패널을 붙일 수 있음: 서버 목록 server_drive_allowed(담당·기체번호·서버 전체 스위치·로봇 연결을 서버가 자동 확인, #323) + PC 웹 + 내 실기(총괄은 모든 실기 · 11/28).
 *  시뮬 · 데모 로봇(r.sim === true)은 서버가 server_drive_allowed 를 늘 거짓으로 준다(실기 전용 값) · 연결은 r.online. 사용자 시뮬은 simDriveOk(총괄도 남의 시뮬은 막힘), 데모 로봇은 실기와 같은 담당 · 총괄 take 흐름(W57 · mai 11:24). 조종권 · 인증 · 주인은 서버 WS 가 다시 본다 */
const linked = (r: Robot) => (r.sim === true ? r.online : !!r.serverDrive);
export const canDrive = (c: Pick<Ctx, 'user' | 'phone'>, r: Robot) => linked(r) && !c.phone && !inApp()
  && (r.sim === true && r.demo !== true ? simDriveOk(r, c.user.id) : r.owner === c.user.id || (c.user.role === 'ORG_ADMIN' && (leaseNow(r) === 'take' || !!rt.get(r.id).lease || !serverTakes())));
   // 사용자 시뮬: 담당 또는 서버 take(결정 81) · 데모 로봇은 실기 갈래(W57 · mai 11:24). 실기: 담당, 또는 총괄 + 서버 take(아무도 안 쥠) · 이미 쥔 조종권. none = 누를 것 없음(쥔 사람 있음 · 넘기는 중 · s20)이라 총괄도 바로 조종 아님
   // 옛 서버(take 를 한 번도 안 보냄 · serverTakes 거짓)는 옛 규칙: 총괄은 서버가 허용한 실기면 바로(Codex D11 P1 · 18:02)
   // 실기는 take 여도 server_drive_allowed 거짓이면 linked 에서 막힘(서버 PHONE_DIRECT_REQUIRED · FIELD_APPROVAL_REQUIRED · 쉬운 글은 rt TEXT)
/** 이 로그인 세션(사용자·세션 취소 신호)에서 한 번이라도 canDrive 였던 로봇 id — RB-PC-DRIVE-OFFLINE. 사용자가 바뀌거나 로그아웃(세션 신호 끝남)하면 비운다(RB-PC-DRIVE-OFFLINE-FIX) */
let drove = { user: '', cancel: undefined as AbortSignal | undefined, ids: new Set<string>() };
const droveIds = (c: Pick<Ctx, 'user' | 'cancel'>) => {
  if (drove.user !== c.user.id || drove.cancel !== c.cancel || c.cancel?.aborted) drove = { user: c.user.id, cancel: c.cancel, ids: new Set() };
  return drove.ids;
};
/** 세 칸 조종 화면을 둘 로봇(RB-PC-DRIVE-OFFLINE 11-19): 지금 canDrive, 또는 한 번 canDrive 였고 서버가 막는 까닭이 «로봇 연결 없음»(AGENT_OFFLINE) 하나뿐
 *  (담당·기체번호·서버 스위치는 그대로 맞음 — 서버 목록 server_drive_blocked). 조종 가능 여부는 여전히 canDrive·연결 상태가 정한다 */
export const keepDrive = (c: Pick<Ctx, 'user' | 'phone' | 'cancel'>, r: Robot) => {
  const ids = droveIds(c);
  if (canDrive(c, r)) return ids.add(r.id), true;
  const b = r.serverDriveBlocked;
  return ids.has(r.id) && b?.length === 1 && b[0] === 'AGENT_OFFLINE' && canDrive(c, { ...r, serverDrive: true });
};

/** 조종 논리 하나(조종권·키·누름 단추·deadman 0·STOP·잠금 해제·자세) — 작은 패널(ServerDrive)과 PC 로봇 탭 세 칸 화면(pcdrive.tsx)이 같이 쓴다.
 *  한 화면에 하나만 붙인다(키·조종권이 하나). esc = Esc 를 눌렀을 때(패널의 전체화면 닫기) */
/** lent: 담당 아닌 사람이 허가로 쥔 조종권(D11 A) — 「내 로봇만」 막음 대신 서버 관문(server_drive_blocked)만 까닭으로 */
/** 고정 속도 측정(조정 18:36 · mai 결정): 정한 옆 속도 vy 를 MEAS_MS 동안 보통 조종과 같은 cmd 틱(CMD_MS)으로 그대로 보낸다.
 *  보내는 곳은 늘 이 훅의 send 하나(로봇마다 보내는 길 하나 · seq 는 rt 가 올림). 조직 상한 · 손잡이 곡선을 거치지 않는다(서버 자름은 서버 몫).
 *  끝 = 시간(done) · 다른 키 · 단추 · 손잡이 입력(input) · Space · STOP · 잠금 · 끊김 · 조종권 잃음(stop). 끝나면 다음 틱부터 0 */
export const MEAS_MS = 10_000, MEAS_VY = [0.1, -0.1, 0.15, -0.15] as const, MEAS_KEEP = 20;
export type MeasEnd = 'done' | 'input' | 'stop' | 'neutral';
/** 조정 21:03 · app-lx: 에이전트가 입력 공백(deadman) 뒤 need_neutral 을 세우면 state.safety_reason = 'NEED_NEUTRAL'. 정확한 0 이 와야 풀림 — 웹은 누르는 동안 0 을 끼워 넣지 않고 사람에게 떼게 함 */
export const NEED_NEUTRAL = '손을 떼고 다시 누르세요';
export const needNeutral = (s: unknown) => (s as { safety_reason?: string | null } | null | undefined)?.safety_reason === 'NEED_NEUTRAL';
// 입력 끊김(0.3 s · deadman) 뒤 NEED_NEUTRAL 은 로봇이 그 자리에 서기만 하고 잠그지 않음 = 화면 글 없음(팀장 23:15 · W115 · 옛 조정 21:26 의 「손을 떼고 다시 누르세요」 줄 뺌). 측정 기록의 끝 까닭에만 남김
export type MeasRec = { vy: number; inCap: boolean; start: string; end: string | null; startMs: number; endMs: number | null; n: number; how: MeasEnd | null };
const measRecs: MeasRec[] = [];
/** 이 탭에서 남긴 측정 기록(마지막 MEAS_KEEP 개 · 메모리만 · fieldlog 는 측정 페이지 몫) */
export const measLog = (): MeasRec[] => measRecs.map((x) => ({ ...x }));
export const MEAS_WAIT = '조종 중이고 잠금이 풀렸으며 누른 입력이 없을 때만 측정합니다.';
export const MEAS_SERVER = '서버가 측정 값을 아직 받지 않습니다', MEAS_ROBOT = '이 로봇은 측정 값을 아직 받지 않습니다', MEAS_REAL = '실기는 서버가 측정 값을 아직 받지 않습니다';
/** 측정 단추 관문 한 곳('' = 누를 수 있음).
 *  사용자 시뮬(데모 로봇은 실기 갈래 · W57): 서버가 조직 시뮬 상한 안 값을 그대로 받는다(screen_cmd_axes_ok · app-lx 19:29) → 보통 조종과 같은 allowedAxes([0, vy, 0]) 만 · 넘으면 그 단추만 잠금.
 *  실기: 서버 server_drive 는 측정판 전 vy 0 · ±1.0 밖을 400 + STOP → 세션 features.measure_vy(on) · 로봇별 칸(robotOk) · 실기 잠금(MEAS_REAL) 셋을 모두 지나야 함. 지금은 MEAS_REAL 이 늘 잠금 */
/** 로봇별 측정 신호: 서버 RobotSummary.measure_vy(→ Robot.measureVy · 없으면 false · app-lx 19:33 · 9d65e3ca) */
export const measRobotOk = (r: Pick<Robot, 'measureVy'>) => r.measureVy === true;
export const measWhy = (vy: number, o: Partial<OrgSettings> | null, sim: boolean, on: boolean, robotOk: boolean): string => {
  if (sim) return allowedAxes([0, vy, 0], o, true) ? '' : `속도 상한 (${teleopCaps(asRec(o), true).max_vy} m/s) 을 넘음`;
  if (!on) return MEAS_SERVER;
  if (!robotOk) return MEAS_ROBOT;
  return MEAS_REAL;
};
const hms = (ms: number) => { const d = new Date(ms), p = (n: number) => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
/** 화면 한 줄: 「vy +0.10 · 18:52:03 ~ 18:52:13 · 보낸 cmd 200 개」(끝나기 전 「~ 측정 중」 · 일찍 끝나면 까닭) */
export const measLine = (m: MeasRec) => `vy ${signed(m.vy)} · ${m.inCap ? '상한 안' : '상한 넘음'} · ${m.start} ~ ${m.end ?? '측정 중'} · 보낸 cmd ${m.n} 개${m.how === 'input' ? ' · 입력으로 끝남' : m.how === 'stop' ? ' · 정지로 끝남' : m.how === 'neutral' ? ` · ${NEED_NEUTRAL}` : ''}`;

/** stopText = STOP 뒤 입력 0 안내(화면마다 상태 줄 자리가 달라 바꿔 씀 · 로봇 탭은 빈 글 = 안내 없음 · 섬 정지 줄 하나 · W128) */
/** isle = 로봇 탭(섬이 끊김 경고 DRIVE_CUT 를 pushIsland 로 따로 냄 → notes 에 같은 글을 다시 넣지 않음 · W115) */
export function useServerDrive(c: Pick<Ctx, 'user'>, r: Robot, esc?: { current: () => void }, lent = false, stopText: string = SD_NOTE.stop, isle = false) {
  const stopNoteText = useRef(stopText); stopNoteText.current = stopText;
  const settings = useTuneSettings(), settingsRef = useRef(settings); settingsRef.current = settings;
  // got = 이 화면이 조직 설정을 받음(그리고 지금 공용 설정이 검증된 객체 — simTune(null) 로 비면 못 받음). 받기 전(앞 화면이 남긴 값 포함)·못 받으면 입력은 0 — 기본 상한 1.5 로 보내 서버가 거절·STOP 하지 않게(폰 drive.tsx 와 같게)
  const [got, setGot] = useState(false), gotRef = useRef(got); gotRef.current = got;
  const l = useLive(r.id), link = rt.link().at, mine = !!l.lease, s = l.state;
  const mineAt = useRef(mine); mineAt.current = mine;   // 창 이벤트 때의 조종권(rt 가 가려짐에서 먼저 반납해도 그 직전 값)
  const [on, setOn] = useState(''), [why, setWhy] = useState('');
  // 시뮬 · 데모 = 공용 식(teleop · 시뮬 천장 · 조합 막지 않음) · 실기 = 고정 명령표. 데모 몸도 MuJoCo 시뮬이고 서버는 데모 cmd 를 시뮬 상한으로 본다(realtime screen_cmd_axes_ok):
  // 예전(W57)처럼 데모에 실기 표를 쓰면 위+왼쪽(대각선)은 표에 없어 0, 옆 1 m/s · 돌기 2.5 rad/s 는 서버가 400 으로 거절했다(팀장 12/02 15:20 「대각선이 안 된다」). 폰 drive.tsx simIn 과 같음
  const sim = !!r.sim;
  const measSim = sim && r.demo !== true;   // 고정 속도 측정 관문은 그대로: 데모는 실기와 같은 관문(W57 · 측정 값은 실기 몸 확인용)
  const [asked, setAsked] = useState<number | null>(null);   // asked = 잠금 해제 요청을 보낸 때(rt.now)
  // 누른 것(입력 세대 — rt inputGen): 물리 키(e.code)·화면 단추 포인터(pointerId)마다 누른 순간의 세대. 지금 세대가 아닌 것이 남아 있으면 명령 0
  const [g] = useState(inputGen), keys = useRef(new Map<string, number>()), pads = useRef(new Map<number, { n: number; t: Tok[]; el: HTMLElement; an?: TeleStick }>());
  // 걷기 모드(u03): 누른 키 · 단추가 있거나 로봇이 0 아닌 명령을 적용 중이면 «움직이는 중» · 보내지 않고 까닭
  const gait = useGait(r.id, () => keys.current.size + pads.current.size > 0 || !!rt.get(r.id).state?.applied?.some((v) => v !== 0), !r.sim), gaitRef = useRef(gait.press); gaitRef.current = gait.press;
  /** 화면이 Shift+1~4 를 가로챔(로봇 탭 PC: 시안 u4_7 확인 창을 먼저 연다) · 비어 있으면 바로 보냄(폰 · 옛 화면) */
  const gaitAsk = useRef<((g: GaitName) => void) | null>(null);
  // pose = 내가 보낸 자세 명령(결과가 올 때까지 두 단추 잠금), prev = 누를 때 보이던 앞 결과(같은 것을 내 결과로 읽지 않게)
  const [pose, setPose] = useState<{ k: PoseKey; prev: string | null; at: number } | null>(null), [poseMsg, setPoseMsg] = useState('');
  const posture = s?.posture?.state ?? null, res = s?.posture_result ?? null;
  // «실행 중» 보고도 요청마다 POSE_WAIT_MS 까지만 믿는다(REVIEW-365 B1: 최종 결과가 안 오면 단추가 영영 잠김). 내 요청이면 누른 때부터, 아니면 처음 본 때부터 — 250 ms 틱이 다시 그린다
  const run = useRef<{ id: string; at: number } | null>(null);
  if (res?.status === 'RUNNING' && run.current?.id !== res.request_id) run.current = { id: res.request_id, at: pose && res.request_id !== pose.prev ? pose.at : rt.now() };
  const running = res?.status === 'RUNNING' && rt.now() - run.current!.at < POSE_WAIT_MS ? POSE_KEY[res.action] : null;
  const lost = res?.status === 'RUNNING' && !running ? `${POSE[POSE_KEY[res.action]].fail} · ${POSE_LOST}` : '';
  const halted = !pose && !running && postureHalted(s);
  const poseNow: PoseKey | null = pose?.k ?? running, shifting = !!poseNow || posture === 'TRANSITIONING' || s?.action_result?.status === 'RUNNING';
  // 이동은 어느 자세 · 걷기 모드 · 제어에서도 엶(팀장 12/01 00:09 · 로봇 쪽이 판단). 자세 명령 · 동작이 도는 중(shifting)만 잠금. STOP 은 따로라 늘 살아 있다
  // off = 로봇 연결 끊김(서버 목록 허용 꺼짐 — 보통 AGENT_OFFLINE · 시뮬은 목록 연결 끊김, 또는 state OFFLINE). 어느 쪽이 먼저 와도 이동 잠금(RB-PC-DRIVE-OFFLINE-FIX)
  // lent(허가로 쥔 조종권): 기체 관문(server_drive_allowed)은 보는 사람마다 같아 쥔 사람을 끊지 않는다 — 막힘은 서버가 cmd 를 거절하고 까닭은 server_drive_blocked(lead 07:32)
  const off = (lent ? false : !linked(r)) || (!!s && s.connection !== 'ONLINE');
  // 끊김을 본 뒤 «조종 시작»을 새로 누르기 전 = 그 전에 보낸 조종권 요청은 무효. 늦게 승인이 와도 바로 반납·이동 잠금(RB-PC-DRIVE-OFFLINE-FIX2)
  // 같은 조종권으로 다시 붙음(mai 12/01 01:35 · W123): 끊길 때 쥐고 있던 조종권(keep)이 다시 붙은 뒤에도 같으면 잠그지 않고 반납하지 않음 →
  //  끊길 때 · 다시 붙을 때 입력 세대를 올려(zero) 손을 한 번 뗀 뒤(중립 한 번)부터 이어 조종. 조종권이 바뀌었거나 끊긴 동안 받은 조종권은 옛 규칙(stale) 그대로
  const keep = useRef<string | null>(null), stale = useRef(false);
  if (off) { if (mine && (keep.current === null || keep.current === l.lease)) keep.current = l.lease; else stale.current = true; }
  else if (keep.current !== null && keep.current !== l.lease) keep.current = null;
  // 총괄이 회수로 쥔 남의 실기(lent) · 서버 조종 허용 꺼짐: 조종권 · 돌려주기는 그대로, 이동 · 동작 입력은 막음(Codex P2 400be3ff · 담당자 길과 같게 까닭은 server_drive_blocked)
  const gated = lent && !r.sim && !r.serverDrive && c.user.role === 'ORG_ADMIN';   // 데모 로봇도 빼 둠: 서버가 시뮬 · 데모에 server_drive_allowed 를 늘 거짓으로 줘(실기 전용 값) 데모 회수가 막히지 않게(W57)
  const ready = !gated && !off && !stale.current && mine && link === 'open' && s?.connection === 'ONLINE' && s.latched === false && !l.busy && !shifting;
  const readyRef = useRef(ready); readyRef.current = ready;
  const sync = () => g.sync(r.id, [settingsRef.current, readyRef.current]);
  /** 지금 세대에 누른 것. 앞 세대에 누른 키·단추가 아직 눌려 있으면 null(→ 0) */
  const pressed = (): Set<Tok> | null => {
    const n = sync(), out = new Set<Tok>();
    for (const [c, x] of keys.current) { if (x !== n) return null; out.add(KEY[keyCode(c)]); }
    for (const p of pads.current.values()) { if (p.n !== n) return null; p.t.forEach((t) => out.add(t)); }
    return out;
  };
  /** 지금 세대 손잡이 기울기 합 [전후, 옆, 돌기](시뮬 비례용) · 없으면 null */
  const analog = (): TeleStick | null => {
    const n = sync(), a: TeleStick = [0, 0, 0]; let any = false;
    for (const p of pads.current.values()) if (p.n === n && p.an) { any = true; p.an.forEach((v, i) => { a[i] = Math.max(-1, Math.min(1, a[i] + v)); }); }
    return any ? a : null;
  };
  // 고정 속도 측정: 지금 도는 측정(at = rt.now 시작 · rec = 기록 한 줄) · 화면 다시 그림용 판
  const measOn = useSyncExternalStore(measureFeature.sub, measureFeature.get);
  const meas = useRef<{ vy: number; at: number; rec: MeasRec } | null>(null), [measNow, setMeasNow] = useState<MeasRec | null>(null);
  const endMeas = (how: MeasEnd) => {
    const m = meas.current; if (!m) return false;
    meas.current = null; const t = Date.now();
    Object.assign(m.rec, { end: hms(t), endMs: t, how });
    setMeasNow({ ...m.rec });
    return true;
  };
  /** 틱과 즉시 전송이 같이 쓰는 한 길: 명령 공백(GAP_MS) 검사로 세대를 맞춘 뒤 보낸다(RV-426 ③) */
  const send = () => {
    const m = meas.current;
    if (m) {   // 측정 중: 같은 틱 · 같은 rt.cmd 로 [0, vy, 0] 그대로. 끝나면 아래 보통 길이 0 을 보낸다
      const t0 = pressed();
      if (!t0 || t0.size) endMeas('input');
      else if (rt.now() - m.at >= MEAS_MS) endMeas('done');
      else if (!readyRef.current || !rt.get(r.id).lease) endMeas('stop');
      else if (needNeutral(rt.get(r.id).state)) { endMeas('neutral'); setWhy(NEED_NEUTRAL); }
      else { g.tick(r.id); rt.cmd(r.id, [0, 0], m.vy, false, SCREEN_CMD_SOURCE); m.rec.n++; setMeasNow({ ...m.rec }); return; }   // 측정 단추 = 화면 입력(W57)
    }
    g.tick(r.id);
    const t = pressed(), cmd = t && readyRef.current && gotRef.current && isSettings(settingsRef.current) ? axesOf(t, settingsRef.current, sim, sim ? analog() : null) : TABLE[''];
    // 말 이동(A6): 손 입력이 없을 때만 그 축 · 손 입력이 오면 버림. 상한 검사는 같은 allowedAxes
    if (t?.size) dropVoiceDrive(r.id);
    const v = t && !t.size && readyRef.current && gotRef.current && isSettings(settingsRef.current) ? voiceAxes(r.id, g.current) : null, pick = v ?? cmd;
    // 입력 장치(서버 입력 장치별 끄기 · W57 · padkeys inputSource): 조이스틱 키 = joystick · 화면 손잡이 · 단추 = SCREEN_CMD_SOURCE · 자판 키 = keyboard · 말 이동 = VOICE_CMD_SOURCE
    const n = sync(), src = v ? VOICE_CMD_SOURCE : t?.size ? inputSource([...keys.current].filter(([, x]) => x === n).map(([c]) => c), [...pads.current.values()].some((p) => p.n === n && p.t.length > 0)) : undefined;
    const [vx, vy, wz] = allowedAxes(pick, settingsRef.current, sim) ? pick : TABLE['']; rt.cmd(r.id, [vx, wz], vy, !t, src);
  };
  /** 누름이 바뀜: 그리고 바로 한 번 보낸다(뗀 그 자리에서 0) */
  const changed = () => { setOn(id(pressed() ?? [])); if (rt.get(r.id).lease) send(); };
  /** 0 으로: 입력 세대를 올려 지금 누른 것을 모두 앞 세대로 — 떼고 새로 눌러야 움직인다. 바로 보낸다 + 안내 */
  const zero = useRef((note = '') => { endMeas('stop'); dropVoiceDrive(r.id); g.bump(); changed(); if (note) setWhy(note); }).current;
  /** STOP 입력 0: 안내 글을 STOP 글로 바꿈(빈 글이면 지움 · 로봇 탭은 섬 정지 줄이 말함 · W128) */
  const stopZero = () => { zero(); setWhy(stopNoteText.current); };
  /** 측정 중 다른 입력(키 · 단추 · 손잡이): 측정을 끝내고 0 · 그 입력은 앞 세대로 적어 뗄 때까지 0(바로 움직이지 않게) */
  const cutMeas = () => { if (!meas.current) return false; endMeas('input'); g.bump(); changed(); return true; };
  /** 고정 속도 측정 시작(총괄 화면만 단추를 그림) */
  const measure = (vy: number) => {
    const t = pressed();
    const gate = measWhy(vy, settingsRef.current, measSim, measureFeature.get(), measRobotOk(r));
    if (gate) { setWhy(gate); return; }   // 실기 · 상한 넘음 = 보내지 않음
    if (meas.current || !readyRef.current || !gotRef.current || !isSettings(settingsRef.current) || !rt.get(r.id).lease || !t || t.size || keys.current.size || pads.current.size) { setWhy(MEAS_WAIT); return; }
    const w = Date.now(), rec: MeasRec = { vy, inCap: allowedAxes([0, vy, 0], settingsRef.current, measSim), start: hms(w), end: null, startMs: w, endMs: null, n: 0, how: null };
    measRecs.push(rec); if (measRecs.length > MEAS_KEEP) measRecs.splice(0, measRecs.length - MEAS_KEEP);
    meas.current = { vy, at: rt.now(), rec }; setWhy(''); setMeasNow({ ...rec });
    send();
  };   // 0 으로 = 말 이동도 버림
  /** 누른 순간의 세대 — 공백 검사를 먼저(공백 뒤 새 누름은 새 세대) */
  const now = () => { g.tick(r.id); return sync(); };
  // 잠긴 동안·상한 밖 단추도 키처럼 누른 세대를 적는다(RV-426 ④) — 명령은 ready·permitted 일 때만 나간다
  const press = (e: PointerEvent<HTMLButtonElement>, t: Tok[]) => {
    const cut = cutMeas();
    e.currentTarget.setPointerCapture?.(e.pointerId); pads.current.set(e.pointerId, { n: cut ? -1 : now(), t, el: e.currentTarget });
    if (readyRef.current && allowedAxes(axesOf(t, settingsRef.current, sim), settingsRef.current, sim)) setWhy(''); changed();
  };
  const lift = (p: number) => { if (pads.current.delete(p)) changed(); };
  /** 손잡이(시안 u4 조이스틱): 끄는 동안 방향이 바뀌면 같은 누름 세대로 바꾸고, 빈 방향이면 놓음 */
  const stick = (p: number, el: HTMLElement, t: Tok[], an?: TeleStick) => {
    const was = pads.current.get(p);
    if (!t.length) return lift(p);
    const cut = cutMeas();
    if (was && id(was.t) === id(t)) { if (sim && an && was.an?.join() !== an.join()) { was.an = an; if (rt.get(r.id).lease) send(); } return; }   // 시뮬: 같은 방향이어도 기울기가 바뀌면 다시 보냄
    pads.current.set(p, { n: cut ? -1 : was ? was.n : now(), t, el, an });
    const q = pressed();   // 키와 같은 까닭 한 줄(손잡이 옆걸음 · 상한 · 표 밖 조합)
    if (readyRef.current && q && !sim && unknownCombo(q)) setWhy(COMBO_BLOCK);
    else if (readyRef.current && q && !allowedAxes(axesOf(q, settingsRef.current, sim), settingsRef.current, sim)) setWhy(axesOf(q, settingsRef.current, sim)[1] ? SIDE_BLOCK : '조직 속도 상한을 넘는 명령입니다.');
    else if (readyRef.current) setWhy('');
    changed();
  };
  /** 누른 단추가 사라짐(작게 보기·전체화면 전환 등 — 놓음을 못 받음): 그 포인터를 지우고 세대 +1(RV-426 ⑥) */
  const gone = (el: HTMLElement) => { let hit = false; for (const [p, x] of pads.current) if (x.el === el) { pads.current.delete(p); hit = true; } if (hit) zero(); };

  useEffect(() => { setGot(false); const stop = new AbortController(); api.settings(stop.signal).then((o) => { if (isSettings(o)) { simTune(o); setGot(true); } }, () => {}); return () => stop.abort(); }, [r.id]);
  useEffect(() => { if (keys.current.size || pads.current.size) zero('조직 속도 설정이 바뀌어 입력을 0으로 보냈습니다. 다시 누르세요.'); }, [settings]);
  useEffect(() => rt.watch(r.id), [r.id]);   // 이 패널이 열린 동안만 조종권을 쥔다(닫으면 반납 — rt)
  useFeedClock();   // 마지막 응답 ms·신호 멈춤
  // 50 ms 마다(0 포함 — 조종권 심장 박동 겸). 잠금·넘김 중 0 과 새 중립은 rt.cmd 가 지킨다
  useEffect(() => {
    if (!mine) return;
    const i = setInterval(send, CMD_MS), un = rt.driving(r.id);   // 도는 동안 rt keep 0 은 쉼
    return () => { clearInterval(i); un(); };
  }, [mine, r.id]);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Escape') { cutMeas(); return esc?.current(); }
      if (metaCut(e)) return cut();   // Cmd 동안은 keyup 이 안 올 수 있다 — 적은 키를 지우고 세대 +1(RV-429 ③)
      const t = KEY[keyCode(e.code)], k = keys.current;
      // 글 입력 중·반복(e.repeat)은 새 누름이 아니다 — 모르는 키면 앞 세대로 적어 뗄 때까지 0
      if (typing(e.target) || e.repeat) { if (t && !k.has(e.code)) { k.set(e.code, -1); changed(); } return; }
      if (e.code !== 'Space' && cutMeas()) return;   // 측정 중 다른 키 = 측정 끝 · 0. 그 키는 적지 않아 다시 눌러야 움직임(반복 keydown 은 위에서 앞 세대로) · Space 는 아래 정지 길
      const gk = gaitKey(e); if (gk) { e.preventDefault(); (gaitAsk.current ?? gaitRef.current)(gk); return; }   // Shift+1~4 걷기 모드 · 이동 키가 아님(입력칸 · 반복은 위에서 거름)
      if (e.code === 'Space') return stopZero();   // STOP 은 App 머리줄이 보낸다 · 여기는 입력만 먼저 0
      if (!t) return;
      if (!e.ctrlKey && !e.altKey) e.preventDefault();   // Ctrl·Alt 조합도 같은 누름으로 적는다(브라우저 단축키는 막지 않음)
      k.set(e.code, now());   // 잠긴 동안 누른 것도 적는다 — 해제(ready)되면 세대가 올라 앞 세대가 된다
      const p = pressed();
      if (readyRef.current && p && !sim && unknownCombo(p)) { changed(); setWhy(COMBO_BLOCK); return; }
      if (readyRef.current && p && !allowedAxes(axesOf(p, settingsRef.current, sim), settingsRef.current, sim)) { changed(); setWhy(axesOf(p, settingsRef.current, sim)[1] ? SIDE_BLOCK : '조직 속도 상한을 넘는 명령입니다.'); return; }
      if (readyRef.current) setWhy(''); changed();
    };
    const up = (e: KeyboardEvent) => { if (metaCut(e)) cut(); else if (keys.current.delete(e.code)) changed(); };
    const cut = () => { if (keys.current.size) { keys.current.clear(); zero(); } };
    // 창 밖에서 뗀 키는 keyup 이 안 온다 — 적은 키를 모두 지우고 세대 +1(앞 세대는 이미 무시되므로 지워도 안전, RV-426 ⑦)
    // 안내 글은 이 로봇 조종권을 쥐고 있을 때만(팀장 12/02 14:30 A1: 조종하지 않는 시뮬에 「창 초점 빠짐 · 조종 입력 0」 이 남아 알 수 없는 알림이 됨). 입력 0 과 세대 +1 은 늘
    const held = () => mineAt.current || !!rt.get(r.id).lease;
    const blur = () => { const had = held() && (keys.current.size > 0 || pads.current.size > 0); keys.current.clear(); zero(had ? SD_NOTE.blur : ''); };
    const hide = () => { if (document.visibilityState === 'hidden') { const had = held(); keys.current.clear(); zero(had ? SD_NOTE.hidden : ''); } };
    // 포인터 놓음은 창 전체에서도 받는다(단추가 사라져 캡처를 잃어도 — RV-426 ⑥)
    const pup = (e: Event) => lift((e as globalThis.PointerEvent).pointerId);
    addEventListener('keydown', down, true); addEventListener('keyup', up, true); addEventListener('blur', blur); document.addEventListener('visibilitychange', hide);
    addEventListener('pointerup', pup, true); addEventListener('pointercancel', pup, true);
    return () => {
      removeEventListener('keydown', down, true); removeEventListener('keyup', up, true); removeEventListener('blur', blur); document.removeEventListener('visibilitychange', hide);
      removeEventListener('pointerup', pup, true); removeEventListener('pointercancel', pup, true);
      zero();
    };
  }, []);
  useEffect(() => { if (!ready) zero(); }, [ready]);   // 움직일 수 없게 되면 누른 것을 버린다(자동 재개 없음)
  // 로봇 끊김: 0 을 보내고 누른 것은 앞 세대로(쥔 조종권은 그대로 · 같은 조종권으로 다시 붙으면 손을 한 번 뗀 뒤 이어 조종 · mai 01:35).
  //  다시 붙을 때도 세대를 올려 끊긴 동안 누른 키가 바로 움직이지 않게. 끊긴 동안 받은 조종권(stale)은 옛 규칙대로 반납
  const wasOff = useRef(off);
  useEffect(() => { const flip = wasOff.current !== off; wasOff.current = off; if (!mine) return; if (stale.current) { zero(); rt.release(r.id); } else if (flip) zero(); }, [off, mine]);
  // 조종 중 소켓이 닫힘(rt cutWhy link) = 일반 끊김 글 대신 「연결 끊김 · 조종 끝」(로봇 탭은 섬 경고 한 번 · 이 글은 섬에 다시 쓰지 않음 · W115 후속). 쥐지 않았으면 일반 글 그대로
  useEffect(() => { if (link === 'lost' || link === 'denied') zero(rt.get(r.id).cutWhy === 'link' ? DRIVE_CUT : link === 'lost' ? SD_NOTE.link : ''); else if (link === 'open') setWhy((w) => (w === SD_NOTE.link ? '' : w)); }, [link]);   // 서버가 돌아오면 「서버 연결 끊김 · 입력 0 전달 모름」 은 지난 일 → 지움(W160 · GATE 9e80e0c7 복귀 뒤 남음)   // 거부(denied)는 거부 줄 하나 · 「서버 연결 끊김 …」 은 진짜 끊김만(W133 · mai 03:14)
  useEffect(() => { if (l.stop) stopZero(); }, [l.stop?.n]);   // 머리줄 STOP·Space 도
  useEffect(() => { if (!mine && stopNoteText.current) setWhy((w) => (w === stopNoteText.current ? '' : w)); }, [mine]);   // 조종권을 놓으면 STOP 입력 0 안내(「잠금을 푼 뒤 다시 누르세요」)는 할 일이 아님 → 지움(W44 · 실서버 K-06 「조종 끝내기」 뒤 남음). 다른 까닭 글은 그대로
  useEffect(() => { if (s?.latched !== true || !mine) setAsked(null); }, [s?.latched, mine]);   // 풀렸거나 조종권이 없으면 해제 대기 끝
  useEffect(() => { if (l.notice) setAsked(null); }, [l.notice]);
  useEffect(() => {
    if (!pose || !res || res.request_id === pose.prev || res.action !== POSE[pose.k].act || res.status === 'RUNNING') return;
    // 저수준: 실행기에 보냄은 자세 완료가 아니다 (전원 꺼도 된다고 쓰지 않음)
    if (res.status === 'SUCCEEDED' && res.code === 'RUNNER_SENT') { setPose(null); setPoseMsg('START 실행기에 보냈습니다. 현장에서 로봇을 확인하세요.'); return; }
    setPose(null); setPoseMsg(res.status === 'SUCCEEDED' ? POSE[pose.k].done : res.code === 'LATCHED' ? LATCH_LINE : `${POSE[pose.k].fail} · ${poseWhy(res.code)}`);
  }, [pose, res?.request_id, res?.status]);
  useEffect(() => { if (!mine) setPose(null); }, [mine]);
  useEffect(() => { if (res?.status === 'RUNNING') setPoseMsg(''); }, [res?.request_id]);   // 새 동작이 시작되면 앞 결과 글은 지운다
  useEffect(() => {
    if (!pose) return;
    const t = setTimeout(() => { setPose(null); setPoseMsg(`${POSE[pose.k].fail} · ${POSE_LOST}`); }, POSE_WAIT_MS);
    return () => clearTimeout(t);
  }, [pose]);
  const askPose = (k: PoseKey) => { zero(); setPoseMsg(''); setPose({ k, prev: res?.request_id ?? null, at: rt.now() }); rt.posture(r.id, POSE[k].act, (bad) => { if (bad) { setPose(null); setPoseMsg(bad === LATCH_LINE ? bad : `${POSE[k].fail} · ${bad}`); } }); };   // 서버가 해제 요청을 거절(rt.unlock notice) — 대기 아님

  const stopPress = useStopPress(() => { stopZero(); rt.stop(r.id); });   // pointerdown 즉시(RV-456 1)
  const stop = (big: boolean) => <button type="button" className="fh-stop" aria-label="비상 정지 · 이 로봇" data-sd-stop={big ? 'full' : 'panel'}
    style={big ? { minHeight: 120, minWidth: 320 } : { minHeight: 56, width: '100%' }} {...stopPress}>
    <svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2h8l6 6v8l-6 6H8l-6-6V8z" fill="none" stroke="#FFFFFF" strokeWidth="2" /><rect x="8" y="8" width="8" height="8" fill="#FFFFFF" /></svg>
    <span className="fh-stop-t"><span>STOP</span><small>정지 요청</small></span>
  </button>;
  const pad = mine && <div role="group" aria-label="조종(누르는 동안만)" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
    {PAD.map(([t, k, text]) => { const no = !ready || !allowedAxes(axesOf(t, settings, sim), settings, sim); return <PadButton key={k} gone={gone} data-sd-move={id(t)} aria-pressed={on === id(t)} aria-disabled={no}
      style={{ minHeight: 48, ...(no && { opacity: .55, cursor: 'not-allowed' }) }}
      onPointerDown={(e: PointerEvent<HTMLButtonElement>) => press(e, t)}
      onPointerUp={(e) => lift(e.pointerId)} onPointerCancel={(e) => lift(e.pointerId)} onLostPointerCapture={(e) => lift(e.pointerId)}
      onContextMenu={(e) => e.preventDefault()}><b className="mono">{k}</b> {text}</PadButton>; })}
  </div>;
  const age = s ? Math.round(rt.now() - l.stateAt) : null, stalled = !!s?.latched && s.safety_reason === 'OUTPUT_STALLED';
  const sl = stopLine(l), stopNote = sl && <span role="status" data-sd-stop-phase data-a23="stop-line" data-tone={sl.tone}><Chip {...sl} /></span>;
  const refused = refusedText(s?.unlock_refused);
  const late = asked != null && rt.now() - asked >= UNLOCK_WAIT_MS;
  const unlock = mine && s?.latched && <div className="fh-row" style={{ flexWrap: 'wrap' }} data-sd-lock>
    <span>① 정지 확인 · 서버 보고 수평 속도 {s.speed != null ? `${s.speed.toFixed(1)} m/s` : '모름'}</span>
    <span aria-hidden="true">→</span>
    <button type="button" className="btn pri" onClick={() => { setAsked(rt.now()); rt.unlock(r.id); }}>{asked != null ? '② 잠금 해제 다시' : '② 잠금 해제'}</button>
    {asked != null && <span role="status" data-sd-unlock={late ? 'unconfirmed' : 'wait'} className={late ? 'fh-msg' : 'lbl'} style={{ flexBasis: '100%' }}>
      {late ? `미확인 · 로봇이 정지 확인을 못 해 잠금이 그대로입니다. ${refused || '로봇이 완전히 멈췄는지(수직 흔들림 포함) 현장에서 확인한 뒤 다시 누르세요.'}`
        : `해제 대기 · 로봇이 정지를 확인하면 풀립니다.${refused ? ` ${refused}` : ''}`}</span>}
  </div>;
  const lock = !s || s.connection !== 'ONLINE' ? { tone: 'off' as const, text: '상태 모름' } : s.latched !== false ? { tone: 'bad' as const, text: '정지 잠금' }
    : !mine ? { tone: 'off' as const, text: '보는 중' } : posture === 'LYING' ? { tone: 'warn' as const, text: '엎드려 있음' } : posture === 'SITTING' ? { tone: 'warn' as const, text: '앉아 있음' } : halted ? { tone: 'warn' as const, text: '자세 멈춤' } : shifting ? { tone: 'warn' as const, text: '자세 바꾸는 중' }
    : posture === 'UNKNOWN' ? { tone: 'off' as const, text: '자세 모름' } : l.neutral ? { tone: 'ok' as const, text: '움직일 수 있음' } : { tone: 'warn' as const, text: '중립 확인 중' };
  const status = <div className="fh-row lbl mono" style={{ flexWrap: 'wrap', gap: 10 }} data-sd-status>
    <span>배터리 {s?.battery?.soc != null ? `${batPct(s.battery.soc)}%` : '없음'}</span>
    <span>수평 속도 {s?.speed != null ? `${s.speed.toFixed(1)} m/s` : '없음'}</span>
    <span>잠금 {s?.latched == null ? '모름' : s.latched ? '잠김' : '풀림'}</span>
    <span>마지막 응답 {age != null ? `${age} ms 전` : '없음'}</span>
  </div>;
  const connection = rt.link();
  const freshState = rt.now()-l.stateAt < 3000 ? s : null;
  const latency = <ResponseLine state={freshState} screenMs={link === 'open' && connection.latencyAt != null && rt.now()-connection.latencyAt < 3000 ? connection.latencyMs ?? null : null} />;
  const notes = <><DriveInputNote devices={freshState?.connection === 'ONLINE' ? freshState.devices : undefined} />{/* 끊긴 로봇의 마지막 장치 줄(리모컨 조종 중 등)은 알 수 없음(mai 01:35 · W123) */}<SlowResponse health={freshState?.connection === 'ONLINE' ? freshState.response_health : null} />{/* 엎드림 · 앉음 · 자세 모름 「걸을 수 없음」 글은 뺌(W116 · 팀장 12/01 00:09 · 이동은 자세로 막지 않음 · 자세는 머리 상태 글) */}
    {ready && !(got && isSettings(settings)) && <p className="dv-note" role="status" data-real-wait>{REAL_WAIT}</p>}
    {why && !(isle && why === DRIVE_CUT) && <p className="dv-note" role="status" data-sd-why><NoteText t={why} /></p>}
    {l.notice && <p className="dv-note" role="status"><NoteText t={l.notice} /></p>}
    {stalled && <p className="dv-note" role="status">{STALLED}</p>}</>;
  const admin = c.user.role === 'ORG_ADMIN', othersHold = !mine && l.holder?.type === 'USER' && l.holder.id !== c.user.id;
  const wait = link !== 'open' ? '서버 연결이 끊겨 조종할 수 없습니다. 다시 연결되면 누르세요.'
    : admin && othersHold && l.busy !== 'take' ? USE_RECALL
    : l.releasing ? '조종권 반납을 확인하는 중입니다.'
    : l.busy ? '로봇 정지를 확인한 뒤 조종권을 받습니다.'
    : l.outgoing ? `${ASK_APPROVAL}.`
    : l.cooldown > rt.now() ? '잠시 뒤 다시 요청할 수 있습니다.'
    : l.holder?.type === 'RUN' ? '시나리오 실행 중에는 이 시험 화면에서 조종을 시작하지 않습니다.' : '';
  // 조종 시작/끝내기 — 조각으로 돌려주고 붙이는 쪽이 배치(같은 단추를 두 번 그리지 않게). 권한·기다릴 이유는 DriveButton 이 글로
  const hint = <span className="lbl fh-grow">W·↑ / S·↓ 앞뒤 1.5 m/s · ← / → 옆걸음 1.0 m/s · A / D 제자리 회전 최대 {MAX_TURN_RATE} rad/s · Space 정지 · {GAIT_KEYS}. 누르고 있으면 2초에 걸쳐 최고 속도까지 올라가고, 떼면 바로(약 0.3초) 멈춥니다. ↑+A/D로 전진하며 회전합니다. 다른 조합을 누르면 입력은 0입니다. 조직 상한을 넘는 단추는 비활성입니다.</span>;
  const end = <button type="button" className="btn" onClick={() => { zero(); rt.release(r.id); }}>조종 끝내기</button>;
  // 담당자는 남이 쥐어도 lease.take(D11 Codex P1 · 서버 S1: 담당자 = 허가 없이 되찾음). 담당 아닌 사람만 요청
  const hold = mine ? '' : holdWhy(r, c.user.id);   // D11 같은 막음(남이 쥠 · 걸린 요청 · request · recall) — 지도 스캔 등 이 패널을 붙이는 곳도 PC 로봇 탭 · 폰과 같게(reviewer 16:55)
  const take = () => { if (hold) return setWhy(hold); setWhy(''); stale.current = false; const assignee = r.owner === c.user.id && !admin; if (admin && othersHold) return setWhy(USE_RECALL); if (l.holder?.type === 'USER' && !assignee && l.holder.id !== c.user.id) rt.askDuration(r.id); else rt.take(r.id, !assignee && !admin, c.user.id); };   // 내 다른 기기가 쥠 = take → 409 → 「가져오기」 창(넘겨받기)
  const begin = <DriveButton c={c} r={r} label="조종 시작" wait={wait || hold} onClick={take} />;
  const poseRow = mine && <div className="fh-row" role="group" aria-label="로봇 자세" style={{ flexWrap: 'wrap' }} data-sd-posture>
    {(['up', 'down'] as const).map((k) => <button key={k} type="button" className="btn" data-sd-pose={k} disabled={shifting || link !== 'open' || s?.connection !== 'ONLINE'}
      onClick={() => askPose(k)}>{POSE[k].name}</button>)}
    <span className="lbl">{POWER_HINT}</span>
    {(shifting || poseMsg || lost) && <span role="status" className="lbl" style={{ flexBasis: '100%' }} data-sd-pose-msg data-sd-pose-halted={halted ? '' : undefined}>{poseNow ? POSE[poseNow].doing : halted ? POSTURE_HALTED : shifting ? '자세를 바꾸는 중…' : poseMsg || lost}</span>}
  </div>;
  // 동작 시험: 실기 = 서버 조종 허용(server_drive_allowed) 그대로. 시뮬 · 데모 = 서버가 server_drive 를 주지 않으므로 조종권(시작 관문은 take 가 이미 봄)만으로 같은 단추 · 같은 확인(조정 11/30)
  const trial = <ActionTrial robot={r} allowed={r.sim ? true : !!r.serverDrive} beforeSend={zero} />;
  const releasing = l.releasing?.why && <div className="fh-row" role="status"><span className="fh-why">조종권 반납을 확인하지 못했습니다. {l.releasing.why}</span>
    <button type="button" className="btn" onClick={() => rt.release(r.id)}>다시 시도</button></div>;
  /** 말하기(A6): 답을 받는 순간 이 화면이 말 이동을 쓸 수 있는가 · 그때 입력 세대 */
  const voiceGate = useRef(() => ({ ready: !!(readyRef.current && gotRef.current && isSettings(settingsRef.current)), gen: g.current })).current;
  return { measure: { start: measure, now: measNow, why: (vy: number) => (needNeutral(s) ? NEED_NEUTRAL : measWhy(vy, settings, measSim, measOn, measRobotOk(r))) }, voiceGate, gaitAsk, sim, l, s, mine, off, link, posture, shifting, stalled, refused, age, lock, zero, stop, stopNote, unlock, pad, status, latency, notes, hint, end, begin, poseRow, gaitRow: gait.row, trial, releasing,
    take, takeWhy: (lent ? null : driveBlock(c.user, r)) ?? (wait || ''), stick, stopPress, why, on, ready, askPose, poseNow, poseMsg: poseMsg || lost, gait,
    unlockAsk: () => { setAsked(rt.now()); rt.unlock(r.id); }, unlockState: asked == null ? null : late ? 'unconfirmed' as const : 'wait' as const, stopLine: sl };
}

/** 화면 이동 단추 — 사라질 때(unmount) gone 으로 알린다. 잠긴 동안에도 누름을 받아야 해서 disabled 대신 aria-disabled(누른 세대만 적고 명령은 0) */
function PadButton({ gone, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { gone: (el: HTMLElement) => void }) {
  const el = useRef<HTMLButtonElement>(null), cb = useRef(gone); cb.current = gone;
  useEffect(() => { const b = el.current; return () => { if (b) cb.current(b); }; }, []);
  return <button ref={el} type="button" className="btn" {...p} />;
}

/** inline = 작은 패널에도 조작부를 둔다(지도 만들기 창 — 실시간 지도를 보면서 바로 조종, 11-13) */
export function ServerDrive({ c, r, inline }: { c: Pick<Ctx, 'user'>; r: Robot; inline?: boolean }) {
  const [full, setFull] = useState<Big | null>(null), dlg = useRef<HTMLDivElement>(null), opener = useRef<HTMLElement | null>(null);
  const feeds: Record<DriveCh, DriveFeed> = { rgb: useDriveFeed(r.id, 'rgb', true, !!r.sim, r.demo === true), lidar: useDriveFeed(r.id, 'lidar', true, !!r.sim, r.demo === true), depth: useDepthFeed(r.id, full === 'depth', !!r.sim, r.demo === true) };   // 뎁스는 고른 동안만 연다
  /** 전체화면 닫기는 이것 하나(Esc·작게 보기): 눌린 이동 키를 버리고 바로 0 을 보낸 뒤 닫는다(#214 r1) */
  const fullRef = useRef(full); fullRef.current = full;
  const esc = useRef(() => {});
  const d = useServerDrive(c, r, esc), { mine, lock, stop, stopNote, unlock, pad, status, latency, notes } = d;
  const closeFull = esc.current = () => { if (!fullRef.current) return; d.zero(); setFull(null); };
  // 전체화면 = 모달: 열 때 «작게 보기»로 초점, 밖은 inert, 닫을 때 연 칸으로 초점 복귀
  useEffect(() => {
    if (!full || !dlg.current) return;
    const back = opener.current, undo = inertOutside(dlg.current);
    dlg.current.querySelector<HTMLElement>('[data-sd-small]')?.focus();
    return () => { undo(); back?.focus(); };
  }, [!!full]);

  const go2 = go2Pose(d.s, !!d.s && rt.now() - d.l.stateAt < REPORT_STALE_MS);   // 3D 속 Go2 관절각(없거나 오래되면 null = 선 자세)
  const view = (ch: Big, big: boolean) => (ch === 'box' ? <DriveView f={feeds.lidar} ch="lidar" big={big} look="boxes" go2={go2} /> : <DriveView f={feeds[ch]} ch={ch} big={big} go2={go2} under={ch === 'depth' && hasPicture(feeds.rgb) ? feeds.rgb.img || undefined : undefined} />);
  const box = (children: ReactNode, h?: number) => <div style={{ position: 'relative', flex: 1, minHeight: h, background: '#070A0C', borderRadius: 8, overflow: 'hidden' }}>{children}</div>;
  const open = (ch: Big) => (e: { currentTarget: HTMLElement }) => { opener.current = e.currentTarget; setFull(ch); };
  // 조종 시작/끝내기 한 줄 — 작은 패널과 조종 화면 중 보이는 쪽 하나에만(같은 id 두 번 없게)
  const control = <>
    {mine ? <div className="fh-row">{d.hint}{d.end}</div> : d.begin}
    {d.poseRow}
    {d.gaitRow}
    {d.trial}
    {d.releasing}
  </>;

  // 상세 서랍 안은 작게: 상태·STOP·정지 단계·잠금 해제·조종 시작/끝내기 + «조종 화면 열기». 영상·라이다·조작부·상태줄은 조종 화면(전체화면 모달, #214)에서
  return <section className="card" aria-label="서버 경유 시험 조종" data-server-drive style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderColor: 'var(--warn)' }}>
    <div className="fh-row" style={{ flexWrap: 'wrap' }}><Chip tone="warn" text={TRIAL} /><Chip {...lock} /></div>
    {!full && latency}
    {stop(false)}
    {stopNote}
    {unlock}
    {!full && inline && pad}
    {!full && control}
    <button type="button" className="btn pri" data-sd-open onClick={open((feeds.lidar.frame as string) === 'odom' ? 'lidar' : 'rgb')}>조종 화면 열기 · 카메라·라이다·조작부</button>
    {notes}
    {full && <div role="dialog" aria-modal="true" aria-label={`${BIG_NAME[full]} 전체화면`} data-sd-full ref={dlg} onKeyDown={trapTab}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', flexDirection: 'column', gap: 8, padding: 12, background: 'var(--bg)', overflow: 'hidden' }}>
      {/* 머리줄(STOP)은 스크롤하지 않음 — 아래 본문만 스크롤해 어떤 스크롤 위치·상태(잠금 해제 미확인 포함)에서도 STOP 이 보이고 눌림(#216 B1) */}
      <div className="fh-row" style={{ flexWrap: 'wrap', alignItems: 'center', flex: 'none' }} data-sd-full-head>
        <Chip tone="warn" text={TRIAL} /><Chip {...lock} />{status}<span className="fh-grow" style={{ flex: 1 }} />
        <button type="button" className="btn" data-sd-small onClick={closeFull}>작게 보기(Esc)</button>{stop(true)}
      </div>
      {latency}
      <div data-sd-full-body style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
      {(stopNote || unlock) && <div className="fh-row" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }} data-sd-full-state>{stopNote}{unlock}</div>}
      <div className="fh-row" role="group" aria-label="보기">{(['rgb', 'lidar', 'box', 'depth'] as const).map((ch) =>
        <button key={ch} type="button" className="btn" aria-pressed={full === ch} data-sd-ch={ch} onClick={() => setFull(ch)}>{BIG_NAME[ch]}{full === ch && <FeedDot f={feeds[ch === 'box' ? 'lidar' : ch]} ch={ch === 'box' ? 'lidar' : ch} />}</button>)}</div>
      {box(view(full, true), 200)}{/* 영상을 눌러도 닫지 않는다(11-11 — 키보드 조종 중 창을 눌러 초점을 되찾다 닫히고 멈추는 일 방지). 닫기는 «작게 보기»·Esc */}
      {notes}
      {pad}
      {control}
      </div>
    </div>}
  </section>;
}

/** 카메라·라이다·뎁스 한 칸 그림(받은 feed 그대로 — 없으면 «…신호 없음» + 까닭, 받았던 그림은 끊겨도 흐리게만 남김). 패널 전체화면과 세 칸 화면 가운데 칸이 같이 쓴다.
 *  끊김 · 늦음은 그림 위 글 없이 보기 단추 옆 작은 점(FeedDot · 팀장 11/30 13:02). 옛 판: 그림 위 «마지막 그림 · N초 전» + 까닭 줄(HeldTag)
 *  look·go2 = 3D 점/상자·Go2 관절각(RB-UNITREE-LOOK-FIX). under = 깊이 겹쳐 보기 밑 앞 카메라 그림(W69). 11-25 RB-SLAM-WEB2: «로봇 지도»(Unitree 내장 지도) 고르기는 없앰 — 지도는 지도 탭 «지도 만들기» */
/** 카메라 꼴(로봇 탭 · 관제 「앞 카메라」 표지와 같은 그림 · proto/u5 IC.cam) */
const CAM_IC = <><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" /><rect x="2" y="6" width="14" height="12" rx="2" /></>;
/** 받은 그림이 없는 카메라 · 깊이 칸(W171 · 팀장 규칙 빈 상태 글 금지): 글 없이 흐린 카메라 그림 하나 · 읽기 도구에만 「… 신호 없음」 */
export const FeedNone = ({ ch, label }: { ch: 'rgb' | 'depth'; label?: string }) => <div className="dv-video" role="img" aria-label={label ?? NO_SIGNAL[ch]} data-feed-none={ch} {...(ch === 'rgb' ? { 'data-sd-cam': '' } : { 'data-sd-depth': '' })}>
  <svg className="ic dv-none-ic" viewBox="0 0 24 24" aria-hidden="true" data-feed-none-ic>{CAM_IC}</svg></div>;
/** quiet = 그림이 없을 때 글 대신 FeedNone(로봇 탭 카메라 칸 · 폰 조종 영상 칸 · W171). 다른 화면은 옛 글 그대로 */
export function DriveView({ f, ch, big, look, go2, under, bright, quiet = false }: { f: DriveFeed; ch: DriveCh; big: boolean; look?: Look; go2?: Pose; under?: string; bright?: boolean; quiet?: boolean }) {
  // bright = 그림은 흐리지 않음(폰 u1_8 서버 끊김: 위 띠가 끊김을 알리고 시안은 정지만 흐림 · 마지막 그림 표지 data-held · alt 는 그대로)
  const text = driveFeedText(f, ch), held = driveFeedHeld(f), pic = !text || !!held, dim = held && feedTone(f) !== 'live' && !bright ? 0.55 : undefined;   // 흐림은 점이 노랑 · 회색일 때만(느린 판 사이 깜박임 없음 · LATE_MS)
  if (ch === 'lidar') return <LidarMap small={!big} feed={f} empty={text} look={look} go2={go2} />;
  if (ch === 'depth' && f.v2 && pic) return <DepthV2Pic src={f.img} pts={f.pts ?? []} held={!!held} dim={dim} />;
  if (quiet && (ch === 'depth' ? !pic || !f.range : !pic)) return <FeedNone ch={ch} />;
  if (ch === 'depth') return !pic || !f.range ? <div className="dv-video" role="img" aria-label="깊이 카메라" data-sd-depth><span style={{ padding: 12, textAlign: 'center' }}>{depthFeedText(f)}<br />{DEPTH_HINT}</span></div>
    : <DepthPic src={f.img} range={f.range} under={under} held={!!held} dim={dim} />;
  return !pic ? <div className="dv-video" role="img" aria-label="카메라" data-sd-cam><span>{text}</span></div>
    : <img className="dv-video" src={f.img} alt={held ? '카메라(마지막 그림)' : '카메라'} draggable={false} style={{ width: '100%', height: '100%', objectFit: 'contain', opacity: dim }} data-sd-cam data-held={held ? '' : undefined} />;
}
