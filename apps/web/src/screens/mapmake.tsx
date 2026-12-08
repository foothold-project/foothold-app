// 지도 탭 «지도 만들기»(RB-SLAM-WEB 11-12 → RB-SLAM-WEB2 11-25, 계약 apps/server/SLAM-CONTRACT.md): 담당 운영자가 실기 로봇을 움직이며 이 층 지도를 그린다.
// 지도는 전부 우리 앱 — 걷는 동안 Point-LIO(실시간 위치·칸), 저장은 GLIM. 시작 때 source=point_lio 를 꼭 보낸다(빼면 서버가 옛 길로 보냄).
// 11-13 RB-MAP-VIEW-WEB: 그리는 동안(RUNNING) 서버가 이 PC 조종을 허용한 로봇이면(fleet 와 같은 canDrive) 창 안에 같은 조종 패널(ServerDrive — STOP 포함)을 붙인다. 아니면 폰 조종 화면.
// 시작·저장·취소는 POST /robots/{id}/slam/{start|save|cancel}, 진행은 진행 중 0.3 초마다(SCAN_POLL_MS) GET /robots/{id}/slam(창이 열려 있는 동안만 — 닫거나 층을 바꿔도 서버 세션은 계속).
// 그림은 screens/slammap.tsx — Jetson 이 보낸 2D 조각·3D 칸을 놓기만(브라우저 계산 없음). 화면 글에 «SLAM» 을 쓰지 않는다. 이 파일은 주행 명령을 만들지 않는다.
// 11-27 RB-MAP-LIVE-WEB: 지도 위에 Point-LIO·GLIM 상태 두 줄(progress.sources), GLIM 미리보기(glim_preview 0.25 m)는 Point-LIO 그림과 같은 기준일 때만 겹침 — 저장 완료 표시 아님.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MapVersion, MappingPostJob, MappingProgress, MappingSources } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import type { Robot, User } from '../fake';
import type { Msg, Place } from './maps';
import { canDrive } from '../serverdrive';
import { usePhone } from '../App';
import { SlamView, useSlamLive, type SlamPic } from './slammap';
import { demoSlamApi, type SlamApi } from './demoscan';
import { SCAN_LIVE, setScanning } from '../gait';

/** 완료를 알린 세션(같은 SAVED 를 두 번 알리지 않게 — 화면 메모리에만, 그 층에서 알릴 때만 넣는다) */
const told = new Set<string>();
/** 조회를 이어가는 상태 · 창에 진행 화면을 여는 상태(그 밖 = 끝남 — 새로 시작) */
const LIVE = new Set(['STARTING', 'RUNNING', 'SAVING', 'FINALIZING', 'UNKNOWN']), OPEN = new Set([...LIVE, 'FAILED']);
/** 이보다 오래 «시작하는 중»이면 로봇 프로그램이 새 지도 만들기를 아직 모를 수 있다고 알린다(초). ponytail: 실기 시작 시간을 재고 맞춘다 */
/** 진행 중 조회 간격(응답 뒤 다음 조회까지): 1 초면 에이전트가 1 초 2~4 번 보내도 화면은 1 번 넘게 못 쌓음(LIST 09) */
export const SCAN_POLL_MS = 300;
/** 시작하는 중이 이보다 길면 「프로그램이 오래됨」 줄. 에이전트가 스캔마다 Point-LIO 를 다시 켜고 IMU 초기화를 기다리는 한도(40 초 · LIST 08) 뒤로 */
export const SLOW_START_S = 45;
const OFF = '로봇이 연결되어 있지 않습니다.';
export const STALE_TEXT = '다른 사람이 이 층 지도를 바꿨습니다. 취소하고 다시 시작하세요.';
/** 로봇 연결 끊김(LINK_LOST): 어느 연결인지 밝힘 · 세션이 열려 있을 때만 「지도 기록은 로봇에서 계속」 꼬리(W154 · run9 같은 뜻 알림 1) */
export const ROBOT_CUT = '로봇 연결 끊김', LINK_LOST = '로봇 연결 끊김 · 지도 기록은 로봇에서 계속', KEEPS_REC = '지도 기록은 로봇에서 계속';
export const MADE = '로봇으로 만든 지도와 시뮬 지형을 만들었습니다.';
export const SLOW_TEXT = '로봇 프로그램이 오래되어 지도를 만들지 못할 수 있습니다. 로봇 프로그램을 업데이트하세요.';
export const RECEIVED_TEXT = '받은 범위만 보관했습니다 · 저장 확인 안 됨. 시뮬 지형은 만들지 않았고, 이 지도는 승인을 기다립니다.';

/** 지도를 스캔할 수 있는 로봇 = 실기 전부(총괄 · 운영자 모두, 담당과 무관 · 서버 2348eab9). 연결 · 임무 없음 · 다른 스캔 없음은 서버가 409 로 가른다 */
/** demo = 데모 현장 층(W132): 그 층은 데모 로봇(시뮬 · demo)만 · 서버 대신 재생(demoscan) */
export const makers = (u: User, robots: Robot[], demo = false) => (u.role === 'OPERATOR' || u.role === 'ORG_ADMIN' ? robots.filter((r) => (demo ? !!r.sim && r.demo === true : !r.sim)) : []);

/** 스캔 중 Point-LIO 재시작(app-lx 01:34 · 글 mai 01:30): 에이전트 slam.update error_code POINTLIO_RESTARTING(status · phase UNKNOWN · MAPPING_INPUT_WAITING 과 같은 꼴).
 *  reason 글이 아니라 code 로 고르고, 한 번 받으면 그 스캔이 끝날 때까지(useLioRestart) 이 한 줄 */
export const LIO_RESTART = '실시간 보기 멈춤 · 원본 녹화는 계속';
export const SCAN_CODE_LINE: Record<string, string> = { POINTLIO_RESTARTING: LIO_RESTART };
const SCAN_ENDED = new Set(['SAVED', 'RECEIVED_ONLY', 'FAILED', 'CANCELLED']);
/** 이 스캔(session_id)에서 POINTLIO_RESTARTING 을 받았으면 그 스캔이 끝날 때까지(저장 · 취소 · 실패 · 다른 세션) 참 */
export function useLioRestart(p: MappingProgress | null | undefined) {
  const seen = useRef<string | null>(null);
  if (p && SCAN_ENDED.has(p.status)) seen.current = null;
  else if (p?.error_code === 'POINTLIO_RESTARTING') seen.current = p.session_id;
  else if (p && seen.current !== null && seen.current !== p.session_id) seen.current = null;
  return !!p && seen.current === p.session_id;
}
/** 시작 뒤 위치 맞추는 동안(팀장 12/04 21:46 · LIST 07): 처음 30 초는 실패처럼 보이는 글 · 빨간 띠 · 「스캔이 시작되지 않음」 대신 진행 한 줄.
 *  에이전트가 스캔마다 Point-LIO 를 다시 켜 IMU 초기화를 기다리고(08), 그사이 「위치 자료를 기다리는 중」(MAPPING_INPUT_WAITING · UNKNOWN) 을 보낼 수 있다.
 *  저장 요청 전 · 까닭이 위치 기다림이거나 아무 까닭 없음(코드 · 글 둘 다 없음)일 때만(연결 끊김 · 서비스 실패 같은 까닭은 그대로 보임). 시각 = 에이전트 경과(elapsed_s)와 이 화면이 처음 본 뒤 중 큰 쪽(서버 · PC 시계를 섞지 않음) */
export const SETTLE_S = 30, SETTLING = '위치 맞추는 중', SETTLING_LINE = '위치를 맞추는 동안 로봇을 움직이지 마세요.';
const SETTLE_CODES = new Set(['MAPPING_INPUT_WAITING']);
export const settleAge = (p: MappingProgress, seenAt: number, now: number) => Math.max(typeof p.elapsed_s === 'number' && Number.isFinite(p.elapsed_s) ? p.elapsed_s : 0, (now - seenAt) / 1000);
export const settlingNow = (p: MappingProgress | null | undefined, age: number) => !!p && (p.status === 'STARTING' || p.status === 'UNKNOWN')
  && !p.times?.save_requested_at && (p.error_code ? SETTLE_CODES.has(p.error_code) : !p.reason?.trim()) && age < SETTLE_S;
/** 위치 맞추는 중이면 참. 30 초가 지나면 다시 그리도록 한 번 깨운다 */
export function useSettling(p: MappingProgress | null | undefined) {
  const seen = useRef<{ sid: string; t: number } | null>(null), [, wake] = useState(0);
  if (p && seen.current?.sid !== p.session_id) seen.current = { sid: p.session_id, t: Date.now() };
  const age = p && seen.current ? settleAge(p, seen.current.t, Date.now()) : SETTLE_S, on = settlingNow(p, age);
  const left = Math.max(0, (SETTLE_S - age) * 1000) + 50, sid = p?.session_id;
  useEffect(() => { if (!on) return undefined; const t = setTimeout(() => wake((k) => k + 1), left); return () => clearTimeout(t); }, [on, sid]);   // eslint-disable-line react-hooks/exhaustive-deps
  return on;
}
/** 스캔이 시작되지 않음(mai 03:30 · app-lx 03:48 scanclassic 7dc41b99): 서버가 start_ack 전에 막히면 세션을 CANCELLED 로 닫고 error_code 셋 중 하나 · 할 일 글은 reason 그대로.
 *  옛 서버(8830)는 UNKNOWN · FAILED 로 남으므로 대체 길: 시작 확인(times.start_ack_at) 없음 · 저장 요청 전 · 끊김 · Point-LIO 재시작이 아님 */
export const NOT_STARTED = '스캔이 시작되지 않음';
export const SCAN_START_BLOCKED = new Set(['SCAN_LATCHED', 'SCAN_GAIT_FAILED', 'SCAN_POSE_LOST']);
export const notStarted = (p: MappingProgress | null | undefined) => !!p && ((p.status === 'CANCELLED' && SCAN_START_BLOCKED.has(p.error_code ?? ''))
  || ((p.status === 'UNKNOWN' || p.status === 'FAILED') && !p.times?.start_ack_at
  && p.phase !== 'SAVE_REQUESTED' && p.phase !== 'SLAM_SAVED' && !p.times?.save_requested_at && p.error_code !== 'LINK_LOST' && p.error_code !== 'POINTLIO_RESTARTING'));
/** 섬 한 줄 = 「스캔이 시작되지 않음 · 서버 reason 그대로」(가공 없음 · 없으면 앞말만 · 개발자 말이 든 까닭만 사람 말 한 줄 · W151) */
export const notStartedLine = (p: MappingProgress) => [NOT_STARTED, devPlain((p.reason ?? '').trim().slice(0, 200))].filter(Boolean).join(' · ');
/** 에이전트 원본 녹화 꼬리 「(cause, N bytes)」(agent mapping/raw_recording.py reason) 의 cause → 사람이 할 일. 모르는 cause 는 꼬리째 뺌(C2 · GATE 34194de4) */
const RAW_CAUSE: Record<string, string> = {
  services_not_owned: '현장에서 로봇이 지도를 만들 수 있는지 확인', services_unavailable: '현장에서 로봇이 지도를 만들 수 있는지 확인',
  free_space_below_10GB: '로봇 저장 공간을 비운 뒤 다시', invalid_topics: '현장에서 로봇 센서 확인', observation_unavailable: '현장에서 로봇 센서 확인',
};
/** 에이전트 GLIM_FINAL_UNCONFIRMED 까닭(agent mapping/onboard.py 「… GLIM 최종 저장 … 받은 범위만 저장합니다」 두 꼴 + 원본 녹화 꼬리) → 한 줄(원본 녹화 꼬리는 뺌) 「일어난 일 · 할 일」(W147 · C2: GLIM 은 개발자 말) */
export const PARTIAL_SAVE = '지도 일부만 저장됨';
export const PARTIAL_SAVE_LINE = `${PARTIAL_SAVE} · ${RAW_CAUSE.services_not_owned}`;
/** 까닭 글의 개발자 말(W151 · C2) → 화면 이름. GPU 는 지도 다듬기(GLIM)가 쓰는 것 */
const DEV_WORD: [RegExp, string][] = [[/GLIM|GPU/i, '지도 다듬기'], [/Point-?LIO/i, '실시간 지도'], [/3DGS/i, '실사 표면']];
export const DEV_RE = /GLIM|GPU|Point-?LIO|3DGS/i;
/** 서버 · 에이전트 까닭 글에서 개발자 말(밑줄 코드 · bytes 괄호)을 빼고 사람 말만. 한국어 글은 그대로.
 *  GLIM · Point-LIO · 3DGS · GPU 가 든 까닭은 한 줄 「(화면 이름) 응답 없음 · 다시 시도」 또는 「… 문제 · 다시 시도」(W151) */
export const plainReason = (r: string) => /GLIM 최종/.test(r) ? PARTIAL_SAVE_LINE : DEV_RE.test(r) ? devLine(r) : r
  .replace(/\s*\(\s*([A-Za-z0-9_]+)\s*,\s*\d+\s*bytes\s*\)/gi, (_, c: string) => (RAW_CAUSE[c] ? ` · ${RAW_CAUSE[c]}` : ''))
  .replace(/\s*\([^()]*(?:_|\bbytes\b)[^()]*\)/gi, '')
  .replace(/\s{2,}/g, ' ').trim();
/** 개발자 말(GLIM · Point-LIO · 3DGS · GPU)이 든 까닭만 사람 말 한 줄로, 나머지는 그대로(W151) */
export const devPlain = (r: string) => (DEV_RE.test(r) ? plainReason(r) : r);
function devLine(r: string) {
  const name = DEV_WORD.find(([re]) => re.test(r))![1];
  return `${name} ${/응답|time\s*-?out|시간\s*초과/i.test(r) ? '응답 없음' : '문제'} · 다시 시도`;
}
export const failText = (p: MappingProgress) => ((p.error_code && SCAN_CODE_LINE[p.error_code]) || (p.error_code === 'STALE' ? STALE_TEXT : p.error_code === 'LINK_LOST' ? (p.status === 'FAILED' ? ROBOT_CUT : LINK_LOST) : plainReason(p.reason ?? '') || '지도를 저장하지 못했습니다.'));
/** 서버 거절 코드 → 쉬운 글(A1 · MAPPING.md 끝 절). 없는 코드는 서버 글 그대로 */
export const MAKE_FAIL: Record<string, string> = {
  RUN_ACTIVE: '임무 중인 로봇은 스캔할 수 없습니다',
  MAPPING_ACTIVE: '이 로봇은 이미 스캔 중입니다',
  MAPPING_REAL_ONLY: '실기 로봇만 스캔할 수 있습니다',
  MAPPING_OWNER_ONLY: '이 로봇의 담당 운영자만 스캔할 수 있습니다',   // 옛 서버(누구나 스캔 2348eab9 이전 · 403) · W76
  MAPPING_STATE_CONFLICT: '지금은 스캔 중이 아니라 멈추거나 이어 할 수 없습니다. 화면을 다시 받았습니다.',
  MAPPING_PAUSE_UNSUPPORTED: '이 로봇의 지도 방식은 잠시 멈춤을 지원하지 않습니다. 끝내거나 취소하세요.',
};
/** 저장 뒤 서버 후처리(A1 · GET .../post) 글. SPLAT 미구현 = 실패 아님(그 칸만 「준비 안 됨」) */
export const SPLAT_NONE = '실사 표면 준비 안 됨';
export const POST_DONE = '실측 지도로 저장했습니다.';
export const POST_STAGE: Record<string, string> = { GLIM: '지도 다듬는 중', TOPVIEW: '2D 지도 만드는 중', POINTS: '3D 점 지도 만드는 중', SPLAT: '실사 표면 만드는 중' };
export const POST_STATE: Record<string, string> = { WAITING_UPLOAD: '로봇 원본을 받는 중', QUEUED: '차례를 기다리는 중', DONE: '끝남', FAILED: '실패' };
/** 후처리 조회 5xx · 끊김 뒤 다시 묻는 간격(늘어남 · 세 번). 기본 조회 1 s 에 맞춤 */
export const POST_BACKOFF_MS = [1000, 2000, 4000] as const;
export const POST_GAVE_UP = '지도 다듬기 진행 상황을 서버에서 받지 못해 확인을 멈췄습니다. 로봇으로 받은 지도는 남아 있습니다. 잠시 뒤 지도 만들기를 다시 열어 확인하세요.';
export const postStop = (why: string) => `지도 다듬기 진행 상황을 받지 못해 확인을 멈췄습니다 · ${why}`;
/** 후처리 실패 한 줄(mai 03:45): 서버 까닭을 사람 말로 · 받은 바이트가 0 보다 클 때만 「받은 범위는 남아 있습니다」. 개발자 글(bytes · 밑줄 이름)은 보이지 않음 */
const POST_WHY: [RegExp, string][] = [[/(^|\D)0 bytes|원본 녹화 0|bytes=0/i, '원본 녹화가 시작되지 않아 지도를 다듬지 못했습니다']];
/** DONE 인데 서버가 판으로 올리지 않기로 끝냄(서버 _publish_problem · error_code SLAM_POST_NOT_PUBLISHED_*) = 더 기다려도 판이 안 나옴 → 조회 멈추고 실패 글(W6 S1-13) */
export const postUnpublished = (j: MappingPostJob | null | undefined) => !!j && j.state === 'DONE' && !j.map_version_id && !!j.error_code?.startsWith('SLAM_POST_NOT_PUBLISHED_');
/** GLIM 이 발산해 서버가 다듬은 판을 올리지 않음(서버 GLIM_DIVERGED · 12/04 83ad986e) = 실패가 아니라 실시간 지도로 끝남 */
export const POST_DIVERGED = '다듬기 실패 · 실시간 지도로 저장했습니다.';
export const postDiverged = (j: MappingPostJob | null | undefined) => !!j && j.state === 'FAILED' && j.error_code === 'GLIM_DIVERGED';
export const postFail = (j: MappingPostJob) => {
  if (postDiverged(j)) return POST_DIVERGED;
  const r = (j.reason ?? '').trim(), known = POST_WHY.find(([re]) => re.test(r))?.[1];
  const human = r && /[가-힣]/.test(r) && !/[_]|bytes|\(|\)/i.test(r) && !DEV_RE.test(r) ? r.slice(0, 200).replace(/[.。]\s*$/, '') : '';
  const why = known ?? (human ? `지도를 다듬지 못했습니다 · ${human}` : '지도를 다듬지 못했습니다');
  return `${why}.${(j.received_bytes ?? 0) > 0 ? ' 받은 범위는 남아 있습니다.' : ''}`;
};
/** 한 줄 진행: 상태 · 단계 · 몇 % */
export const postLine = (j: MappingPostJob) => [j.state === 'RUNNING' ? POST_STAGE[j.stage ?? ''] ?? '다듬는 중' : POST_STATE[j.state] ?? j.state, postPct(j)].filter(Boolean).join(' · ');
/** 첫 단계(지도 다듬기)는 녹화 길이의 약 2 배가 걸리는데 % 는 단계가 끝나야 오른다(12/08 3d587080 · 12 분 0 %). 그동안은 멈춤이 아님을 글로 */
export const POST_FIRST = '1 단계 처리 중';
/** 몇 %만(끝남 · 실패 · 값 없음 = 빈 글). PC 처리 화면 머리 줄은 이것만(단계 말은 단계 부제가 · W170) */
export const postPct = (j: MappingPostJob) => {
  if (j.state === 'WAITING_UPLOAD') return upPct(j);
  if (j.state === 'DONE' || j.state === 'FAILED' || !Number.isFinite(j.progress)) return '';
  const pct = Math.round(Math.max(0, Math.min(1, j.progress)) * 100);
  return pct === 0 && j.state === 'RUNNING' ? POST_FIRST : `${pct}%`;
};
/** 원본 올리는 중 몇 %: 에이전트가 전체 크기(expected_bytes)를 알려 줄 때만. 모르면 빈 글(받은 MB 만 보임) */
export const upPct = (j: MappingPostJob) => {
  const all = j.expected_bytes ?? 0, got = j.received_bytes ?? 0;
  return j.state === 'WAITING_UPLOAD' && all > 0 && Number.isFinite(got) ? `${Math.floor(Math.max(0, Math.min(1, got / all)) * 100)}%` : '';
};
export const splatNone = (j: MappingPostJob | null | undefined) => !!j && (j.splat?.status === '미구현' || (j.stages?.SPLAT === 'SKIPPED' && !j.splat));
/** 동작 답을 받기 전에 로그인 세션 신호가 거둬짐(W134) — 화면이 남아 있으면 이 한 줄 */
export const CUT = '요청이 끊김 · 다시 누르기';
/** 누른 동작에 넘길 세션 신호: 이미 거둬진 옛 신호면 넘기지 않는다(보내기 전에 CANCELED 로 조용히 사라지던 길 · W134) */
export const liveSig = (s?: AbortSignal) => (s?.aborted ? undefined : s);
export const actFail = (e: ApiFail) => (e.code === 'STALE' ? STALE_TEXT : e.code === 'ROBOT_OFFLINE' ? OFF : MAKE_FAIL[e.code] ?? e.message);
/** 스캔 화면 섬 한 줄(W135 · mai 04:30): 로봇 연결 안 됨은 짧게 · 답을 못 받은 요청(끊김 · 시간 초과 · 거둠)은 「요청이 끊김 · 다시 누르기」 */
export const scanFail = (e: ApiFail) => (e.code === 'ROBOT_OFFLINE' ? '로봇 연결 안 됨' : e.status === 0 && e.code !== 'BAD_BODY' ? CUT : actFail(e));
/** 받은 범위만 보관(RECEIVED_ONLY) 알림 글: 서버가 이 판도 바로 층 지도로 올린다(승인 대기 아님 · mapping_storage) */
const RECEIVED_SAVED = '받은 범위만 지도로 저장했습니다. 마무리 저장은 확인되지 않았습니다.';
/** SAVED 알림 글 — 시뮬 지형은 저장 뒤 따로 만든다(terrain_status) */
const savedText = (p: MappingProgress) => (p.terrain_id || p.terrain_status === 'READY' ? MADE
  : p.terrain_status === 'FAILED' ? '로봇으로 만든 지도를 저장했습니다. 시뮬 지형은 만들지 못했습니다.' : '로봇으로 만든 지도를 저장했습니다. 시뮬 지형은 이어서 만듭니다.');

/** Point-LIO 이상 이유(sources.point_lio.reason_code) — 쉬운 말로 */
export const LIO_WHY: Record<string, string> = {
  POSITION_OUT_OF_RANGE: '위치가 비정상적으로 멀리 튀었습니다(발산)', MISSING_DATA: '위치 자료가 들어오지 않습니다',
  POSITION_JUMP: '위치가 한 번에 너무 크게 바뀌었습니다', STAMP_REGRESSION: '자료 시각이 거꾸로 갔습니다',
  FRAME_MISMATCH: '위치 기준이 정해진 것과 다릅니다', STAMP_SKEW: '자료 시각이 로봇 시계와 어긋났습니다',
  STALE: '위치 자료가 끊겼습니다', INVALID_DATA: '받은 위치 자료가 올바르지 않습니다',
};
export const GLIM_STAGE: Record<string, string> = { OFF: '꺼짐', STARTING: '켜는 중', RECEIVING: '받는 중', SAVING: '저장 중', UNKNOWN: '상태를 알 수 없습니다' };
export const BEFORE = '스캔 시작을 누르면 켜집니다';
/** 조회가 잠깐 실패(끊김 · 5xx) = 마지막 상태 · 단추는 그대로, 섬 한 줄(W135 · mai 04:21) */
export const POLL_RETRY = '진행 상황 못 받음 · 다시 받는 중';
/** 취소 성공 = 섬 잠깐(W135 · mai 04:20) */
export const CANCELED_TEXT = '취소함';
/** 스캔 취소 단추 · 한 번 더 누르는 확인(PC 지도 탭 스캔 화면 · 폰 스캔 화면이 같은 글 · W148) */
export const CANCEL_LABEL = '취소', CANCEL_YES = '버리고 취소';
const LAMP = { ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--bad)' } as const;
type Lamp = keyof typeof LAMP;
/** 받은 값 검사(RV-519 — 서버·로봇이 보낸 모양을 믿지 않음): 유한수만 · 나이는 0 이상만 · 글은 200자까지 · 객체만 */
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const age = (v: unknown) => { const n = num(v); return n != null && n >= 0 ? n : null; };
const str = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 200) : null);
const reasonOf = (v: unknown) => { const s = str(v); return s && plainReason(s); };   // 서버 까닭 글 = 사람 말(W151)
const obj = <T,>(v: T | null | undefined): Partial<T> | null => (v && typeof v === 'object' ? v : null);
const word = (m: Record<string, string>, k: unknown) => (typeof k === 'string' && Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null);
const ago = (s: number | null) => (s == null ? '' : s < 60 ? `${s.toFixed(1)}초 전` : `${Math.round(s / 60)}분 전`);
const and = (...t: (string | false | null | undefined)[]) => t.filter(Boolean).join(' · ');

/** 한 줄: 점(초록 정상·노랑 기다림·빨강 이상) + 이름 + 글(+ 작은 덧말) */
const Line = ({ k, name, lamp, text, more }: { k: string; name: string; lamp: Lamp; text: string; more?: string }) =>
  <p className="lv-note" data-src={k} data-lamp={lamp} style={{ color: 'var(--text)' }}>
    <i aria-hidden="true" style={{ fontStyle: 'normal', color: LAMP[lamp] }}>●</i> <b>{name}</b> {text}{more && <span style={{ color: 'var(--muted)' }}> · {more}</span>}</p>;

/** Point-LIO·GLIM 상태 두 줄. st = 세션 상태(null = 아직 시작 전). 세션 중인데 sources 가 없으면(옛 서버) 그리지 않는다 */
export function Sources({ st, s }: { st: MappingProgress['status'] | null; s?: MappingSources | null }) {
  if (!st) return null;   // 스캔 전 = 글 없음(단계 점 회색만 · W135 mai 04:20)
  if (!s) return null;
  // 한쪽이 없거나 모양이 틀려도(옛·고장 보고) 예외 없이 «기다리는 중» — 초록 «정상»은 신선·위치 유효·이유 없음·나이·위치·Hz 가 모두 맞을 때만
  const pl = obj(obj(s)?.point_lio) ?? {}, g = obj(obj(s)?.glim) ?? {}, code = str(pl.reason_code);
  const waiting = st === 'STARTING' || st === 'SAVING' || st === 'FINALIZING';   // 켜는 중·저장 중엔 자료가 없는 게 이상이 아니다
  const pa = age(pl.pose_age_s), hz = age(pl.pose_hz), pos = Array.isArray(pl.position_m) ? pl.position_m.map(num) : null;
  const at = pos && pos[0] != null && pos[1] != null ? `x ${pos[0].toFixed(2)} · y ${pos[1].toFixed(2)} m` : null;
  const xyz = pos?.length === 3 && pos.every((v) => v != null);   // RV-521: 세 좌표 모두 유한수 · 점군 나이도 유한 ≥0 이어야 초록
  const [lamp, text]: [Lamp, string] = pl.fresh === true && pl.position_valid === true && !code && pa != null && age(pl.cloud_age_s) != null && xyz && at && hz != null ? ['ok', and('실시간 위치 정상', ago(pa), `${hz}Hz`)]
    : code && !(waiting && (code === 'MISSING_DATA' || code === 'STALE')) ? ['bad', and(word(LIO_WHY, code) ?? reasonOf(pl.reason) ?? '위치 자료에 문제가 있습니다', ago(pa))]
    : ['warn', and('기다리는 중', ago(pa))];
  const stage = str(g.stage), ga = age(g.data_age_s), chunks = age(g.processed_chunks);
  const gl: Lamp = stage === 'RECEIVING' ? 'ok' : stage === 'UNKNOWN' || (stage === 'OFF' && (st === 'RUNNING' || st === 'FAILED')) ? 'bad' : 'warn';
  return <div data-sources={st}>
    <Line k="point_lio" name="실시간 지도" lamp={lamp} text={text} more={at || undefined} />
    <Line k="glim" name="지도 다듬기" lamp={gl} text={and(word(GLIM_STAGE, stage) ?? stage ?? '기다리는 중', ga != null && `마지막 자료 ${ago(ga)}`,
      stage === 'SAVING' && chunks != null && `${chunks.toLocaleString('ko-KR')}조각 처리`)} more={reasonOf(g.reason) ?? undefined} />
  </div>;
}

/** 지도 칸(가로 640:400) — 받은 2D 조각·3D 칸·로봇 위치(screens/slammap.tsx) + GLIM 미리보기(glim_preview, 0.25 m 칸).
 *  지금 그려진 Point-LIO 그림의 세션·판·기준(frame_id)이 미리보기와 같을 때만 겹친다(판이 바뀌는 사이 지난 그림 위에 겹치지 않게 — RV-519).
 *  다르면 겹치지 않고 둘 중 하나만 보기(로봇 화살표도 Point-LIO 기준이라 GLIM 만 볼 땐 뺌). 미리보기가 사라지면 Point-LIO 보기로 돌아감 */
/** 걸은 시간 · 거리 · 로봇이 모은 점(U7-06): 서버 진행 값 그대로, 없거나 이상한 값(음수 · NaN)은 칸째 뺀다 */
const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const two = (n: number) => String(n).padStart(2, '0');
export const clock = (s: number) => { const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60; return h ? `${h}:${two(m)}:${two(t % 60)}` : `${two(m)}:${two(t % 60)}`; };
export const meters = (m: number) => `${m < 10 ? m.toFixed(1) : Math.round(m).toLocaleString('ko-KR')} m`;
export const points = (n: number) => (n >= 1e8 ? `${(n / 1e8).toFixed(1)} 억` : n >= 1e4 ? `${n < 1e5 ? (n / 1e4).toFixed(1) : Math.round(n / 1e4).toLocaleString('ko-KR')} 만` : Math.round(n).toLocaleString('ko-KR'));
const WALK: ['elapsed_s' | 'distance_m' | 'point_count', string, (n: number) => string][] = [['elapsed_s', '걸은 시간', clock], ['distance_m', '걸은 거리', meters], ['point_count', '로봇이 모은 점', points]];
const WALK_KEY = { elapsed_s: 'time', distance_m: 'dist', point_count: 'points' } as const;
/** given = 이미 받는 그림(지도 탭 시안 u7_6 이 한 번만 받아 여러 칸에 씀) · fill = 시안 칸을 꽉 채우고 줄은 칸 아래에 겹쳐 띄움 */
/** cells3d = false: 받은 3D 칸 수를 다른 칸(스캔 화면 3D 칸 머리)이 말하면 이 줄에서 뺌(W145 · GATE 34194de4 · 같은 수 두 번 없음) */
/** quiet = 받은 칸 0 의 빈 상태 글 없음(PC 스캔 화면 스캔 중 · 쌓이는 지도 자리만 · W152 mai 08:30). 두 층을 다 끈 까닭 글(누른 데 대한 답)은 그대로 */
export function MapBox({ robot, p, link, given, fill, cells3d = true, quiet }: { robot: string; p: MappingProgress; link: number; given?: SlamPic; fill?: boolean; cells3d?: boolean; quiet?: boolean }) {
  const own = useSlamLive(robot, given ? null : p, link), pic = given ?? own;
  const [lio, setLio] = useState(true), [gl, setGl] = useState(true);
  const gp = obj(p.glim_preview);
  const same = !!gp && pic.sid === p.session_id && pic.rev === p.revision && pic.frame != null && pic.frame === gp.frame_id;
  const only = !!gp && !same && gl && !lio;   // only = 기준이 달라 GLIM 만 보는 중
  const onLio = same ? lio : !only, onGl = same ? gl : only, hide = !onLio;
  const over = useMemo(() => (gp && onGl ? { cells: gp.cells ?? [], res: gp.resolution ?? 0.25 } : null), [gp, onGl]);   // 칸 검사·1024칸 상한은 SlamView(cleanOver)
  const shown = useMemo(() => (only ? { ...pic, pose: null } : pic), [pic, only]);
  const walk = WALK.flatMap(([k, name, f]) => { const x = p[k]; return ok(x) ? [[k, name, f, x] as const] : []; }), moving = walk.some(([, , , x]) => x > 0);
  const pick = (to: 'lio' | 'gl') => (same ? (to === 'lio' ? setLio((v) => !v) : setGl((v) => !v)) : (setLio(to === 'lio'), setGl(to === 'gl')));
  return <>
    <div style={fill ? { position: 'absolute', inset: 0 } : { position: 'relative', aspectRatio: '640 / 400', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--line)' }} data-make-mapbox>
      <SlamView pic={shown} over={over} hideBase={hide} empty={hide ? '보이게 고른 지도에 아직 받은 칸이 없습니다.' : quiet ? '' : moving ? '로봇은 지도를 만드는 중 · 화면에 아직 받은 칸이 없습니다.' : '아직 받은 지도가 없습니다.'} /></div>
    {fill ? <div className="g dk" style={{ left: '20px', bottom: '20px', maxWidth: 'calc(100% - 40px)', padding: '10px 14px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12.5px' }} data-mapbox-rows>
    {gp && <div className="fh-row" style={{ flexWrap: 'wrap', alignItems: 'center' }} data-glim-preview={same ? 'over' : 'apart'}>
      <span role="group" aria-label="겹쳐 보기 고르기" className="fh-row">
        <button type="button" className="btn" aria-pressed={onLio} data-layer="point_lio" onClick={() => pick('lio')}>실시간 지도</button>
        <button type="button" className="btn" aria-pressed={onGl} data-layer="glim" onClick={() => pick('gl')}>다듬은 지도</button></span>
      <span className="lv-note">다듬은 지도 미리보기, 저장 전{same ? '' : ' · 좌표 맞춤 전이라 겹치지 않고 따로 봅니다'}</span></div>}
    <div className="mx-sum" aria-label="진행" data-progress={p.status}>
      {cells3d && <span><b>{pic.n.toLocaleString('ko-KR')}</b>받은 3D 칸</span>}<span><b>{pic.patches.length.toLocaleString('ko-KR')}</b>받은 2D 조각</span></div>
    {/* 걸은 시간 · 거리 · 모은 점은 스캔 화면 왼쪽 칸에만(지도 위 카드에 두 번 보이지 않게 · W70) */}
    {pic.gap && <p className="lv-note" data-gap>이 세션의 3D 칸은 서버에서 처음부터 받을 수 없습니다. 저장한 뒤 다시 열면 전부 보입니다.</p>}
    </div> : <>
    {gp && <div className="fh-row" style={{ flexWrap: 'wrap', alignItems: 'center' }} data-glim-preview={same ? 'over' : 'apart'}>
      <span role="group" aria-label="겹쳐 보기 고르기" className="fh-row">
        <button type="button" className="btn" aria-pressed={onLio} data-layer="point_lio" onClick={() => pick('lio')}>실시간 지도</button>
        <button type="button" className="btn" aria-pressed={onGl} data-layer="glim" onClick={() => pick('gl')}>다듬은 지도</button></span>
      <span className="lv-note">다듬은 지도 미리보기, 저장 전{same ? '' : ' · 좌표 맞춤 전이라 겹치지 않고 따로 봅니다'}</span></div>}
    <div className="mx-sum" aria-label="진행" data-progress={p.status}>
      <span><b>{pic.n.toLocaleString('ko-KR')}</b>받은 3D 칸</span><span><b>{pic.patches.length.toLocaleString('ko-KR')}</b>받은 2D 조각</span></div>
    {/* 로봇이 보낸 진행 값(서버 MappingProgress)은 이 화면이 받은 칸과 출처가 달라 줄을 나눈다 */}
    {walk.length > 0 && <div className="mx-sum" aria-label="로봇 진행" data-walk-row>
      {walk.map(([k, name, f, x]) => <span key={k} data-walk={WALK_KEY[k]}><b>{f(x)}</b>{name}</span>)}</div>}
    {pic.gap && <p className="lv-note" data-gap>이 세션의 3D 칸은 서버에서 처음부터 받을 수 없습니다. 저장한 뒤 다시 열면 전부 보입니다.</p>}
    </>}
  </>;
}

/** 지도 만들기 상태 · 조회 · 동작 (지도 탭 시안 u7_6 · u7_7 · u7_8 = u7/scan.tsx). 화면이 열릴 때만 그린다(닫으면 언마운트 = 조회 멈춤). made = 이 층에 새 지도가 저장됨(그 판 id, 알림 글).
 *  approved·list = 이 층 지금 승인 판 id·받은 판 목록(받는 중 null) — 지난 SAVED(이미 반영·그 뒤 바뀜)를 다시 알리지 않게.
 *  지도 만들기는 지도 탭에서만(11-25 RB-SLAM-WEB4 — 조종 화면 오른쪽 칸 «지도 만들기» 없앰) */
export function useMakeMap({ floor, user, robots, places, cancel, made, approved, list, demo = false }: { floor: string; user: User; robots: Robot[]; places: Place[]; cancel?: AbortSignal; made: (version: string, text: string) => void;
  approved: string | null; list: MapVersion[] | null; demo?: boolean }) {
  const mine = makers(user, robots, demo);
  const [rid, setRid] = useState(() => (mine.find((r) => r.online && r.owner === user.id) ?? mine.find((r) => r.online) ?? mine[0])?.id ?? ''), robot = mine.find((r) => r.id === rid);
  const [prog, setProg] = useState<MappingProgress | null | undefined>(), [n, setN] = useState(0), [busy, setBusy] = useState(false);
  const [doing, setDoing] = useState('');   // 답을 기다리는 동작(그 단추에 회전 표시 · W135)
  const [msg, setMsg] = useState<Msg>(null), [poll, setPoll] = useState(''), [ask, setAsk] = useState(false), [stale, setStale] = useState(false);
  const inflight = useRef(0);   // 답을 기다리는 동작 수(취소는 저장과 겹칠 수 있음 · 다 끝나야 busy 풀림)
  const [link, setLink] = useState(0), lost = useRef(false);   // 조회가 끊겼다 이어지면 link+1 — 3D 칸을 처음부터 다시 받는다(slammap)
  const madeRef = useRef(made); madeRef.current = made;
  // 데모 층 · 데모 로봇 = 서버 대신 그 층 승인 지도 재생(같은 계약 모양 · W132). 판은 부를 때 읽음
  const verRef = useRef<MapVersion | null>(null); verRef.current = list?.find((x) => x.id === approved) ?? null;
  const src: SlamApi = useMemo(() => (demo && rid ? demoSlamApi(rid, () => verRef.current) : api), [demo, rid]);
  const startAt = useRef({ sid: '', t: 0 });   // 이 화면이 그 세션의 «시작하는 중»을 처음 본 때(서버·이 PC 시계 차이를 섞지 않게 이 PC 시계만)
  const phone = usePhone(), drive = !!robot && canDrive({ user, phone }, robot), how = drive ? '이 창의 조종 단추나 키보드로' : '폰 조종 화면으로';
  // 진행 중인 동안 SCAN_POLL_MS 마다 조회. 언마운트·로봇 바꿈은 AbortSignal 로 진행 중 요청까지 거둔다
  useEffect(() => {
    if (!rid) return;
    const ac = new AbortController(), off = () => ac.abort();
    let t: ReturnType<typeof setTimeout> | undefined;
    cancel?.addEventListener('abort', off);
    const go = async () => {
      try {
        const x = (await src.slam(rid, ac.signal)) ?? null;
        if (ac.signal.aborted) return;
        setProg(x); setPoll(''); setScanning(rid, !!x && SCAN_LIVE.has(x.status));   // 걷기 모드 잠금(W132 · gait.tsx)
        if (lost.current) { lost.current = false; setLink((k) => k + 1); }
        if (x && LIVE.has(x.status)) t = setTimeout(go, SCAN_POLL_MS);
      } catch (e) {
        const f = e as ApiFail;
        if (f.code === 'CANCELED' || ac.signal.aborted) return;
        setPoll(f.status === 0 || f.status >= 500 ? POLL_RETRY : `진행 상황을 받지 못했습니다. ${f.message}`); lost.current = true;   // 잠깐 실패면 마지막 상태 그대로(prog 안 지움)
        if (f.status === 0 || f.status >= 500) t = setTimeout(go, 1000);   // 4xx(권한 등)는 다시 묻지 않는다
      }
    };
    go();
    return () => { ac.abort(); clearTimeout(t); cancel?.removeEventListener('abort', off); };
  }, [rid, n, src, cancel]);   // 세션 신호가 바뀌면(다시 로그인) 새 신호에 묶는다
  // 완료는 서버 값만으로: 이 층·이 세션의 SAVED + map_version_id 이고, 그 판이 아직 화면에 반영되지 않았으면(승인 판이 아님·목록에 없거나 승인 상태) 알린다.
  // 저장 응답이 끊겼거나 창을 닫았다 다른 층을 거쳐 돌아와도 같은 판정. 다른 층 SAVED 는 소모하지 않는다. RECEIVED_ONLY 는 창 안 안내로(닫지 않음)
  // 저장 뒤 서버 후처리(A1): 이 층 SAVED 세션의 GET .../post 를 1초마다(끝남 · 실패 · 일 없음까지). undefined = 아직 모름
  // 받은 범위만 보관(RECEIVED_ONLY)도 원본이 뒤에 올라오면 서버가 GLIM 으로 다듬는다 → 같은 처리 화면으로 진행을 보인다(팀장 12/04 17:54 · 세션 83ad986e)
  const saved = (prog?.status === 'SAVED' || prog?.status === 'RECEIVED_ONLY') && prog.floor_id === floor ? prog : null, sid = saved?.session_id ?? '';
  const [post, setPost] = useState<MappingPostJob | null | undefined>(), [pn, setPn] = useState(0), [postMsg, setPostMsg] = useState(''), [postWait, setPostWait] = useState(false);
  const glimRun = saved?.source === 'point_lio' || saved?.pipeline === 'point_lio+glim';   // 이 길만 후처리가 있음 · 그 밖(옛 길)은 null = 후처리 없음
  useEffect(() => {
    setPost(undefined); setPostMsg(''); setPostWait(false); if (!sid || !rid) return;   // 후처리 글은 이 로봇 · 이 저장 세션 것만(로봇 · 세션이 바뀌면 지움 · Codex 51637300 P2)
    const ac = new AbortController(); let t: ReturnType<typeof setTimeout> | undefined, bad = 0;   // bad = 잇달아 실패한 5xx · 끊김 수(성공하면 0)
    const go = async () => {
      try {
        const j = (await src.slamPost(rid, sid, ac.signal)) ?? null;
        if (ac.signal.aborted) return;
        bad = 0; setPostMsg('');
        // Point-LIO 길에서 null = 아직(로봇이 원본을 올리기 전 · app-lx 03:07) → 기다리며 다시 물음
        if (!j && glimRun) { setPostWait(true); t = setTimeout(go, 1000); return; }
        setPostWait(false); setPost(j);
        if (j && (j.state === 'DONE' ? !j.map_version_id && !postUnpublished(j) : j.state !== 'FAILED')) t = setTimeout(go, 1000);   // DONE 이어도 승인 판 등록 전(null)이면 계속 물음(W6 S1-13)
      } catch (e) {
        const f = e as ApiFail;
        if (f.code === 'CANCELED' || ac.signal.aborted) return;
        if (f.status === 404 || f.status === 409) return setPost(null);   // 후처리 없음(옛 방식 · Point-LIO 아님) = 저장 끝
        // 4xx(권한 등) = 다시 물어도 같음 → 바로 멈추고 글(A1 낮음). 5xx · 끊김 = 1 · 2 · 4 s 뒤 세 번만, 그래도 안 되면 멈추고 글
        if (f.status > 0 && f.status < 500) return setPostMsg(postStop(actFail(f)));
        if (bad >= POST_BACKOFF_MS.length) return setPostMsg(POST_GAVE_UP);
        t = setTimeout(go, POST_BACKOFF_MS[bad++]);
      }
    };
    go();
    return () => { ac.abort(); clearTimeout(t); };
  }, [rid, sid, pn, src, glimRun]);
  const retry = async () => {
    if (busy || !sid) return;
    setBusy(true); setPostMsg('');
    try { setPost(await src.slamPostRetry(rid, sid, liveSig(cancel))); setPn((k) => k + 1); }
    catch (e) { const f = e as ApiFail; setPostMsg(f.code === 'CANCELED' ? CUT : actFail(f)); }
    finally { setBusy(false); }
  };
  // 후처리 끝(DONE) = 서버가 만든 승인 판을 엶(u7_3 · u7_4 · A1-4)
  useEffect(() => {
    // GLIM 발산 = 다듬은 판 없음 → 이 세션의 실시간 지도 판을 엶(결재 없이 층 지도 · 팀장 12/04)
    if (postDiverged(post) && saved?.map_version_id && sid && !told.has(`${sid}:post`)) { told.add(`${sid}:post`); told.add(sid); madeRef.current(saved.map_version_id, POST_DIVERGED); return; }
    const id = post?.state === 'DONE' ? post.map_version_id ?? null : null;   // 등록 전 null 이면 스캔 묶음 판으로 넘어가지 않고 기다림(W6 S1-13)
    if (!id || !sid || told.has(`${sid}:post`)) return;
    told.add(`${sid}:post`); told.add(sid);
    madeRef.current(id, POST_DONE);
  }, [post, sid, saved?.map_version_id]);
  // 저장 확인(SAVED · 받은 범위만 RECEIVED_ONLY) + 서버 판 번호 = 그 판을 바로 엶(팀장 「스캔 한 번이면 만든 지도는 앱 지도 탭에 바로」 ·
  // Codex 12/06 18:21 VERIFY-GO2X-SCAN4 막음 1: 후처리를 기다리며 「새 지도 처리 중」 에 머물렀다). 서버는 저장할 때 이 판을 이미 층 지도로
  // 승인했고(mapping_storage · 팀장 12/04 17:54), 다듬은 판은 후처리가 끝나면 서버가 그 위에 올린다(층 지도 칸의 처리 단계 줄이 진행을 보임)
  // 이 화면이 진행 중으로 지켜본 세션만 바로 엶. 다시 열었을 때 보이는 지난 저장은 예전 규칙(후처리 없음 · 아직 반영 안 된 판)대로
  const watched = useRef(new Set<string>());
  if (prog && LIVE.has(prog.status)) watched.current.add(prog.session_id);
  useEffect(() => {
    const id = (prog?.status === 'SAVED' || prog?.status === 'RECEIVED_ONLY') && prog.floor_id === floor ? prog.map_version_id : null;
    if (!id || !list || told.has(prog!.session_id)) return;
    const v = list.find((x) => x.id === id), mine = watched.current.has(prog!.session_id);
    if (!mine && (post !== null || prog!.status !== 'SAVED')) return;   // 지난 세션: 후처리가 있으면(또는 아직 모르면) 그 결과로 엶
    told.add(prog!.session_id);
    if ((mine || id !== approved) && (!v || v.status === 'APPROVED')) madeRef.current(id, prog!.status === 'SAVED' ? savedText(prog!) : RECEIVED_SAVED);
  }, [prog, list, approved, post, floor]);
  const act = async (op0: 'start' | 'save' | 'cancel' | 'pause' | 'resume' | 'restart') => {
    if (busy && op0 !== 'cancel') return;   // 취소는 저장 · 시작 답을 기다리는 중에도 보낸다(W134 · 팀장 실기 03:54)
    const op = op0 === 'restart' ? 'start' : op0;
    inflight.current++; setBusy(true); setMsg(null); setAsk(false); setDoing(op);
    try {
      // 시작되지 않은 스캔(notStarted)의 「스캔 시작」: 서버는 FAILED · UNKNOWN 을 열린 세션으로 보아 새 시작을 409 로 거절한다(Codex VERIFY-MAPTAB 막음 2).
      // 받은 점이 없는 세션이라 묻지 않고 먼저 닫은 뒤 새로 시작한다
      if (op0 === 'restart' && prog && notStarted(prog) && OPEN.has(prog.status))
        await src.slamDo(rid, 'cancel', { session_id: prog.session_id }, liveSig(cancel));
      // 진행 상황을 한 번도 못 받아 세션 id 를 모름(첫 조회 실패) = 누를 때 한 번 더 읽고 열린 세션으로(app-lx 04:41). 그것도 실패면 catch 의 「요청이 끊김」
      let sid = prog?.session_id;
      if (op !== 'start' && !sid) {
        let now: MappingProgress | null;
        try { now = (await src.slam(rid, liveSig(cancel))) ?? null; } catch { setMsg({ text: CUT }); return; }   // 다시 읽기도 실패 = 「요청이 끊김 · 다시 누르기」
        setProg(now); setPoll('');
        if (!now || !OPEN.has(now.status)) return;   // 열린 세션이 없음 = 화면이 그 상태를 보임
        sid = now.session_id;
      }
      const x = await src.slamDo(rid, op, op === 'start' ? { floor_id: floor, source: 'point_lio' } : { session_id: sid! }, liveSig(cancel));
      if (op === 'start') setStale(false);
      if (op === 'cancel') { setMsg({ text: CANCELED_TEXT, ok: true }); }
      setProg(x); setScanning(rid, SCAN_LIVE.has(x.status));
    } catch (e) {
      const f = e as ApiFail;
      if (f.code === 'STALE') setStale(true);
      setMsg({ text: scanFail(f) });   // 거둠도 글 한 줄(로그아웃이면 화면이 이미 내려가 보이지 않음)
    } finally { if (--inflight.current <= 0) { inflight.current = 0; setBusy(false); setDoing(''); } setN((k) => k + 1); }   // 성공·실패 모두 서버 상태를 다시 받는다(409 세션 어긋남 등)
  };

  const open = !!prog && (OPEN.has(prog.status) || notStarted(prog)), here = open && prog!.floor_id === floor;
  const elsewhere = open && !here && places.find((x) => x.floor.id === prog!.floor_id);
  const p = here ? prog! : null, isStale = stale || p?.error_code === 'STALE';
  const got = prog?.status === 'RECEIVED_ONLY' && prog.floor_id === floor ? prog : null;
  if (p?.status === 'STARTING' && startAt.current.sid !== p.session_id) startAt.current = { sid: p.session_id, t: Date.now() };
  const slow = p?.status === 'STARTING' && Date.now() - startAt.current.t > SLOW_START_S * 1000;
  const asked = !!p?.times?.save_requested_at, stuck = p?.status === 'FAILED' || p?.status === 'UNKNOWN';
  const rej = p?.last_report_rejection ?? got?.last_report_rejection;
  const postOn = !!saved && (!!post || postWait);   // u7_8 을 후처리 결과로 계속 보임
  return { doing, src, demo, saved, post, postOn, postWait, retry, postMsg, mine, rid, setRid, robot, prog, setProg, busy, msg, setMsg, poll, ask, setAsk, stale, setStale, link, act, drive, how, madeRef, open, here, elsewhere, p, isStale, got, slow, asked, stuck, rej };
}

