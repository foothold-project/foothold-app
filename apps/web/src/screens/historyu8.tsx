/** 기록 탭 PC = 시안 u8 (proto/screens/u8_1 ~ u8_8 · u11_8). 화면 마크업은 시안 body 를 기계적으로 옮긴 것(태그 · class · 순서 · 글 그대로),
 *  시안 머리줄(.bar)은 앱 머리줄 몫이라 뺐다. 고정 글 자리만 서버 값(GET /events · export.csv · records 클립 · 관절 기록 · mark-now)으로 바꾸고,
 *  서버에 값이 없는 자리는 비우거나 잠그고 까닭 한 줄(시안 결 · historyu8.app.css 의 .u8-why).
 *  화면: 목록 u8_1 · 거르기 칩 u8_3 · 사건 자세히 u8_2(클립) · u8_5(모의 실행 클립) · u8_4(기록만) · 내보내기 창 u8_6 → 내려받은 줄 u8_7 · 지금 장면 저장 창 u8_8 · 빈 기록 u11_8 */
import { rawCodes } from '../rawcode';
import { useToast } from '../proto/toasts';
import { langPref, useLang } from '../lang';
import { EmptyArt } from '../emptyart';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import '../proto/ui.pv.css';
import '../proto/pc.pv.css';
import '../proto/dark.pv.css';
import '../proto/light.pv.css';
import './historyu8.css';
import './historyu8.app.css';
import './mission-history-pick.css';
import type { Event as Ev, EventClip, JointLogReplay } from '../../../contracts/ts';
import { ApiFail, api, records } from '../api';
import { batPct, idleSim, myRobots, robotStatus } from '../fake';
import { inApp } from '../screens';
import { useTheme } from '../theme';
import { RehearsalPanel, RunPanel, RunReportU15, hmOf, minSec, stopLabel, takeOpen, type Mode } from './missionreport';
import { findReports, type MissionReport } from './rehearsereport';
import { codeOf } from './missionname';
import { OPEN_EVENT } from '../rehearseisle';
import { RUN_STATUS } from '../run';
import type { RunHistory } from '../../../contracts/ts';
import { CLIP_EXPIRED, DOWNLOAD_EXPIRED, clipEvent, fail, mediaExpired, playable, reason, videoOf } from './records';
import { BAD_DAY, MODE_SWITCHES, NONE, QUICK, full, historyRange, isEvent, namesOf, params, evText, sentence, sevOf, shape, stamp, told, useEvents, why, type Filter, type HistoryCtx, type Names } from './history';
import { RELOAD_MS, transient } from './field-settings';
import { JointReplay, tiltDeg } from './simhistory';
import { MapImage } from '../mapframe';
import { isVersion, toPixel } from './mapbase';
import type { MapVersion } from '../../../contracts/ts';
import { stageGrow } from '../stage';
import { Pick as FieldPick } from './u4/pick';
import { GAITS, GAIT_NOTE } from '../gait';
import { Turn } from './pageturn';

/** 시안 아이콘(lucide 그대로 · 시안 html 에서 뽑음). key · fileCheck 는 시안에 없는 묶음(조종권 · 결재)이라 앱 기록 타일 아이콘(lucide key-round · file-check) */
const IC = {
  bell: <><path d="M10.268 21a2 2 0 0 0 3.464 0" /><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" /></>,
  grid: <><rect width="7" height="7" x="3" y="3" rx="1" /><rect width="7" height="7" x="14" y="3" rx="1" /><rect width="7" height="7" x="14" y="14" rx="1" /><rect width="7" height="7" x="3" y="14" rx="1" /></>,
  shield: <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />,
  task: <><rect width="8" height="4" x="8" y="2" rx="1" ry="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="M12 11h4" /><path d="M12 16h4" /><path d="M8 11h.01" /><path d="M8 16h.01" /></>,
  mount: <path d="m8 3 4 8 5-5 5 15H2L8 3z" />,
  link: <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>,
  map: <><path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z" /><path d="M15 5.764v15" /><path d="M9 3.236v15" /></>,
  user: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
  warn: <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>,
  alert: <><circle cx="12" cy="12" r="10" /><line x1="12" x2="12" y1="8" y2="12" /><line x1="12" x2="12.01" y1="16" y2="16" /></>,
  info: <><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></>,
  robot: <><path d="M4 13h11l3-3h2v4l-2 1H5z" /><path d="M6 15l-1 4M10 15v4M14 15v4M17 15l1 4" /></>,
  server: <><rect width="20" height="8" x="2" y="2" rx="2" ry="2" /><rect width="20" height="8" x="2" y="14" rx="2" ry="2" /><line x1="6" x2="6.01" y1="6" y2="6" /><line x1="6" x2="6.01" y1="18" y2="18" /></>,
  search: <><path d="m21 21-4.34-4.34" /><circle cx="11" cy="11" r="8" /></>,
  flag: <path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528" />,
  dl: <><path d="M12 15V3" /><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /></>,
  play: <path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" />,
  film: <><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M7 3v18" /><path d="M3 7.5h4" /><path d="M3 12h18" /><path d="M3 16.5h4" /><path d="M17 3v18" /><path d="M17 7.5h4" /><path d="M17 16.5h4" /></>,
  back: <path d="m15 18-6-6 6-6" />,
  cal: <><path d="M8 2v4" /><path d="M16 2v4" /><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" /></>,
  video: <><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" /><rect x="2" y="6" width="14" height="12" rx="2" /></>,
  cube: <><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" /></>,
  pause: <><rect x="14" y="3" width="5" height="18" rx="1" /><rect x="5" y="3" width="5" height="18" rx="1" /></>,
  repeat: <><path d="m17 2 4 4-4 4" /><path d="M3 11v-1a4 4 0 0 1 4-4h14" /><path d="m7 22-4-4 4-4" /><path d="M21 13v1a4 4 0 0 1-4 4H3" /></>,
  pin: <><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" /><circle cx="12" cy="10" r="3" /></>,
  angle: <><path d="M4 20h16" /><path d="M6 20 16 6" /><path d="M6 20a8 8 0 0 1 3.5-6.6" /></>,
  gauge: <><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></>,
  x: <><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>,
  check: <path d="M20 6 9 17l-5-5" />,
  key: <><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></>,
  fileCheck: <><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4M9 15l2 2 4-4" /></>,
};
const Ic = ({ d, s = 16, style }: { d: ReactNode; s?: number; style?: CSSProperties }) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${s}px`, height: `${s}px`, ...style }} aria-hidden="true">{d}</svg>;

/** 시안 묶음(u8_1 왼쪽). 모드 전환은 분류를 가로질러 사건 코드로 조회한다. */
export const GROUPS: { k: Ev['category'] | '' | typeof MODE_SWITCHES; name: string; ic: ReactNode }[] = [
  { k: '', name: '전체', ic: IC.grid }, { k: 'SAFETY', name: '안전', ic: IC.shield }, { k: 'RUN', name: '임무', ic: IC.task }, { k: MODE_SWITCHES, name: '모드 전환', ic: IC.mount },
  { k: 'LINK', name: '연결 · 시스템', ic: IC.link }, { k: 'ROUTE', name: '지도', ic: IC.map }, { k: 'ACCOUNT', name: '사용자 작업', ic: IC.user },
  { k: 'LEASE', name: '조종권', ic: IC.key }, { k: 'APPROVAL', name: '결재', ic: IC.fileCheck },
];
const groupOf = (c: string) => GROUPS.find((g) => g.k === c);
/** 등급 칸(.lv r · w · i · m): 서버 severity(INFO 로 저장된 실패 코드는 주의 · history sevOf), 「지금 장면 저장」(RECORD_MARKED)은 시안 「남김」 */
type Lv = 'r' | 'w' | 'i' | 'm';
const LV: Record<Lv, [string, ReactNode]> = { r: ['위험', IC.warn], w: ['주의', IC.alert], i: ['정보', IC.info], m: ['남김', IC.flag] };
const LV_COLOR: Record<Lv, string> = { r: '#ff4d4f', w: '#f2b705', i: '#c3cad5', m: 'var(--pr3)' };
const lvOf = (e: Ev): Lv => (e.code === 'RECORD_MARKED' ? 'm' : ({ bad: 'r', warn: 'w' } as Record<string, Lv>)[sevOf(e)[0]] ?? 'i');
/** 등급 거르기 = 서버 severity 한 값 */
const SEVS: [string, Lv][] = [['ERROR', 'r'], ['WARN', 'w'], ['INFO', 'i']];
const SEV_NAME: Record<string, string> = { ERROR: '위험', WARN: '주의', INFO: '정보' };

/** 사건 제목: 서버 문장(시각 접두 뗌 · 모르는 로봇 사건 코드는 한국어) */
const title = (e: Ev) => modeTitle(e) ?? evText(e);
/** 모드 전환 제목(조정 12/03 18:00): 서버 문장은 모드 값 그대로(「classic(으)로」)라 표시 이름(Classic · Sports · START · AME-2)과 그 이름 소리에 맞는 조사로 다시 씀. 예전 줄도 data.to 로 */
const PARTICLE: Record<string, string> = { classic: '으로' };   // 클래식(받침 ㄱ) 으로 · 스포츠 · 스타트 · 에이엠이투 로
export function modeTitle(e: Ev) {
  if (e.code !== 'MODE_CHANGED' || langPref() === 'en') return null;
  const to = e.data?.to, robot = e.message_params?.robot, m = GAITS.find((x) => x.g === to);
  return m && typeof robot === 'string' ? `${sentence(robot)} 걷기 모드가 ${m.name} ${PARTICLE[m.g] ?? '로'} 바뀌었습니다.` : null;
}
/** 상세 머리의 짧은 사건 이름(승인 u8_2_fall 「넘어짐」 · 조정 12/03 18:48 ①): 이름 · 칩 · 단추가 한 줄. 긴 서버 문장은 목록 · 툴팁(title) 에. 모르는 코드는 문장 그대로(한 줄에서 말줄임) */
const SHORT: Record<string, string> = {
  ROBOT_FALL_OBSERVED: '넘어짐', ROBOT_FALL_RECOVERED: '일어섬', MODE_CHANGED: '모드 전환', GAIT_CHANGED: '모드 전환', GO2_GAIT: '모드 전환 요청',
  RECORD_MARKED: '지금 장면 저장', JOINT_TEMP_OUTLIER: '관절 온도 이상', JOINT_TEMP_SPIKE: '관절 온도 급등', STOP: '정지', SERVER_LINK_LOST: '연결 끊김',
  AGENT_DISCONNECTED: '연결 끊김', AGENT_CONNECTED: '연결됨', LOGIN: '로그인', PHOTO_STORED: '사진 저장', SENSOR_LOG_STORED: '센서 기록 저장',
};
export const shortTitle = (e: Ev) => (langPref() === 'en' ? null : SHORT[e.code ?? '']) ?? title(e);
/** 잦은 연결 · 로그인 사건 묶기(조정 12/03 18:00 · 운영 목록도 「K-09 서버에 다시 연결합니다 · 연결이 닫혔습니다」 로 덮임):
 *  같은 날 같은 로봇의 연결 사건 · 같은 사람의 로그인 사건은 가장 최근 한 줄에 「외 N 건」 으로 접는다(사이에 낀 다른 사건은 그대로 보임) */
const NOISE: Record<string, string> = Object.fromEntries([
  ...['AGENT_CONNECTED', 'AGENT_DISCONNECTED', 'SERVER_RETRY', 'SERVER_CLOSED', 'SERVER_LINK_LOST', 'ROBOT_AUTH_PENDING'].map((c) => [c, 'link']),
  ...['LOGIN', 'TOKEN_REFRESHED', 'SESSION_REVOKED'].map((c) => [c, 'login'])]);
export function foldNoise(list: Ev[]) {
  const out: Ev[] = [], more = new Map<string, number>(), head = new Map<string, string>();
  for (const e of list) {
    const kind = NOISE[e.code ?? ''], who = kind === 'link' ? e.robot_id : e.user_id ?? e.robot_id;
    const key = kind && who ? `${kind}:${who}:${dayOf(stamp(e)).key}` : '', first = key ? head.get(key) : undefined;
    if (first) { more.set(first, (more.get(first) ?? 0) + 1); continue; }
    if (key) head.set(key, e.id);
    out.push(e);
  }
  return { list: out, more };
}
/** 한 쪽 묶기: 받은 사건(최신순)을 foldNoise 처럼 묶되 앞 rows 줄만 쓴다. used = 그 줄들에 쓴 원래 사건 수(다음 쪽이 여기서 시작),
 *  묶음 「외 N 건」 은 used 안의 것만 센다(다음 쪽 사건을 미리 세지 않음) */
/** room = 줄 칸 높이(px): 날짜 줄(40 px)이 몇 개 끼든 줄(96 px)과 합이 칸 안에 들 만큼만 담는다(12/03 시안 unit5 「날짜 줄 셋이면 6 줄」 · 마지막 줄이 잘리지 않게) */
export function foldPage(list: Ev[], rows: number, room = Infinity) {
  const out: Ev[] = [], more = new Map<string, number>(), head = new Map<string, string>();
  let used = 0, days = 0, last = '';
  for (const e of list) {
    const kind = NOISE[e.code ?? ''], who = kind === 'link' ? e.robot_id : e.user_id ?? e.robot_id;
    const key = kind && who ? `${kind}:${who}:${dayOf(stamp(e)).key}` : '', first = key ? head.get(key) : undefined;
    if (first) { more.set(first, (more.get(first) ?? 0) + 1); used++; continue; }
    if (out.length >= rows) break;
    const d = dayOf(stamp(e)).key, nd = days + (d !== last ? 1 : 0);
    if (out.length && (out.length + 1) * 96 + nd * 40 > room) break;
    if (key) head.set(key, e.id);
    out.push(e); used++; days = nd; last = d;
  }
  return { list: out, more, used };
}
/** 화면이 거른 목록(재생 가능한 클립만)에서 foldPage 가 쓴 수 → 서버 응답에서 쓴 수: 거른 목록의 다음 사건 앞까지.
 *  다 썼으면 응답 전부(Codex 23:14 전수 조사: 응답 길이로 잡아 9 건 중 3 줄만 보이고 다음 쪽이 9 부터라 4~9 가 빠졌음) */
export function rawUsed(raw: Ev[], kept: Ev[], used: number) {
  if (used >= kept.length) return raw.length;
  const i = raw.indexOf(kept[used]);
  return i < 0 ? raw.length : i;
}
/** 묶음 도움말(온 글 그대로 = 영어판 사전 키 · 조사 「을」 · LIST 56 Codex 재검증 01:48) */
const FOLD_TITLE: Record<string, string> = { link: '이날 같은 연결 사건을 이 줄에 묶었습니다', login: '이날 같은 로그인 사건을 이 줄에 묶었습니다' };
/** 날짜 묶음 머리(u8_1 「오늘 · 11월 26일」): 현지 날짜 */
function dayOf(iso: string) {
  const d = new Date(iso), t = new Date(), y = new Date(); y.setDate(t.getDate() - 1);
  const k = d.toLocaleDateString('sv'), md = `${d.getFullYear() !== t.getFullYear() ? `${d.getFullYear()}년 ` : ''}${d.getMonth() + 1}월 ${d.getDate()}일`;
  return { key: k, label: k === t.toLocaleDateString('sv') ? `오늘 · ${md}` : k === y.toLocaleDateString('sv') ? `어제 · ${md}` : md, md };
}
const clock = (iso: string) => new Date(iso).toTimeString().slice(0, 8);
const hm = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
/** 실제 · 데모 · 모의 실행 표지(로봇 목록의 sim · demo 값, 모르면 없음). 데모는 로봇 탭 · 임무 탭과 같은 「데모」(fleetorder KIND_NAME · 다듬기 36 H26) */
const simName = (sim: boolean | undefined, demo = false) => (sim === undefined ? '' : demo ? '데모' : sim ? '모의 실행' : '실제');
const photoOf = (e: Ev) => (e.code === 'PHOTO_STORED' && typeof e.data?.photo_id === 'string' && e.data.photo_id ? e.data.photo_id : '');
/** 클립 자리 글(u8_1 .noclip · .cl.no): 클립을 원한 사건(data.clip 참)만 클립 칸. 영상 장면 그림은 posterOf(data.poster_url).
 *  정보 등급은 등급 칸 「정보」 와 같은 말(시안 「정보 단계」)을 클립 칸에 다시 쓰지 않고 「기록만」 한 번(클립 길이 칸은 비움 · W182 · 5195 흐름 13) */
/** 방금 일어난 사건의 클립을 기다리는 시간 (서버: 사건 뒤 5 초 · 넘어짐은 일어설 때까지 60 초 안 + 그리기) */
export const CLIP_WAIT_MS = 120_000;
/** 클립을 원했고 아직 영상이 없는 방금 사건: 목록 · 자세히가 다시 읽는다 */
export const clipComing = (e: Ev, at = Date.now()) => clipEvent(e) && clipDuration(e) === null && at - Date.parse(e.at) < CLIP_WAIT_MS;
export function noClip(e: Ev): [string, string] {
  if (clipEvent(e)) return ['클립 요청됨', '영상 미생성'];
  if (e.code === 'PHOTO_STORE_FAILED') return ['사진 저장 실패', '기록만'];
  if (e.data?.clip === false) return e.severity === 'INFO' ? ['기록만', ''] : e.severity === 'WARN' ? ['골라서 · 안 남김', '안 남김'] : ['안 남김', '안 남김'];
  return e.severity === 'INFO' ? ['기록만', ''] : ['기록만', ''];
}
function clipDuration(e: Ev) {
  const video = videoOf(e);
  if (!video || typeof video !== 'object' || !('id' in video) || typeof video.id !== 'string' ||
      !('start_at' in video) || typeof video.start_at !== 'string' ||
      !('end_at' in video) || typeof video.end_at !== 'string') return null;
  const seconds = (Date.parse(video.end_at) - Date.parse(video.start_at)) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}
/** 클립 장면 그림(u8_1 .th 사진 자리): 서버가 클립을 쓸 때 만든 영상 첫 장면(data.poster_url · 같은 서버 주소만). 없으면 회색 바탕 ▶ */
export const posterOf = (e: Ev) => { const u = e.data?.poster_url; return typeof u === 'string' && u.startsWith('/api/v1/robots/') ? u : ''; };
/** 조종권이 임무로 돌아간 사건(RUN_HANDBACK): 사람이 돌려줌(data.reason manual) · 자동(끊김 · 화면 숨김 · 신호 끊김 · 기간 끝). 문장은 서버 message 그대로 */
export function handback(e: Ev): 'manual' | 'auto' | null {
  if (e.code !== 'RUN_HANDBACK' && !e.message_code?.startsWith('RUN_HANDBACK')) return null;
  return e.data?.reason === 'manual' ? 'manual' : 'auto';
}
const HANDBACK: Record<'manual' | 'auto', string> = { manual: '사람이 돌려줌', auto: '자동' };
/** 모드 전환 사건(u8_4)의 이전 · 새 모드: 사건 data.from · data.to(걷기 모드 이름). 둘 다 있을 때만 두 모드 카드, 없으면 문장 카드 하나 */
const modeName = (g: string) => { const m = GAITS.find((x) => x.g === g); return { name: `${m?.name ?? g} Mode`, note: GAIT_NOTE[g] ?? '' }; };
export function modeMove(e: Ev) {
  const from = e.data?.from, to = e.data?.to;
  return typeof from === 'string' && from && typeof to === 'string' && to && from !== to ? { from: modeName(from), to: modeName(to) } : null;
}
/** 사건 그때 값(단위 5 3 차): 서버가 클립을 쓸 때 상태 기록에서 채운 data.scene(걸음 모드 · 지도 좌표 · 층 · 사건 전 속도 · 알린 사람 수).
 *  넘어짐은 data.fall 의 같은 값. 서버가 값을 안 준 칸은 null */
export function sceneOf(e: Ev) {
  const obj = (x: unknown) => (x && typeof x === 'object' ? x as Record<string, unknown> : {});
  const s = obj(e.data?.scene), f = obj(e.data?.fall);
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const str = (x: unknown) => (typeof x === 'string' && x ? x : null);
  const xy = (x: unknown) => (Array.isArray(x) && x.length === 2 && x.every((v) => num(v) !== null) ? x as [number, number] : null);
  return {
    gait: str(s.gait), pos: xy(s.position_m) ?? xy(f.position_m), floor: str(s.floor_name) ?? str(f.floor_name),
    speed: num(s.prior_speed_mps) ?? num(f.prior_speed_mps),
    notified: num(s.notified_users) ?? (Array.isArray(f.notification_recipients) ? f.notification_recipients.length : null),
    assigned: s.assigned === true || !!obj(obj(e.data?.real_trace).site_assigned).floor_id,
    floorId: str(s.floor_id) ?? str(obj(obj(e.data?.real_trace).site_assigned).floor_id),
  };
}
type Scene = ReturnType<typeof sceneOf>;
/** 일어난 곳 칸(.inf .mm): 장면 그림 + 층 · 지도 좌표. 실기 기록을 현장에 배정해 넣은 사건(scene.assigned)은 그렇게 적는다 */
/** both = 지도 자리 그림과 장면 사진을 둘 다(모드 전환 자세히 · 다듬기 37 H29: 지도 그림이 있으면 사진이 가려져 「사진 없음」 으로 보였음) */
function ScenePlace({ scene, shot, children, both }: { scene: Scene; shot: string; children?: ReactNode; both?: boolean }) {
  const crop = useSiteCrop(scene);
  if (!scene.floor && !scene.pos && !children) return null;   // 값이 없으면 칸을 뺌(「서버에 값 없음」 글을 내지 않음)
  const two = !!(both && crop && children);
  return <div className="mm" data-scene-both={two ? '' : undefined}>{two ? <div className="im" data-scene-shot={shot}>{children}</div> : null}<div className="im" data-scene-shot={crop ? 'map' : shot}>{crop ?? children}</div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 }}><span><Ic d={IC.pin} s={15} /> 일어난 곳</span>
      {scene.floor || scene.pos ? <><b style={{ fontSize: '17px' }} data-scene-place>{scene.floor ?? `x ${scene.pos![0].toFixed(1)} · y ${scene.pos![1].toFixed(1)}`}</b>
        <span>{scene.floor && scene.pos ? `지도 x ${scene.pos[0].toFixed(1)} · y ${scene.pos[1].toFixed(1)} m` : scene.pos ? '지도 좌표 (m)' : '좌표 기록 없음'}</span>
        {scene.assigned && <span data-scene-assigned title="현장만 배정 · 관절 · 몸 자세 · 시각은 Go2 X 실기 Jetson 기록 그대로">현장 배정</span>}</>
        : null}</div></div>;
}
/** 일어난 곳 그림(승인 u8_2_fall · 조정 12/03 18:00): 그 층의 지금 승인 지도에서 사건 자리 둘레 24 m 를 잘라 빨간 점. 층 · 좌표 · 승인 지도가 없으면 null(장면 그림으로) */
const CROP_M = 24;
const CROP_TONE = { dark: { bg: '#262c32', wall: '#9aa4ad' }, light: { bg: '#E9ECEA', wall: '#5E6662' } };
function useSiteCrop(scene: Scene): ReactNode {
  const [v, setV] = useState<MapVersion | null>(null), floor = scene.floorId, tone = CROP_TONE[useTheme()[1] ? 'light' : 'dark'];
  useEffect(() => {
    setV(null);
    if (!floor || !scene.pos) return;
    const stop = new AbortController();
    api.versions(floor, stop.signal).then((l) => {
      const ok = l.filter((x) => isVersion(x) && x.status === 'APPROVED').sort((a, b) => b.created_at.localeCompare(a.created_at));
      setV(ok[0] ?? null);
    }, () => setV(null));
    return () => stop.abort();
  }, [floor, !scene.pos]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!v || !scene.pos) return null;
  const [px, py] = toPixel(v, scene.pos[0], scene.pos[1]), half = CROP_M / 2 / v.resolution;
  return <svg viewBox={`${px - half} ${py - half * 0.92} ${half * 2} ${half * 1.84}`} preserveAspectRatio="xMidYMid slice" aria-hidden data-site-crop={v.id}
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}>
    <rect x={px - half * 2} y={py - half * 2} width={half * 4} height={half * 4} style={{ fill: tone.bg }} />
    <MapImage id={v.id} width={v.width} height={v.height} tint={tone.wall} />
    <circle cx={px} cy={py} r={half * 0.16} style={{ fill: 'rgba(255,77,79,.3)' }} />
    <circle cx={px} cy={py} r={half * 0.08} style={{ fill: '#ff4d4f', stroke: '#fff', strokeWidth: half * 0.022 }} />
  </svg>;
}
const SpeedCell = ({ scene }: { scene: Scene }) => scene.speed === null ? null : <div style={{ flex: '1' }}><span>사건 전 속도</span><b data-scene-speed><Ic d={IC.gauge} s={20} />{scene.speed.toFixed(1)} m/s</b><span>사건 전 3 초 평균</span></div>;
const AlertCell = ({ scene }: { scene: Scene }) => <div style={{ flex: '1.2' }}><span>알림</span>{scene.notified ? <><b data-scene-alert><Ic d={IC.bell} s={20} />{`${scene.notified} 명에게`}</b><span>이 사건에 묶인 알림</span></>
  : <b className="u8-none" data-scene-alert="none"><Ic d={IC.bell} s={20} />알림 없음</b>}</div>;
const DISABLED = { 'aria-disabled': true, tabIndex: -1 } as const;

/** 내려받기(F-LG-05): 서버 CSV 그대로 파일로. 10,000 행 넘으면 서버가 거절(EXPORT_LIMIT) · 동시 내보내기 429 RATE_LIMITED. 만든 URL 은 정리 */
async function download(q: URLSearchParams, name: string, cancel?: AbortSignal) {
  if (inApp()) throw new Error('앱에서는 파일을 내려받을 수 없습니다. PC 브라우저에서 내보내세요.');   // WebView 는 blob <a download> 를 받지 않는다
  let url = '';
  try {
    const b = await api.exportEvents(q, cancel), a = document.createElement('a');
    url = URL.createObjectURL(b);
    a.href = url; a.download = name; a.click();
    return { name, size: b.size };
  } catch (e) {
    const x = e instanceof ApiFail ? e : null;
    if (x?.code === 'CANCELED') throw x;
    throw new Error(x?.code === 'EXPORT_LIMIT' ? '내보낼 기록이 너무 많습니다(10,000개 넘음). 기간을 줄이거나 묶음 · 등급을 골라 다시 내보내세요.'
      : x?.code === 'RATE_LIMITED' ? '다른 기록 내보내기가 아직 끝나지 않았습니다. 잠시 뒤 다시 내보내세요.'
        : `내보내지 못했습니다. ${x?.message ?? '파일을 만들지 못했습니다. 다시 시도하세요.'}`);
  } finally {
    if (url) setTimeout(() => URL.revokeObjectURL(url), 0);   // 내려받기가 시작된 뒤 정리
  }
}
const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const mmdd = (d: string) => d.slice(5).replace('-', '');
/** 파일 이름(시안 u8_7 「foothold-기록-1120-1126」 꼴) */
/** 내려받는 파일 이름 앞: 영어판은 영어(파일 이름은 화면 글이 아니라 사전이 옮기지 못함 · 06:00 조정), 한국어판은 그대로 */
const FILE = () => (langPref() === 'en' ? { log: 'history', ev: 'event', run: 'run', from: 'start', to: 'now' } : { log: '기록', ev: '사건', run: '실행', from: '처음', to: '지금' });
const fileName = (from: string, to: string) => { const w = FILE(); return `foothold-${w.log}-${from || to ? `${from ? mmdd(from) : w.from}-${to ? mmdd(to) : w.to}` : new Date().toLocaleDateString('sv')}.csv`; };
type Got = { name: string; size: number };

type View = { at: 'list' } | { at: 'report' } | { at: 'run' } | { at: 'event'; e: Ev };
export function HistoryU8(c: HistoryCtx) {
  const light = useTheme()[1], n = namesOf(c), en = useLang() === 'en';
  const [f, setF] = useState<Filter>(NONE), [quick, setQuick] = useState(-1);
  const [search, setSearch] = useState('');
  // 한 쪽 = 줄 칸 높이를 재어 드는 줄 수(줄 96 px · 날짜 줄 40 px 하나를 빼고 셈 · 둘째 날짜 줄은 foldPage room 이 거름 · 팀장 18:47 img19 「6 줄만 · 한 줄 자리 빔」) · 팀장 22:30 그림 242 「한 쪽에 한 줄」). 잦은 연결 · 로그인 묶기(외 N 건)를 지키면서 줄을 채우려고
  // 한 쪽에 ROWS × 4 건을 서버 offset 으로 받아 묶은 뒤 앞 ROWS 줄만 쓰고, 다음 쪽은 이 쪽에서 실제로 쓴 원래 사건 뒤부터 받는다(쪽 시작 offset 을 기억).
  const rowsEl = useRef<HTMLDivElement>(null), [ROWS, setRows] = useState(() => Math.max(1, pageRows() - 1)), [room, setRoom] = useState(Infinity);
  const settled = useRef(false);   // 받는 중에는 재지 않음(받는 중 글 · 수 글이 칸 높이를 바꿔 줄 수가 6 ↔ 7 로 오가며 다시 받기를 되풀이했음 · 22:47 격리 스택)
  useEffect(() => {
    const el = rowsEl.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const fit = () => { const h = el.clientHeight; if (h > 0 && settled.current) { setRows(Math.max(1, Math.floor((h - 8 - 40) / 96))); setRoom(h - 8); } };
    const o = new ResizeObserver(fit); o.observe(el); fit();
    return () => o.disconnect();
  });
  const LIMIT = 100;
  const fk = `${params(f)?.toString() ?? 'bad'}|${ROWS}`, [pgAt, setPgAt] = useState<{ k: string; pg: number; starts: number[] }>({ k: fk, pg: 0, starts: [0] });
  const cur = pgAt.k === fk ? pgAt : { k: fk, pg: 0, starts: [0] }, pg = cur.pg, start = cur.starts[pg] ?? 0;
  const ev = useEvents(f, c.cancel, LIMIT, false, pg, start);
  // 「재생 가능한 클립만」(#26): 서버가 has_clip 을 모르면(8830 · 전부 돌려줌) 영상이 있는 사건만 화면이 거른다(서버 has_clip 과 같은 표지)
  settled.current = !ev.busy;
  const kept = f.clips ? ev.items.filter(playable) : ev.items, folded = foldPage(kept, ROWS, room), items = folded.list;
  const used = rawUsed(ev.items, kept, folded.used), after = start + used;
  // 받은 100 건이 거의 다 묶여 줄이 모자라면(H2 · 다듬기 34: 사용자 작업 로그인 96 건이 한 줄로 묶여 첫 쪽 4 줄) 이 쪽 뒤를 더 받아 줄을 채움(800 건까지)
  const short = !ev.busy && !ev.err && !!ev.next && items.length < ROWS && used >= ev.items.length && ev.items.length < 800;
  const askedMore = useRef<string | null>(null);   // 같은 cursor 를 두 번 받지 않음(빈 응답이 오면 거기서 멈춤)
  useEffect(() => { if (short && ev.next !== askedMore.current) { askedMore.current = ev.next; ev.more(); } }, [short, ev.next]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 「클립 요청됨 · 영상 미생성」 줄: 서버가 클립을 다 쓰면 줄이 바뀌게 3 초마다 다시 읽음 (방금 사건만 · 2 분)
  const coming = !ev.busy && ev.items.some((x) => clipComing(x));
  useEffect(() => {
    if (!coming) return;
    const t = setTimeout(() => ev.refresh(), 3000);
    return () => clearTimeout(t);
  }, [coming, ev.items]);   // eslint-disable-line react-hooks/exhaustive-deps
  const lastPages = useRef(1);
  const [view, setView] = useState<View>({ at: 'list' }), [modal, setModal] = useState<'' | 'export' | 'mark'>(''), [got, setGot] = useState<Got | null>(null);
  const [toast, setToast] = useState<{ text: string; sub: string } | null>(null), [focusErr, setFocusErr] = useState('');
  // 알림은 머리줄 가운데 한 자리(proto/toasts · 팀장 14:33)
  useToast('history-mark', toast ? <span data-mark-out data-tone="info"><span style={{ color: 'var(--pr3)', display: 'flex' }}><Ic d={IC.check} s={20} /></span>{toast.text}{toast.sub && <small>{toast.sub}</small>}
    <button type="button" className="btn" onClick={() => setToast(null)}>닫기</button></span> : null);
  // 예행 보고서는 따로 쪽(팀장 22:30 그림 244 · 승인 u15 흐름): 목록 오른쪽 위 「예행 보고서」 → 보고서 쪽 · 「목록으로」 로 돌아옴. 임무 탭 「기록 탭에서 보기」 로 오면 바로 그 쪽
  const [want, setWant] = useState(takeOpen);
  useEffect(() => { if (want) setView({ at: 'report' }); }, [want]);
  // 이미 기록 탭에 있을 때 위쪽 알림 「예행 보고서 보기」(rehearseisle openReport)
  useEffect(() => { const f = (e: Event) => { takeOpen(); setWant((e as CustomEvent<string>).detail); setView({ at: 'report' }); }; addEventListener(OPEN_EVENT, f); return () => removeEventListener(OPEN_EVENT, f); }, []);
  const [repBusy, setRepBusy] = useState(false), [repNote, setRepNote] = useState('');
  // 임무 보고서 내보내기 = 고른 실행 하나의 사건 CSV
  const repCsv = async (runId: string) => {
    setRepBusy(true); setRepNote('');
    try { const g = await download(new URLSearchParams({ run_id: runId }), `foothold-${FILE().log}-${FILE().run}-${runId}.csv`, c.cancel); setRepNote(`내려받음 · ${g.name} · ${bytes(g.size)}`); }
    catch (x) { if (!(x instanceof ApiFail && x.code === 'CANCELED')) setRepNote(`내보내지 못했습니다. ${(x as Error).message}`); } finally { setRepBusy(false); }
  };
  // 쪽수 = 지금 쪽 + 남은 원래 사건 ÷ 한 쪽 줄 수(묶이면 실제 쪽은 이보다 적음 · 넘기며 줄어듦). total 을 모르는 옛 서버면 지금 쪽 + 다음 쪽이 있는지만
  // 쪽수는 전체 원래 사건 ÷ 한 쪽 줄 수로 고정(H1 · 다듬기 33: 묶인 사건만큼 남은 수로 다시 세면 넘길 때마다 6,883 → 6,882 처럼 바뀌었음). 끝 쪽에 닿으면 지금 쪽
  const more = ev.total !== null ? after < ev.total : !!ev.next || ev.items.length > used;
  const pages = ev.busy || ev.err ? Math.max(pg + 1, pgAt.k === fk ? lastPages.current : 1) : more ? Math.max(pg + 2, ev.total !== null ? Math.ceil(ev.total / ROWS) : 0) : pg + 1;
  if (!ev.busy && !ev.err) lastPages.current = pages;
  const setPg = (i: number) => setPgAt(() => { const st = [...cur.starts]; if (i > pg) st[i] = after; return { k: fk, pg: Math.max(0, i), starts: st }; });
  const set = (p: Partial<Filter>) => { setF((o) => ({ ...o, ...p })); setGot(null); };
  const period = (i: number) => {
    if (i === quick || i < 0) { setQuick(-1); set({ from: '', to: '' }); }
    else { setQuick(i); set(historyRange(QUICK[i][1], f.source)); }
  };
  const scope = (source?: Filter['source'], simulation?: boolean) => {
    if (f.source === source && f.simulation === simulation) return;
    setQuick(source ? QUICK.length - 1 : -1);
    set({ source, simulation, robot: '', ...(source ? historyRange(29, source) : { from: '', to: '' }) });
  };
  const clear = () => { setQuick(-1); setSearch(''); setF(NONE); setGot(null); };
  // 알림에서 연 사건 하나(#/history?event_id=…) = 그 사건 자세히. 범위 밖 · 없음이면 목록 위에 한 줄
  useEffect(() => {
    if (!c.focus) return;
    setFocusErr('');
    api.event(c.focus, c.cancel).then(shape(isEvent)).then((e) => setView({ at: 'event', e }), (x: ApiFail) => {
      if (x.code !== 'CANCELED') setFocusErr(x.status === 404 ? '이 기록을 볼 수 없습니다. 담당이 바뀌었거나 지워진 로봇의 기록일 수 있습니다.' : `기록을 받지 못했습니다. ${x.message}`);
    });
  }, [c.focus]);
  const filtered = params(f)?.toString() !== '';
  const empty = !ev.busy && !ev.err && !ev.items.length && !filtered && !focusErr;
  const leave = () => { setView({ at: 'list' }); if (c.focus) c.go('history'); };
  return <div className={`proto pv u8${light ? ' light' : ''}`} aria-label="기록" data-hs-frame data-u8={empty ? 'empty' : view.at}>
    {empty && view.at === 'list' ? <EmptyLog />
      : view.at === 'report' || view.at === 'run' ? <ReportPage key={`${view.at}${want ?? ''}`} kind={view.at} c={c} n={n} want={want} go={(at) => setView({ at })} exp={{ go: repCsv, busy: repBusy, note: repNote }} />
      : view.at === 'event' ? <EventView key={view.e.id} e={view.e} list={items} n={n} c={c} f={f} quick={quick} back={leave} pick={(e) => setView({ at: 'event', e })} fromBell={view.e.id === c.focus} />
        : <>
          <Filters c={c} f={f} set={set} scope={scope} date={(key, value) => { setQuick(-1); set({ [key]: value }); }} />
          <div className="pane lst" data-hs-main>
            <div className="tool">
              <form className="srch" role="search" onSubmit={(e) => { e.preventDefault(); set({ search: search.trim() }); }}>
                <input type="search" placeholder={en ? 'Event, robot or note' : '사건 · 로봇 · 메모'} aria-label={en ? 'Search records' : '기록 검색'}
                  maxLength={100} value={search} onChange={(e) => { setSearch(e.target.value); if (!e.target.value) set({ search: '' }); }} />
                <button type="submit" aria-label={en ? 'Search' : '찾기'}><Ic d={IC.search} s={18} /></button>
              </form>
              {/* u8_1 일반 기록은 오늘·7일·30일, 저장된 시뮬 이력은 지난 7일·14일·30일 */}
              <div className="seg2" role="group" aria-label="기간">{QUICK.map(([name], i) => (f.source ? name === '오늘' : name === '14 일')
                ? null : <button key={name} type="button" className={quick === i ? 'on' : undefined} aria-pressed={quick === i} onClick={() => period(i)}>{name}</button>)}</div>
              <button type="button" className="btns" id="n-report" style={{ marginLeft: 'auto' }} onClick={() => setView({ at: 'report' })} data-open-report><Ic d={IC.fileCheck} s={17} />예행 보고서</button>
              <button type="button" className="btns" id="n-runreport" onClick={() => setView({ at: 'run' })} data-open-run-report><Ic d={IC.task} s={17} />임무 보고서</button>
              <MarkButton c={c} open={() => setModal('mark')} />
              {got ? <>
                <span className="row" style={{ gap: '8px', fontSize: '12.5px', fontWeight: '700', color: 'var(--mu2)', whiteSpace: 'nowrap' }} role="status" data-got><span style={{ color: 'var(--pr3)', display: 'flex' }}><Ic d={IC.check} s={18} /></span>내려받음 · {got.name} · {bytes(got.size)}</span>
                <span className="mu2 u8-got-where" title={GOT_WHERE_HINT} data-got-where>{GOT_WHERE}</span>
                <button type="button" className="btns" id="n-folder" style={{ borderColor: 'rgba(0,195,137,.45)' }} onClick={() => setGot(null)}><Ic d={IC.x} s={16} />닫기</button>
              </> : <button type="button" className="btns" id="n-export" onClick={() => setModal('export')}><Ic d={IC.dl} s={17} />내보내기</button>}
            </div>
            <Chips c={c} f={f} quick={quick} set={set} period={period} clear={clear} clearSearch={() => { setSearch(''); set({ search: '' }); }} filtered={filtered} count={ev.err ? null : ev.total ?? (ev.busy ? null : items.length)} more={!!ev.next && ev.total === null} />
            <div className="thd" style={{ marginTop: '6px' }}><span>등급</span><span>클립</span><span>사건</span><span>묶음</span><span>로봇</span><span>시각</span><span>클립 길이</span></div>
            <div className="u8-rows" role="region" aria-label="사건" data-rows data-rows-fit={ROWS} ref={rowsEl}>
              {focusErr && <div className="u8-msg u8-focus" role="alert" aria-label="알림에서 연 기록" data-focus-err>{focusErr}
                <button type="button" className="btns" onClick={() => { setFocusErr(''); c.go('history'); }}>닫기</button></div>}
              <Rows items={items} more={folded.more} n={n} open={(e) => setView({ at: 'event', e })} />
              {ev.err && <p className="u8-msg" role="alert">기록을 받지 못했습니다. {why(ev.err)}{ev.err !== BAD_DAY && <> <button type="button" className="btns" onClick={ev.more} data-retry>다시 시도</button></>}</p>}
              {ev.busy && <p className="u8-msg mu2" role="status">기록을 불러오는 중…</p>}
              {!ev.busy && !ev.err && !items.length && filtered && <p className="u8-msg mu2" role="status" data-empty-rows={f.clips ? 'clips' : undefined}>{f.source
                ? (en ? 'No simulation history in this range.' : '이 기간에 시뮬 이력이 없습니다.') : f.clips ? ev.next ? CLIPS_EMPTY_LOADED : CLIPS_EMPTY : '조건에 맞는 기록이 없습니다.'}</p>}
            </div>
            {/* 시안 밖(u8_1 은 8 줄만 · 근거 없음 · 제안): 쪽 넘김 하나만 판 맨 아래에 고정(팀장 12/03 12:07 「아래 고정」 · 「더 보기」 와 둘이던 것을 하나로).
                › = 서버에서 다음 쪽을 받음(받는 동안 단추는 그 자리 그대로) */}
            {/* 쪽 넘김 자리는 늘 둔다(한 쪽뿐이거나 받는 중에도): 자리가 생겼다 없어지면 줄 칸 높이 · 한 쪽 줄 수가 바뀌어 다시 받기를 되풀이함 */}
            <div className="u8-more" data-pager={pages > 1 ? '' : undefined}>{pages > 1 && <Turn at={pg} pages={pages} go={setPg} />}</div>
          </div>
        </>}
    {modal === 'export' && <ExportModal c={c} f={f} close={() => setModal('')} done={(g) => { setModal(''); setGot(g); }} />}
    {modal === 'mark' && <MarkModal c={c} close={() => setModal('')} done={(t) => { setModal(''); setToast(t); ev.again(); }} />}
  </div>;
}

/** 왼쪽 거르기 판(u8_1 .pane.flt): 묶음 · 등급 · 실제/모의 실행 · 로봇 · 클립 있는 것만 · 보관 안내. 서버 거르기가 없는 칸은 잠금 + 까닭 한 줄 */
function Filters({ c, f, set, scope, date }: { c: HistoryCtx; f: Filter; set: (p: Partial<Filter>) => void;
  scope: (source?: Filter['source'], simulation?: boolean) => void; date: (key: 'from' | 'to', value: string) => void }) {
  // 로봇 거르기: 내 로봇 + 끝낸 시뮬 슬롯(지난 시뮬 기록 · 운영 관리자는 그 슬롯에서 한 내 행동만 서버가 보여 줌)
  const robots = [...myRobots(c.user, c.robots), ...(c.user.role === 'ORG_ADMIN' ? [] : c.robots.filter((r) => idleSim(r)))];
  const en = langPref() === 'en', range = en ? 'Real · Simulation' : '실제 · 모의 실행';
  const [retention, setRetention] = useState<number>();
  useEffect(() => {
    let live = true;
    api.settings(c.cancel).then((v) => { if (live) setRetention(v.clip_retention_days); }, () => {});
    return () => { live = false; };
  }, [c.cancel]);
  return <aside className="pane flt" aria-label="기록 거르기" data-hs-side><div className="ttl" style={{ padding: '0 8px' }}>기록</div>
    <h4>묶음</h4>
    <div role="group" aria-label="묶음">{GROUPS.map((g) =>
      <button key={g.name} type="button" className={`cat${f.category === g.k ? ' on' : ''}`} aria-pressed={f.category === g.k} onClick={() => set({ category: g.k })}><Ic d={g.ic} s={19} />{g.name}<b /></button>)}</div>
    <h4>등급</h4>
    {/* 아무것도 안 고르면 셋 다 켜짐 = 전체. 서버 severity 는 한 값이라 고른 칸 하나만, 다시 누르면 전체 */}
    <div className="lvrow" role="group" aria-label="등급">{SEVS.map(([k, l]) => <button key={k} type="button" className={`lvt ${l}${!f.severity || f.severity === k ? ' on' : ''}`} aria-pressed={f.severity === k}
      onClick={() => set({ severity: f.severity === k ? '' : k })}><Ic d={LV[l][1]} s={16} />{LV[l][0]}</button>)}</div>
    {f.severity === 'WARN' && <p className="u8-why" data-grade-note>정보로 저장된 실패 기록(주의로 보임)은 「정보」 에서 보입니다.</p>}
    <h4>{range}</h4>
    {/* 시안 u8_1 셋(모두 · 실제 · 모의 실행). 저장된 시뮬 이력(source=sim_history)은 「모의 실행」 아래 스위치 */}
    <div className="seg2 u8-history-scope" role="group" aria-label={range}>
      {([
        [undefined, en ? 'All' : '모두'],
        [false, en ? 'Real' : '실제'],
        [true, en ? 'Simulation' : '모의 실행'],
      ] as const).map(([simulation, label]) => {
        const on = simulation === true ? f.simulation === true || f.source === 'sim_history' : !f.source && f.simulation === simulation;
        return <button key={label} type="button" className={on ? 'on' : undefined} aria-pressed={on} onClick={() => scope(undefined, simulation)}>{label}</button>;
      })}
    </div>
    {(f.simulation === true || f.source) && <button type="button" className="tg" role="switch" aria-checked={!!f.source} data-sim-history onClick={() => scope(f.source ? undefined : 'sim_history', f.source ? true : undefined)}>
      {en ? 'Saved sim history' : '저장된 시뮬 이력'}<span className={f.source ? 'sw on' : 'sw'} aria-hidden="true" /></button>}
    {f.source && <div className="u8-history-dates" role="group" aria-label={en ? 'Sim history dates (Korea time)' : '시뮬 이력 기간 (한국 시간)'}>
      <label>{en ? 'From (KST)' : '시작 (한국 시간)'} <DayBox label={en ? 'Sim history start date' : '시뮬 이력 시작일'} value={f.from} set={(v) => date('from', v)} /></label>
      <label>{en ? 'To (KST)' : '종료 (한국 시간)'} <DayBox label={en ? 'Sim history end date' : '시뮬 이력 종료일'} value={f.to} set={(v) => date('to', v)} /></label>
    </div>}
    <h4>로봇</h4>
    <FieldPick label="로봇" value={f.robot} onChange={(robot) => set({ robot })}
      attrs={{ 'data-history-robot': '' }} items={[{ value: '', label: '모든 로봇' },
        ...robots.filter((r) => f.source ? r.sim : f.simulation === undefined || !!r.sim === f.simulation)
          .map((r) => ({ value: r.id, label: <span translate="no">{r.name}</span> }))]} />
    <button type="button" className="tg" role="switch" aria-checked={!!f.clips} onClick={() => set({ clips: !f.clips })}>
      {en ? 'Playable clips only' : '재생 가능한 클립만'}<span className={f.clips ? 'sw on' : 'sw'} aria-hidden="true" /></button>
    {retention != null && <div data-keep className="u8-retention"><Ic d={IC.server} s={16} />
      {en ? `Retention setting · ${retention} days` : `클립 보관 설정 · ${retention}일`}</div>}
  </aside>;
}

/** 보고서 쪽(팀장 22:30 그림 244 · 승인 u15_3 보고서 흐름): 목록과 따로. 왼쪽 위 「목록으로」 는 사건 자세히(#n-back)와 같은 자리 · 같은 단추.
 *  .pane.flt 는 .pane.side 보다 안쪽 여백이 2 px 커서 단추만 2 px 당겨 사건 자세히와 같은 화면 좌표(45, 107)에 둔다(Codex 실측 · mai 01:30).
 *  팀장 12/05 19:46: 가장 최근 하나만 보이던 것을 목록 → 하나 고름 → 그 보고서로. 예행 보고서 = 저장된 하루 모의 실행마다 한 줄,
 *  임무 보고서 = 실제 실행(RUN_STARTED)마다 한 줄 · 고르면 예행 · 실제 · 예행 | 실제. 목록은 스크롤 없이 아래 가운데 쪽 넘김 */
function ReportPage({ kind, c, n, want, go, exp }: { kind: 'report' | 'run'; c: HistoryCtx; n: Names; want: string | null;
  go: (at: 'list' | 'report' | 'run') => void; exp: { go: (runId: string) => void; busy: boolean; note?: string } }) {
  const [sel, setSel] = useState<string | null>(kind === 'report' ? want : null), [selRobot, setSelRobot] = useState<string | null>(null), [pg, setPg] = useState(0), [mode, setMode] = useState<Mode>('both');
  // 예행 쪽은 하루 → 임무 → 실제 실행 세 겹: 「목록으로」 · Esc 는 한 겹씩 돌아감
  const [mis, setMis] = useState<string | null>(null), [real, setReal] = useState<{ id: string; robot: string | null } | null>(null);
  const back = () => (real ? setReal(null) : mis ? setMis(null) : sel ? setSel(null) : go('list'));
  const backRef = useRef(back); backRef.current = back;
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') backRef.current(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  const nav: ['list' | 'report' | 'run', string, ReactNode][] = [['list', '사건 목록', IC.grid], ['report', '예행 보고서', IC.fileCheck], ['run', '임무 보고서', IC.task]];
  const robotOf = (id: string) => c.robots.find((r) => r.id === id)?.name ?? '로봇';
  return <div className="u8-report" data-report-page={kind} data-report-sel={sel ? '' : undefined}>
    <aside className="pane flt" aria-label="기록 쪽"><div className="row" style={{ gap: '10px', padding: '0 8px 12px' }}>
      <button type="button" className="btns" id="n-back" aria-label="목록으로" style={{ height: '38px', width: '38px', borderRadius: '12px', position: 'relative', left: '-2px', top: '-2px' }} onClick={back}><Ic d={IC.back} s={18} /></button><span className="ttl">기록</span></div>
      <div role="group" aria-label="기록 쪽">{nav.map(([k, t, ic]) =>
        <button key={k} type="button" className={`cat${k === kind ? ' on' : ''}`} aria-pressed={k === kind} onClick={() => { if (k === kind) { setSel(null); setMis(null); setReal(null); } else go(k); }}><Ic d={ic} s={19} />{t}<b /></button>)}</div>
    </aside>
    {kind === 'run'
      ? sel ? <RunPanel key={sel} id={sel} robotId={selRobot} robot={selRobot ? robotOf(selRobot) : ''} mode={mode} setMode={setMode} cancel={c.cancel} exp={{ go: () => exp.go(sel), busy: exp.busy, note: exp.note }} toMissions={() => c.go('missions')} />
        : <RunList c={c} n={n} pg={pg} setPg={setPg} open={(id, robot) => { setSelRobot(robot); setMode('both'); setSel(id); }} />
      : real ? <RunPanel key={real.id} id={real.id} robotId={real.robot} robot={real.robot ? robotOf(real.robot) : ''} mode={mode} setMode={setMode} cancel={c.cancel} exp={{ go: () => exp.go(real.id), busy: exp.busy, note: exp.note }} toMissions={() => c.go('missions')} />
      : <RehearsalList c={c} sel={sel} open={setSel} pg={pg} setPg={setPg} robotOf={robotOf} mis={mis} pickMis={setMis} openReal={(id, robot) => { setMode('both'); setReal({ id, robot }); }} />}
  </div>;
}

/** 한 쪽 줄 수: 보고서 칸(머리줄 아래 쪽 높이) 안에 다 들어가게 · 넘치면 아래 가운데 쪽 넘김 */
export const REPORT_ROWS = 12;
const day = (iso: string) => { const d = new Date(iso); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
const ListShell = ({ title, sub, label, children, pages, pg, setPg, msg }: { title: string; sub: string; label: string; children: ReactNode; pages: number; pg: number; setPg: (i: number) => void; msg?: ReactNode }) =>
  <div className="pane mrep mrep-panel" aria-label={label} data-report-list={label}>
    <div className="mrep-head"><div><div className="mrep-ttl">{title}</div><div className="mrep-sub">{sub}</div></div></div>
    {msg}
    <div className="mrep-tblbox" style={{ flex: '1', minHeight: 0, marginTop: '14px' }}>{children}</div>
    <div className="u8-more" style={{ display: 'flex', justifyContent: 'center' }} data-pager={pages > 1 ? '' : undefined}>{pages > 1 && <Turn at={pg} pages={pages} go={setPg} label={label} />}</div>
  </div>;

/** 임무 보고서 목록: 실제 실행마다 한 줄(서버 RUN_STARTED 사건 = 실행 하나). 줄 글(임무 · 상태 · 끝)은 그 실행 기록에서 */
export function RunList({ c, n, pg, setPg, open }: { c: HistoryCtx; n: Names; pg: number; setPg: (i: number) => void; open: (id: string, robot: string | null) => void }) {
  const [got, setGot] = useState<{ items: Ev[]; total: number | null } | null>(null), [err, setErr] = useState(''), [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true, k = 0, timer: ReturnType<typeof setTimeout> | undefined; setErr('');
    const q = new URLSearchParams({ code: 'RUN_STARTED', limit: String(REPORT_ROWS) }); if (pg) q.set('offset', String(pg * REPORT_ROWS));
    // 서버 바쁨 (503 · 시간 초과 · 끊김) 이면 안내를 띄운 채 저절로 다시 받는다 (앱 공통 field-settings useLoad 간격)
    const get = () => api.events(q, c.cancel).then((r) => { if (live) { setErr(''); setGot((o) => ({ items: r.items.filter((e) => e.run_id), total: r.total ?? (pg ? o?.total ?? null : null) })); } },
      (x: ApiFail) => { if (!live || x.code === 'CANCELED') return; setErr(x.message); if (transient(x)) timer = setTimeout(get, RELOAD_MS[Math.min(k++, RELOAD_MS.length - 1)]); });
    void get();
    return () => { live = false; clearTimeout(timer); };
  }, [pg, again]);   // eslint-disable-line react-hooks/exhaustive-deps
  const total = got?.total ?? null, pages = total != null ? Math.max(1, Math.ceil(total / REPORT_ROWS)) : pg + (got?.items.length === REPORT_ROWS ? 2 : 1);
  return <ListShell title="임무 보고서" sub={`실제 임무 실행${total != null ? ` ${total.toLocaleString('en-US')} 건` : ''} · 고르면 예행 · 실제 · 예행 | 실제를 지점마다 봅니다`} label="임무 보고서 목록" pages={pages} pg={pg} setPg={setPg}
    msg={err ? <p className="u8-msg" role="alert">실행 목록을 받지 못했습니다. {err} <button type="button" className="btns" onClick={() => setAgain((x) => x + 1)}>다시 시도</button></p> : undefined}>
    <table className="tbl" aria-label="임무 실행"><thead><tr><th>임무</th><th>로봇</th><th>날짜</th><th className="n">시작 ~ 끝</th><th>상태</th></tr></thead>
      <tbody>{got?.items.map((e) => <RunRow key={e.run_id!} e={e} robot={n.robot(e)} cancel={c.cancel} open={open} />)}
        {got && !got.items.length && !err && <tr><td colSpan={5} className="mu">아직 실제 임무 실행 기록이 없습니다. 임무가 돌면 실행마다 여기 한 줄씩 쌓입니다.</td></tr>}
        {!got && !err && <tr><td colSpan={5} className="mu" role="status">실행 목록을 받는 중…</td></tr>}</tbody></table>
  </ListShell>;
}
function RunRow({ e, robot, cancel, open }: { e: Ev; robot: string; cancel?: AbortSignal; open: (id: string, robot: string | null) => void }) {
  const [r, setR] = useState<RunHistory | null | 'x'>(null);
  useEffect(() => { let live = true; api.runHistory(e.run_id!, cancel).then((h) => live && setR(h), () => live && setR('x')); return () => { live = false; }; }, [e.run_id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const h = r && r !== 'x' ? r : null, k = h ? codeOf(h.scenario_name) : null;
  return <tr data-run-item={e.run_id} tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => open(e.run_id!, e.robot_id ?? null)} onKeyDown={(x) => { if (x.key === 'Enter') open(e.run_id!, e.robot_id ?? null); }}>
    <td translate="no">{h ? (k?.code ? `${k.code} ${k.title}` : h.scenario_name) : r === 'x' ? '임무 이름을 받지 못함' : '…'}</td>
    <td className="mu" translate="no">{robot}</td><td className="mu">{day(h?.started_at ?? e.at)}</td>
    <td className="n">{hmOf(h?.started_at ?? e.at)} ~ {h?.ended_at ? hmOf(h.ended_at) : '진행 중'}</td>
    <td className={h && (h.status === 'FAILED' || h.status === 'CANCELED') ? 'up' : 'mu'}>{h ? RUN_STATUS[h.status] ?? h.status : ''}</td></tr>;
}

/** 예행 보고서 목록: 저장된 하루 모의 실행마다 한 줄(서버 + 이 브라우저). 고르면 그 하루의 임무별 예행 */
export function RehearsalList({ c, sel, open, pg, setPg, robotOf, mis = null, pickMis, openReal }: { c: HistoryCtx; sel: string | null; open: (id: string | null) => void; pg: number; setPg: (i: number) => void; robotOf: (id: string) => string;
  mis?: string | null; pickMis?: (scenarioId: string) => void; openReal?: (runId: string, robot: string | null) => void }) {
  const [list, setList] = useState<MissionReport[] | null>(null), [scens, setScens] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    findReports(null, (q) => api.missionReports(q, c.cancel)).then((l) => live && setList(l.filter((x) => x.kind === 'REHEARSAL').sort((a, b) => b.made_at.localeCompare(a.made_at))));
    api.allPlans('scenarios', c.cancel).then((l) => live && setScens(Object.fromEntries(l.map((x) => [x.id, x.name]))), () => undefined);
    return () => { live = false; };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const picked = sel ? list?.find((x) => x.id === sel) : undefined;
  if (picked && mis) return <RehearsalMission rep={picked} scenarioId={mis} name={scens[mis] ?? '임무'} robotOf={robotOf} c={c} openReal={openReal ?? (() => {})} />;
  if (sel) return <RehearsalPanel rep={picked} busy={list == null} scens={scens} robotOf={robotOf} toMissions={() => c.go('missions')} pick={pickMis} cancel={c.cancel} />;
  const rows = list ?? [], pages = Math.max(1, Math.ceil(rows.length / REPORT_ROWS));
  return <ListShell title="예행 보고서" sub={`저장된 하루 모의 실행 ${rows.length} 건 · 고르면 그날 임무마다 예행 값을 봅니다`} label="예행 보고서 목록" pages={pages} pg={pg} setPg={setPg}>
    <table className="tbl" aria-label="예행 보고서"><thead><tr><th>운영일</th><th>임무</th><th className="n">출동</th><th className="n">끝 배터리 · 가장 낮음</th><th className="n">저장</th></tr></thead>
      <tbody>{rows.slice(pg * REPORT_ROWS, (pg + 1) * REPORT_ROWS).map((r) => {
        const names = [...new Set(r.runs.map((x) => { const nm = scens[x.scenario_id] ?? '임무', k = codeOf(nm); return k.code ?? nm; }))], bats = r.runs.map((x) => x.end_battery_pct).filter((x): x is number => x != null);
        return <tr key={r.id} data-reh-item={r.id} tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => open(r.id)} onKeyDown={(x) => { if (x.key === 'Enter') open(r.id); }}>
          <td>{day(`${r.scope.day}T00:00:00`)} 하루</td><td translate="no">{`임무 ${names.length} 개 · `}{names.slice(0, 6).join(' · ')}{names.length > 6 ? ` 외 ${names.length - 6} 개` : ''}</td>
          <td className="n">{r.runs.length} 번</td><td className="n">{bats.length ? `${batPct(Math.min(...bats))} %` : '계산 전'}</td><td className="n mu">{day(r.made_at)} {hmOf(r.made_at)}</td></tr>; })}
        {list && !rows.length && <tr><td colSpan={5} className="mu">아직 저장된 예행 보고서가 없습니다. 임무 탭에서 하루 모의 실행을 돌리면 여기 한 줄씩 쌓입니다.</td></tr>}
        {!list && <tr><td colSpan={5} className="mu" role="status">예행 보고서를 찾는 중…</td></tr>}</tbody></table>
  </ListShell>;
}

/** 예행 보고서 하루 표에서 고른 임무 하나: 그날 그 임무 출동마다 한 줄(예행 시작 · 로봇 · 걸린 분 · 끝 배터리) + 지점마다 예행 도착.
 *  출동 칸(slot)이 실제로 돌았으면(서버 일정의 run_id) 「실제 보고서」 로 그 실행의 예행 | 실제 맞대기를 연다 */
/** 실제로 돈 칸만 「실제 보고서」. 실제가 없는 줄은 칸을 비워 둠(팀장 12/02 04:11 · 조정 20:48: 「건너뜀」 같은 말 · 배지 없이) */
const RAN = new Set(['STARTING', 'STARTED', 'DONE', 'FAILED']);
function RehearsalMission({ rep, scenarioId, name, robotOf, c, openReal }: { rep: MissionReport; scenarioId: string; name: string; robotOf: (id: string) => string; c: HistoryCtx; openReal: (runId: string, robot: string | null) => void }) {
  const runs = rep.runs.filter((x) => x.scenario_id === scenarioId).sort((a, b) => a.start.localeCompare(b.start));
  const [slots, setSlots] = useState<Record<string, { run_id: string | null; run_state: string | null }> | null>(null);
  useEffect(() => {
    let live = true;
    const d0 = rep.scope.day, d1 = new Date(Date.parse(`${d0}T12:00:00`) + 864e5).toLocaleDateString('sv');   // 운영일 07:00 → 다음 날 07:00 = 두 날 일정
    Promise.all([d0, d1].map((d) => api.schedule(d, 'Asia/Seoul', c.cancel).then((x) => x.slots, () => [] as { id: string; run_id: string | null; run_state: string | null }[])))
      .then((l) => { if (live) setSlots(Object.fromEntries(l.flat().map((x) => [x.id, { run_id: x.run_id, run_state: x.run_state }]))); });
    return () => { live = false; };
  }, [rep.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const k = codeOf(name), pts = runs[0]?.points.filter((p) => p.name || p.arrive_s != null) ?? [];
  return <div className="pane mrep mrep-panel" aria-label="임무 예행" data-reh-mission={scenarioId}>
    <div className="mrep-head"><div><div className="mrep-ttl">예행 보고서 · <span translate="no">{k.code ? `${k.code} ${k.title}` : name}</span> · {day(`${rep.scope.day}T00:00:00`)} 하루</div>
      <div className="mrep-sub">{`출동 ${runs.length} 번 · ${hmOf(rep.made_at)} 에 저장한 하루 모의 실행 · 실제로 돈 출동은 「실제 보고서」 로 지점마다 맞대어 봅니다`}</div></div></div>
    <div className="mrep-grid" style={{ marginTop: '14px', minHeight: 0, flex: '1' }}>
      <table className="tbl" aria-label="출동"><thead><tr><th>예행 시작</th><th>로봇</th><th className="n">걸린 시간</th><th className="n">끝 배터리</th><th className="n">실제</th></tr></thead>
        <tbody>{runs.slice(0, REPORT_ROWS).map((x, i) => { const sl = x.slot_id && slots ? slots[x.slot_id] : undefined, rid = sl?.run_id && sl.run_state && RAN.has(sl.run_state) ? sl.run_id : null;   // 건너뛴 칸도 run_id(미리 정한 uuid5)가 있어 실제로 돈 칸만
          return <tr key={`${x.slot_id}-${i}`} data-reh-run={x.slot_id ?? i}><td>{hmOf(x.start)} ~ {x.end ? hmOf(x.end) : ''}</td><td className="mu" translate="no">{robotOf(x.robot_id)}</td>
            <td className="n">{x.minutes != null ? `${Math.round(x.minutes)} 분` : '계산 전'}</td><td className="n">{x.end_battery_pct != null ? `${batPct(x.end_battery_pct)} %` : '계산 전'}</td>
            <td className="n">{rid ? <button type="button" className="btns" style={{ height: '32px', padding: '0 12px', marginLeft: 'auto' }} onClick={() => openReal(rid, x.robot_id)} data-reh-real={rid}>실제 보고서</button> : null}</td></tr>; })}
          {runs.length > REPORT_ROWS && <tr><td colSpan={5} className="mu">{`나머지 출동 ${runs.length - REPORT_ROWS} 번은 임무 보고서 목록에서 봅니다.`}</td></tr>}</tbody></table>
      <table className="tbl mrep-t3" aria-label="지점마다 예행 도착"><thead><tr><th>#</th><th>지점</th><th className="n">예행 도착</th></tr></thead>
        <tbody>{pts.slice(0, 12).map((p, i) => <tr key={p.idx} data-reh-point={i + 1}><td className="mu mrep-no">{i + 1}</td><td translate="no">{stopLabel(p.name, i + 1)}</td><td className="n">{p.arrive_s != null ? minSec(p.arrive_s) : '계산 전'}</td></tr>)}
          {!pts.length && <tr><td colSpan={3} className="mu">이 예행에는 지점 값이 없습니다.</td></tr>}</tbody></table>
    </div>
  </div>;
}

/** 「지금 장면 저장」 단추(u8_1 #n-markbtn). 남길 내 로봇이 없으면 잠금 + 까닭 */
function MarkButton({ c, open }: { c: HistoryCtx; open: () => void }) {
  const none = !myRobots(c.user, c.robots).some((robot) => !c.historyOnly?.has(robot.id));
  return <button type="button" className="btns" id="n-markbtn" disabled={none} title={none ? '남길 로봇이 없습니다' : undefined} onClick={open}><Ic d={IC.flag} s={17} />지금 장면 저장</button>;
}

/** 필터 줄(u8_1 「필터 없음 · 사건 n 건」 · u8_3 칩 + 「필터 모두 풀기」 · 「맞는 사건 n 건」). 수 = 서버가 첫 쪽에 센 전체 수(EventList.total). 서버가 세지 않았거나(옛 서버) 화면이 거른 목록(재생 가능한 클립만)이면 받은 수, 더 있으면 «이상» */
function Chips({ c, f, quick, set, period, clear, clearSearch, filtered, count, more }: { c: HistoryCtx; f: Filter; quick: number; set: (p: Partial<Filter>) => void; period: (i: number) => void;
  clear: () => void; clearSearch: () => void; filtered: boolean; count: number | null; more: boolean }) {
  const g = groupOf(f.category), lv = SEVS.find(([k]) => k === f.severity)?.[1], r = f.robot ? c.robots.find((x) => x.id === f.robot)?.name ?? '이름 모름' : '';
  const chips: [string, ReactNode, () => void][] = [];
  if (f.category && g) chips.push([g.name, g.ic, () => set({ category: '' })]);
  if (lv) chips.push([LV[lv][0], LV[lv][1], () => set({ severity: '' })]);
  if (r) chips.push([r, IC.robot, () => set({ robot: '' })]);
  if (f.search) chips.push([f.search, IC.search, clearSearch]);
  if (f.clips) chips.push([langPref() === 'en' ? 'Playable clips' : '재생 가능한 클립', IC.film, () => set({ clips: false })]);
  if (f.from || f.to) chips.push([quick >= 0 ? QUICK[quick][0] : `${f.from || '처음'} ~ ${f.to || '지금'}`, IC.cal, () => period(-1)]);
  const num = count === null ? '' : `${filtered ? '맞는 사건' : '사건'} ${count} 건${more ? ' 이상' : ''}`;
  return <div className="chips" data-hs-sum>{filtered ? <>
    <span className="mu2" style={{ fontWeight: '600' }}>필터</span>
    {chips.map(([name, ic, off]) => <button key={name} type="button" className="chip" aria-label={`${name} 거르기 풀기`} onClick={off}><Ic d={ic} s={14} />{name}<Ic d={IC.x} s={13} /></button>)}
    <button type="button" id="n-clear" style={{ marginLeft: '6px', color: 'var(--mu2)', fontWeight: '700' }} onClick={clear}>필터 모두 풀기</button>
  </> : <span className="mu2" style={{ fontWeight: '600' }}>전체</span>}
    <span className="mu2" style={{ marginLeft: 'auto', fontWeight: '600' }} data-count>{num}</span></div>;
}

/** 표(u8_1): 날짜 머리(.day) + 96 px 줄(.ev). 줄을 누르면 그 사건 자세히(u8_2 · u8_4 · u8_5) */
/** 한 쪽에 받는 사건 수: 줄 칸 높이(per 줄 96 px + 날짜 줄 40 px) ÷ 날짜 줄을 낀 한 줄(136 px). 16:9 7 줄 칸 = 5 건 */
export const perPage = (rows: number) => Math.max(1, Math.floor((rows * 96 + 40) / (96 + 40)));
/** 한 쪽 줄 수: 시안 7 줄(줄 96 px) + 무대가 1080 보다 늘어난 높이에 드는 줄(stage.ts stageGrow). 16:9 는 7 그대로 */
export const pageRows = () => 7 + Math.floor(stageGrow() / 96);
function Rows({ items, more, n, open }: { items: Ev[]; more: Map<string, number>; n: Names; open: (e: Ev) => void }) {
  const out: ReactNode[] = [];
  let last = '';
  for (const e of items) {
    const d = dayOf(stamp(e));
    if (d.key !== last) { out.push(<div key={`d-${e.id}`} className="day" data-day={d.label}>{d.label}</div>); last = d.key; }
    out.push(<Row key={e.id} e={e} more={more.get(e.id) ?? 0} n={n} open={() => open(e)} />);
  }
  return <>{out}</>;
}
function Row({ e, more, n, open }: { e: Ev; more: number; n: Names; open: () => void }) {
  const l = lvOf(e), g = groupOf(e.category), r = n.robot(e), sim = n.sim(e), who = n.user(e), photo = photoOf(e), [cell, len] = noClip(e);
  const seconds = clipDuration(e), hb = handback(e), poster = posterOf(e);
  const length = seconds == null ? len : `${seconds.toFixed(1)}${langPref() === 'en' ? ' s' : ' 초'}`;
  return <div className="ev" role="button" tabIndex={0} data-ev={e.id} aria-label={`${clock(stamp(e))} ${title(e)} 자세히`} onClick={open}
    onKeyDown={(x) => { if (x.key === 'Enter' || x.key === ' ') { x.preventDefault(); open(); } }}>
    <span className={`lv ${l}`} data-lv={l}><Ic d={LV[l][1]} s={16} />{LV[l][0]}</span>
    {photo ? <div className="th" data-clip-cell="photo" style={{ backgroundImage: `url(${api.photoUrl(photo, true)})` }}><span className="du">사진</span></div>
      : seconds != null ? <div className={`th${sim ? ' sim' : ''}`} data-clip-cell={poster ? 'poster' : 'yes'} style={poster ? { backgroundImage: `url(${poster})` } : undefined}><span className="pl"><Ic d={IC.play} s={14} style={{ color: '#fff' }} /></span></div>
        : <div className="noclip" data-clip-cell="no"><Ic d={IC.info} s={18} />{cell}</div>}
    <div className="t2">{title(e)}{hb && <span className={`u8-hb ${hb}`} data-handback={hb}><Ic d={hb === 'manual' ? IC.user : IC.repeat} s={12} />{HANDBACK[hb]}</span>}{more > 0 && <span className="u8-hb" data-folded={more} title={FOLD_TITLE[NOISE[e.code ?? '']]}><Ic d={IC.repeat} s={12} />{`외 ${more} 건`}</span>}{who && <small data-who>{who}</small>}</div>
    <span className="catx"><Ic d={g?.ic ?? IC.info} s={16} />{g?.name ?? '기타'}</span>
    <div className="rb">{r || '서버'}{r && simName(sim, n.demo(e)) && <span className={`rt2${sim ? ' sim' : ''}`}>{simName(sim, n.demo(e))}</span>}</div>
    <div className="tm">{clock(stamp(e))}</div>
    <span className={seconds == null ? 'cl no' : 'cl'} data-len>{length}</span>
  </div>;
}

/** 사건 자세히(u8_2 · u8_5 = 클립 있는 사건, u8_4 = 기록만). 왼쪽 = 지금 목록, 위 = 등급 · 로봇 · 시각 · 모드 · 묶음 · 로봇 보기 · 이 사건 내보내기 */
function EventView({ e, list, n, c, f, quick, back: leave, pick, fromBell }: { e: Ev; list: Ev[]; n: Names; c: HistoryCtx; f: Filter; quick: number; back: () => void; pick: (e: Ev) => void; fromBell: boolean }) {
  const l = lvOf(e), g = groupOf(e.category), r = n.robot(e), sim = n.sim(e), robot = c.robots.find((x) => x.id === e.robot_id), move = modeMove(e), gait = sceneOf(e).gait;
  const items = list.some((x) => x.id === e.id) ? list : [e, ...list];
  const [run, setRun] = useState(false), [got, setGot] = useState<Got | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const scope = `${quick >= 0 ? QUICK[quick][0] : f.from || f.to ? '고른 기간' : '모든 기간'} · ${f.category ? groupOf(f.category)?.name ?? '고른 묶음' : '모든 묶음'}`;
  // 이 사건 하나 = 같은 시각(from = to = 서버 시각) · 로봇 · 묶음 · 등급으로 서버 CSV
  const one = async () => {
    const q = new URLSearchParams({ from: e.at, to: e.at, category: e.category, severity: e.severity });
    if (e.robot_id) q.set('robot_id', e.robot_id);
    setBusy(true); setErr('');
    try { setGot(await download(q, `foothold-${FILE().log}-${FILE().ev}-${e.id}.csv`, c.cancel)); } catch (x) { if (!(x instanceof ApiFail && x.code === 'CANCELED')) setErr((x as Error).message); } finally { setBusy(false); }
  };
  // u15_3 「내보내기」: 이 실행의 사건 CSV(GET /events/export.csv?run_id)
  const [runBusy, setRunBusy] = useState(false), [runNote, setRunNote] = useState('');
  const runCsv = async () => {
    if (!e.run_id) return;
    setRunBusy(true); setRunNote('');
    try { const g = await download(new URLSearchParams({ run_id: e.run_id }), `foothold-${FILE().log}-${FILE().run}-${e.run_id}.csv`, c.cancel); setRunNote(`내려받음 · ${g.name} · ${bytes(g.size)}`); }
    catch (x) { if (!(x instanceof ApiFail && x.code === 'CANCELED')) setRunNote(`내보내지 못했습니다. ${(x as Error).message}`); } finally { setRunBusy(false); }
  };
  const d = dayOf(stamp(e)), runBtn = useRef<HTMLButtonElement>(null);
  const shut = () => { setRun(false); runBtn.current?.focus(); };   // 닫으면 초점은 누른 단추로
  return <>
    <div className="pane side" aria-label="사건 목록"><div className="row" style={{ gap: '10px', padding: '0 8px 12px' }}>
      <button type="button" className="btns" id="n-back" aria-label="목록으로" style={{ height: '38px', width: '38px', borderRadius: '12px' }} onClick={leave}><Ic d={IC.back} s={18} /></button><span className="ttl">기록</span>
      <span className="mu2" style={{ marginLeft: 'auto', fontSize: '13px', fontWeight: '600' }}>{scope}</span></div>
      <div className="u8-sevs">{items.map((x) => <SevRow key={x.id} e={x} n={n} on={x.id === e.id} pick={() => pick(x)} />)}</div>
    </div>
    <div className="eh" aria-label={fromBell ? '알림에서 연 기록' : '사건'} data-eh><span className="ttl" style={{ fontSize: '26px' }} title={title(e)} data-title>{shortTitle(e)}</span><span className={`lv ${l}`}><Ic d={LV[l][1]} s={16} />{LV[l][0]}</span>
      {r && <span className="g dk st" style={sim ? { borderStyle: 'dashed' } : undefined}><Ic d={IC.robot} s={17} />{r}{simName(sim, n.demo(e)) && <small>{simName(sim, n.demo(e))}</small>}</span>}
      <span className="g dk st"><Ic d={IC.cal} s={17} />{clock(stamp(e))}<small>{d.md}</small></span>
      {move ? <span className="g dk st" data-mode><Ic d={IC.mount} s={17} />{move.to.name.replace(/ Mode$/, '')}<small>바뀐 모드</small></span>
        : gait ? <span className="g dk st" data-mode={gait}><Ic d={IC.mount} s={17} />{modeName(gait).name.replace(/ Mode$/, '')}<small>그때 모드</small></span>
        : null}
      <span className="g dk st"><Ic d={g?.ic ?? IC.info} s={17} />{g?.name ?? '기타'}<small>묶음</small></span>
      {e.run_id && <button type="button" className="btns" style={{ marginLeft: 'auto' }} aria-expanded={run} onClick={() => setRun(!run)} ref={runBtn} data-run><Ic d={IC.task} s={17} />실행 기록 보기</button>}
      {robot && !c.historyOnly?.has(robot.id) && <button type="button" className="btns" id="n-robot" style={e.run_id ? undefined : { marginLeft: 'auto' }} onClick={() => { c.pick?.(robot.id); c.go('fleet'); }}><Ic d={IC.robot} s={17} />{r} 로봇 보기</button>}
      {got ? <span className="row" style={{ gap: '8px', fontSize: '12.5px', fontWeight: '700', color: 'var(--mu2)', whiteSpace: 'nowrap', ...(robot || e.run_id ? {} : { marginLeft: 'auto' }) }} role="status" data-got>
        <span style={{ color: 'var(--pr3)', display: 'flex' }}><Ic d={IC.check} s={18} /></span>내려받음 · {got.name} · {bytes(got.size)}</span>
        : <button type="button" className="btns" id="n-export1" style={robot || e.run_id ? undefined : { marginLeft: 'auto' }} disabled={busy} onClick={one}><Ic d={IC.dl} s={17} />{busy ? '내보내는 중…' : '이 사건 내보내기'}</button>}
    </div>
    {err && <p className="u8-msg u8-ehmsg" role="alert">{err}</p>}
    {clipEvent(e) ? <ClipView e={e} n={n} c={c} /> : <InfoView e={e} n={n} c={c} pick={pick} />}
    {run && e.run_id && <div className="dim" onClick={shut} />}
    {run && e.run_id && <RunReportU15 id={e.run_id} cancel={c.cancel} close={shut} robot={n.robot(e) || undefined} robotId={e.robot_id ?? null} sim={n.sim(e)} robots={c.robots} user={c.user} exp={{ busy: runBusy, note: runNote, go: runCsv }} />}
  </>;
}
/** 왼쪽 사건 줄(u8_2 .sev) */
function SevRow({ e, n, on, pick }: { e: Ev; n: Names; on: boolean; pick: () => void }) {
  const l = lvOf(e), r = n.robot(e), sim = simName(n.sim(e), n.demo(e));
  return <button type="button" className={`sev${on ? ' sel' : ''}`} aria-current={on || undefined} data-sev={e.id} onClick={pick}><span className={`dt ${l}`}><Ic d={LV[l][1]} s={18} /></span>
    <div style={{ minWidth: '0', flex: '1' }}>{title(e)}<small>{[r || '서버', sim, hm(stamp(e))].filter(Boolean).join(' · ')}</small></div>
    {clipEvent(e) && <Ic d={IC.film} s={16} style={{ color: '#9aa19d' }} />}</button>;
}

type Load<T> = { ok: T } | { why: string } | null;
/** 클립 있는 사건(u8_2 · 모의 실행이면 u8_5): 영상 = 이 사건 EventClip(READY 만 재생), 3D 관절 재현 = joint-log. 서버가 501 이면 그 까닭 한 줄, 받지 않은 영상 · 재현을 그리지 않는다.
 *  시간축 하나(시안 u8_2 아래 재생 막대 하나): 영상이 있으면 영상 시각이 시계, 3D 재현은 그 시각의 관절 프레임을 그린다. 영상이 없고 관절 기록만 있으면 같은 막대가 관절 기록을 재생한다 */
function ClipView({ e, n, c }: { e: Ev; n: Names; c: HistoryCtx }) {
  const english = useLang() === 'en';
  const history = !!e.data?.sim_history, sim = history || !!n.sim(e), l = lvOf(e), robot = e.robot_id, scene = sceneOf(e), poster = posterOf(e);
  const [clip, setClip] = useState<Load<EventClip | undefined>>(null), [joint, setJoint] = useState<Load<JointLogReplay>>(null), [round, setRound] = useState(0);
  useEffect(() => {
    if (!robot) { setClip({ why: '로봇이 없는 사건이라 클립을 찾을 수 없습니다.' }); setJoint({ why: '로봇이 없는 사건입니다.' }); return; }
    records.clips(robot, c.cancel, history || playable(e) || round > 0 ? e.id : undefined).then((r) => setClip({ ok: r.items.find((x) => x.event_id === e.id) }), (x) => setClip({ why: fail(x) }));
    records.jointLog(robot, e.id, c.cancel).then((r) => setJoint({ ok: r }), (x) => setJoint({ why: fail(x) }));
  }, [round]);   // eslint-disable-line react-hooks/exhaustive-deps
  const got = clip && 'ok' in clip ? clip.ok : undefined, ready = got?.status === 'READY' && !!got.url ? got : null;
  // 방금 일어난 사건은 서버가 클립을 사건 5 초 뒤 ~ 일어설 때까지 만든다: 2 분 동안 3 초마다 다시 읽어 생기면 바로 보임 (조정 12/03 16:20)
  useEffect(() => {
    if (!clip || ready || !robot || Date.now() - Date.parse(e.at) > CLIP_WAIT_MS) return;
    const t = setTimeout(() => setRound((x) => x + 1), 3000);
    return () => clearTimeout(t);
  }, [clip, ready]);   // eslint-disable-line react-hooks/exhaustive-deps
  const log = joint && 'ok' in joint && joint.ok.frames.length > 1 ? joint.ok : null;
  const again = (id: string) => robot && records.clip(robot, id, c.cancel).then((r) => setClip({ ok: r }), (x) => setClip({ why: fail(x) }));
  // 시간 막대: 사건(0 초) 기준. 계약 창 = 10 초 전 ~ 5 초 뒤(넘어짐은 일어설 때까지 · end_at null). 영상이 없으면 관절 기록 범위
  const rel = (iso: string) => (Date.parse(iso) - Date.parse(e.at)) / 1000;
  const logS = log ? rel(log.start_at) : null, logE = log && logS !== null ? logS + log.frames[log.frames.length - 1].t : null;
  const S = got ? rel(got.start_at) : logS ?? -10, end = got?.end_at ? rel(got.end_at) : got ? null : logE;
  const v = useRef<HTMLVideoElement>(null), [t, setT] = useState(S), [dur, setDur] = useState<number | null>(null), [play, setPlay] = useState(false), [rate, setRate] = useState(1), [loop, setLoop] = useState(true), [mediaError, setMediaError] = useState(false), [gone, setGone] = useState(false);
  const E = end ?? (dur !== null ? S + dur : 5);
  const video = !!ready && !mediaError, jointOnly = !video && !!log;
  useEffect(() => { if (v.current) { v.current.playbackRate = rate; v.current.loop = loop; } }, [rate, loop, ready]);
  useEffect(() => { if (jointOnly) setT(S); }, [jointOnly, S]);
  // 재생 중 시계: 영상이면 영상 시각을 매 화면마다 읽고(timeupdate 는 초에 4 번뿐), 관절 기록만이면 배속대로 앞으로 · 반복
  const clock = useRef({ t: S }); clock.current.t = t;
  useEffect(() => {
    if (!play) return;
    let frame = 0, last = performance.now();
    const step = (now: number) => {
      if (video && v.current) setT(S + v.current.currentTime);
      else if (jointOnly) {
        let next = clock.current.t + ((now - last) / 1000) * rate;
        if (next >= E) { if (loop) next = S; else { setT(E); setPlay(false); return; } }
        setT(next);
      }
      last = now; frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [play, video, jointOnly, rate, loop, S, E]);
  const p = (x: number) => `${(Math.min(Math.max((x - S) / (E - S || 1), 0), 1) * 100).toFixed(2)}%`;
  const ticks = [] as number[]; for (let x = Math.ceil(S / 5) * 5; x <= E + 1e-9; x += 5) ticks.push(x);
  const unit = english ? 's' : '초';
  const sign = (x: number) => `${x < 0 ? '−' : x > 0 ? '+' : ''}${Math.abs(x).toFixed(1)} ${unit}`;
  const tick = (x: number) => `${x < 0 ? '−' : x > 0 ? '+' : ''}${Math.abs(x)} ${unit}`;
  // 클립을 원했지만 기다림(CLIP_WAIT_MS)이 지나도 영상 · 관절이 없는 지난 사건: 「아직 · 만드는 중」 이 아니라 남지 않았다고(납품 15 · K-02 #47093: 5 초 뒤 로봇 연결이 끊겨 원자료 없음)
  const lost = !!clip && !('why' in clip) && !ready && !got && Date.now() - Date.parse(e.at) > CLIP_WAIT_MS;
  const LOST = english ? 'No video or joint record was kept for this event (the robot stopped sending around it).' : '이 사건 때 영상 · 관절 기록이 서버에 남지 않았습니다. 사건 앞뒤로 로봇이 기록을 보내지 못했습니다.';
  const why = !clip ? '클립을 확인하는 중…' : 'why' in clip ? `영상을 볼 수 없습니다. ${clip.why}` : ready ? '' : got ? reason(got) : lost ? LOST : '이 사건의 클립이 아직 없습니다.';
  const toggle = () => {
    if (jointOnly) { if (!play && t >= E) setT(S); setPlay(!play); return; }
    const x = v.current; if (!x) return; if (x.paused) { void x.play().catch(() => setMediaError(true)); } else x.pause();
  };
  // 막대를 누르거나 끌면 그 시각으로(영상 · 3D 재현 함께)
  const seek = (x: ReactPointerEvent<HTMLDivElement>) => {
    if (off) return;
    const r = x.currentTarget.getBoundingClientRect(), to = S + Math.min(Math.max((x.clientX - r.left) / (r.width || 1), 0), 1) * (E - S);
    if (video && v.current) v.current.currentTime = Math.max(0, to - S);
    setT(to);
  };
  const at = e.robot_at ?? e.at, sub = history ? (english ? 'Simulation history time' : '시뮬 이력 시각') : e.robot_at ? (sim ? '시뮬 시각' : '로봇 시각') : '서버가 받은 시각';
  const off = !video && !jointOnly;
  const kept = !history && !!got?.source;
  const what = history ? (english ? 'Simulation replay video' : '시뮬 재현 영상')
    // 왼쪽 칸 = 로봇 시점(승인 u8_2_fall · 조정 12/03 17:12): 카메라 없는 사건은 서버가 관절 기록을 머리 앞 카메라 자리에서 그린 영상
    : got?.source === 'joint_replay' ? (english ? 'Robot view replay' : '로봇 시점 재현')
      : got?.source === 'simulation_camera' ? (english ? 'Sim front camera' : '시뮬 앞 카메라') : sim ? '시뮬 화면 녹화' : '앞 카메라';
  const peak = log ? Math.max(...log.frames.map((f) => tiltDeg(f.base.wxyz))) : null;
  return <>
    <div className={`vid c${sim ? ' sim' : ''}`} data-clip-pane>
      {ready && <video ref={v} src={ready.url!} playsInline preload="metadata" onTimeUpdate={(x) => setT(S + x.currentTarget.currentTime)}
        onLoadedMetadata={(x) => { setDur(x.currentTarget.duration || null); setT(S + x.currentTarget.currentTime); }}
        onError={() => { setMediaError(true); void mediaExpired(ready.url!).then(setGone); }} onPlay={() => setPlay(true)} onPause={() => setPlay(false)} onEnded={() => setPlay(false)} />}
      {ready && <span className="g dk ov" style={{ left: '18px', top: '18px' }}><Ic d={IC.video} s={16} />{what}<small>{english ? 'Server-made clip' : '서버가 만든 클립'} · {(E - S).toFixed(1)} {unit}</small></span>}
      {sim && <span className="g dk ov" style={{ right: '18px', top: '18px', borderStyle: 'dashed' }}>모의 실행</span>}
      {ready && !inApp() && (gone ? <span className="g dk ov u8-clip-download" role="link" aria-disabled="true" data-download-off title={DOWNLOAD_EXPIRED} style={{ opacity: 0.55, cursor: 'not-allowed' }}>
        <Ic d={IC.dl} s={16} />{langPref() === 'en' ? 'Download MP4' : 'MP4 다운로드'}<small>{DOWNLOAD_EXPIRED}</small></span>
        : <a className="g dk ov u8-clip-download" href={ready.url!} download={`foothold-${e.id}.mp4`}>
        <Ic d={IC.dl} s={16} />{langPref() === 'en' ? 'Download MP4' : 'MP4 다운로드'}</a>)}
      {why && <p className="u8-vwhy" data-clip-why role="status">{why}{got?.status === 'PENDING' && got.clip_id && <> <button type="button" className="btns" onClick={() => again(got.clip_id!)}>다시 확인</button></>}</p>}
      {mediaError && <p className="u8-vwhy" role="status" data-media-error={gone ? 'expired' : ''}>{gone ? CLIP_EXPIRED : langPref() === 'en' ? 'Unable to play this video.' : '이 영상을 재생할 수 없습니다.'}</p>}
      <div className="tc"><small>{sub}</small>{full(at).slice(11)}.{String(new Date(at).getMilliseconds()).padStart(3, '0').slice(0, 1)}</div>
    </div>
    <div className={`vid d${sim ? ' sim' : ''}`} data-joint-pane>
      <span className="g dk ov" style={{ left: '18px', top: '18px' }}><Ic d={IC.cube} s={16} />3D 관절 재현{log && <small>{english ? `Joints · tilt recorded ${log.rate_hz} Hz` : `관절 · 몸 기울기 기록 ${log.rate_hz} Hz`}</small>}</span>
      {!joint ? <p className="u8-vwhy" role="status">관절 기록을 확인하는 중…</p>
        : 'why' in joint ? <p className="u8-vwhy" data-joint-why>{lost ? (english ? 'No joint record either.' : '관절 기록도 없습니다.') : <>관절 재현을 볼 수 없습니다. {joint.why}</>}</p>
          : <JointReplay log={joint.ok} at={e.at} t={t} />}
    </div>
    <div className="pane trp" aria-disabled={off || undefined} data-trp>
      <button type="button" className="pp" id="pp" aria-label={play ? '멈춤' : '재생'} disabled={off} onClick={toggle}><Ic d={play ? IC.pause : IC.play} s={22} /></button>
      <div className="now"><small>사건 기준</small><span id="now">{sign(t)}</span></div>
      <div className="tl" id="tl" onPointerDown={(x) => { x.currentTarget.setPointerCapture?.(x.pointerId); seek(x); }} onPointerMove={(x) => { if (x.buttons & 1) seek(x); }} data-seek><div className="tr" /><div className="seg done" style={{ left: '0', width: p(t) }} />
        {E > 5 && <div className="seg ex" style={{ left: p(5), width: `calc(100.00% - ${p(5)})` }} />}
        <span className="mk" style={{ left: p(0), color: LV_COLOR[l] }}>사건<i style={{ background: LV_COLOR[l] }} /></span>
        {(history || kept) && ready ? <span className="mk" style={{ left: '100%', color: 'var(--mu2)', transform: 'translateX(-100%)', alignItems: 'flex-end' }}>끝 {sign(E)}<i style={{ background: 'rgba(255,255,255,.35)' }} /></span>
          : E > 5 ? <><span className="mk" style={{ left: p(5), color: 'var(--mu2)' }}>5 초 뒤<i style={{ background: 'rgba(255,255,255,.35)' }} /></span>
          <span className="mk" style={{ left: '100.00%', color: '#ffffff', transform: 'translateX(-100%)', alignItems: 'flex-end' }}>{end === null ? '일어섬' : '끝'} +{E.toFixed(1)} 초<i style={{ background: '#ffffff' }} /></span></>
          : <span className="mk" style={{ left: '100.00%', color: 'var(--mu2)', transform: 'translateX(-100%)', alignItems: 'flex-end' }}>{end === null && !ready ? '일어설 때까지' : '5 초 뒤'}<i style={{ background: 'rgba(255,255,255,.35)' }} /></span>}
        {ticks.map((x) => <span key={x} className="tk" style={{ left: p(x) }} data-tick>{tick(x)}</span>)}
        <span className="hd" id="hd" style={{ left: p(t) }} /></div>
      <div className="spd" id="spd" role="group" aria-label="재생 속도">{[0.25, 0.5, 1, 2].map((s) => <button key={s} type="button" className={rate === s ? 'on' : undefined} aria-pressed={rate === s} disabled={off} onClick={() => setRate(s)}>{s} 배</button>)}</div>
      <button type="button" className={`rp${loop ? ' on' : ''}`} id="rp" aria-pressed={loop} disabled={off} onClick={() => setLoop(!loop)}><Ic d={IC.repeat} s={18} />반복</button>
    </div>
    <div className="pane inf">
      <ScenePlace scene={scene} shot={poster ? 'poster' : ready && !mediaError ? 'frame' : 'none'}>
        {poster ? <img src={poster} alt="" aria-hidden /> : ready && !mediaError && <video src={`${ready.url}#t=0.1`} preload="metadata" muted playsInline aria-hidden tabIndex={-1} />}</ScenePlace>
      {peak !== null && <div style={{ flex: '1.1' }}><span>몸 기울기 최대</span><b data-peak-tilt><Ic d={IC.angle} s={20} />{Math.round(peak)}°</b><span>{english ? 'From the joint record' : '관절 기록에서 셈'}</span></div>}
      <SpeedCell scene={scene} />
      <div style={{ flex: '1.3' }}><span>클립 범위</span>{ready ? <b><Ic d={IC.film} s={20} />{(E - S).toFixed(1)} {unit}</b> : <b className="u8-none"><Ic d={IC.film} s={20} />{lost ? (english ? 'Not kept' : '남지 않음') : english ? 'Making' : '만드는 중'}</b>}
        <span>{history || kept ? (ready ? `${sign(S)} ~ ${sign(E)}` : english ? 'Recorded frame range' : '측정 프레임 범위')
          : english ? (end === null && got ? '10 s before until recovery' : '10 s before to 5 s after')
            : `10 초 전부터 ${end === null && got ? '일어설 때까지' : '5 초 뒤까지'}`}</span></div>
      <div style={{ flex: '1.2' }}><span>만든 곳</span><b><Ic d={IC.server} s={20} />서버</b><span>{sim ? '시뮬 기록으로 만듦' : got?.source === 'joint_replay' ? '카메라 없음 · 관절 기록으로 그림' : '로봇은 기록만 보냄'}</span></div>
      <AlertCell scene={scene} />
    </div>
  </>;
}

/** 라이다 · RGB 기록 파일(SENSOR_LOG_STORED): 사진 칸과 같은 자리 · 크기에 «무엇 · 몇 장 · 크기» 와 받기 링크. log_id 가 없으면 받기 없음 */
function SensorLog({ e }: { e: Ev }) {
  const d = e.data ?? {}, id = typeof d.log_id === 'string' ? d.log_id : '', what = d.device === 'lidar' ? '라이다' : d.device === 'rgb' ? 'RGB' : '센서';
  const kb = typeof d.byte_length === 'number' ? `${Math.max(1, Math.round(d.byte_length / 1024))} KB` : '';
  const frames = typeof d.frame_count === 'number' ? `${d.frame_count} 프레임` : '';
  const said = [`${what} 기록`, frames, kb].filter(Boolean).join(' · ');
  return id ? <a className="u8-photo u8-nophoto" data-sensor-log={d.device} href={api.sensorLogUrl(id)} download style={{ flexDirection: 'column', gap: '8px', textDecoration: 'none' }}>
    <Ic d={IC.film} s={26} style={{ color: '#00c389' }} /><span>{said}</span><span className="mu2" style={{ fontSize: '12.5px' }}>눌러서 기록 파일 받기</span></a>
    : <span className="u8-photo u8-nophoto" data-sensor-log="bad">{`${said} · 파일 주소 없음`}</span>;
}

/** 실행 단계가 남긴 파일 사건(사진 저장 · 라이다 · RGB 기록 저장)의 진행 순서 한 줄: 사건 이름 · 임무 · 몇 번째 지점 · 몇 번째 단계.
 *  서버 data(waypoint_idx · step_idx · mission_name) 그대로. 그 밖의 사건이거나 값이 없으면 null(«진행 순서는 서버에 값 없음») */
export function fileStep(e: Ev) {
  const d = e.data ?? {}, what = d.device === 'lidar' ? '라이다' : d.device === 'rgb' ? 'RGB' : '센서';
  const name = e.code === 'PHOTO_STORED' ? '사진 저장' : e.code === 'SENSOR_LOG_STORED' ? `${what} 기록 저장` : null;
  if (!name || typeof d.waypoint_idx !== 'number' || typeof d.step_idx !== 'number') return null;
  return { name, mission: typeof d.mission_name === 'string' ? d.mission_name : null, point: d.waypoint_idx + 1, step: d.step_idx + 1 };
}

/** 그날 모드 바뀜 한 줄(Codex 19:45 · 42 건인 날 아래 사실 칸과 겹침): 한 줄에 MODE_DAY 개만 · 고른 전환이 보이게 · 양옆 ‹ › 로 넘김(목록 쪽 넘김 단추 모양) · 가로 스크롤 없음 */
const MODE_DAY = 4;
function ModeDay({ days, at, pick }: { days: Ev[]; at: string; pick: (e: Ev) => void }) {
  const last = Math.max(0, days.length - MODE_DAY), sel = Math.max(0, days.findIndex((x) => x.id === at));
  const [start, setStart] = useState(() => Math.min(last, Math.max(0, sel - 1)));
  const shown = days.slice(start, start + MODE_DAY), more = days.length > MODE_DAY;
  return <div className="u8-modeday" data-mode-day data-mode-day-range={`${start + 1}-${start + shown.length}/${days.length}`}>
    {more && <button type="button" className="btns u8-modeday-turn" aria-label="그날 모드 바뀜 앞" disabled={start === 0} onClick={() => setStart(Math.max(0, start - MODE_DAY))}>‹</button>}
    {shown.map((x) => { const m = modeMove(x)!;
      return <button type="button" key={x.id} className={x.id === at ? 'on' : undefined} aria-current={x.id === at || undefined} onClick={() => pick(x)} data-mode-day-item={x.id}>
        <span className="mu2">{clock(stamp(x))}</span><b translate="no">{m.from.name.replace(/ Mode$/, '')} → {m.to.name.replace(/ Mode$/, '')}</b></button>; })}
    {more && <button type="button" className="btns u8-modeday-turn" aria-label="그날 모드 바뀜 뒤" disabled={start >= last} onClick={() => setStart(Math.min(last, start + MODE_DAY))}>›</button>}
    {more && <span className="u8-modeday-num" data-mode-day-num>{start + 1}–{start + shown.length} / {days.length}</span>}
  </div>;
}
/** 기록만 남은 사건(u8_4): 무엇이 있었나(서버 문장) · 진행 순서(파일 사건만 서버 값, 그 밖은 없음) · 사람 · 시각, 오른쪽 = 같은 로봇의 그날 사건(GET /events robot_id · 그날) */
function InfoView({ e, n, c, pick }: { e: Ev; n: Names; c: HistoryCtx; pick: (e: Ev) => void }) {
  const g = groupOf(e.category), r = n.robot(e), day = new Date(stamp(e)).toLocaleDateString('sv'), photo = photoOf(e), step = fileStep(e);
  const near = useEvents({ ...NONE, robot: e.robot_id ?? '', from: day, to: day }, c.cancel, 20), [bad, setBad] = useState(false), move = modeMove(e);
  // 「그날 모드 바뀜」 은 그날 사건 20 건(near)이 아니라 모드 전환만 따로 받음: 사이에 다른 사건이 많아도 빠지지 않게(Codex 19:37)
  const moves = useEvents({ ...NONE, category: MODE_SWITCHES, robot: e.robot_id ?? '', from: day, to: day }, c.cancel, 100, !move);
  const scene = sceneOf(e), poster = posterOf(e), [shotBad, setShotBad] = useState(false);
  // 아래 사실 칸 첫째: 사람이 한 사건이면 「사람」, 로봇이 스스로 모드를 바꾼 사건(data.source robot)이면 「바꾼 곳」(임무 중이면 임무 단계). 모르면 칸을 뺌 (조정 12/03 18:48 ②)
  const who: [string, string] | null = n.user(e) ? ['사람', n.user(e)!] : e.data?.source === 'robot' ? ['바꾼 곳', e.run_id || e.data?.run_id ? '임무 단계 (로봇)' : '로봇 쪽 · 앱 요청 아님'] : null;
  const card = (m: { name: string; note: string }, now: boolean) => <div className="u8-mode" data-mode-card={now ? 'to' : 'from'} style={{ width: '340px', height: '200px', borderRadius: '20px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px',
    background: now ? 'rgba(0,195,137,.12)' : 'rgba(255,255,255,.04)', boxShadow: `inset 0 0 0 1px ${now ? 'rgba(0,195,137,.45)' : 'rgba(255,255,255,.12)'}`, color: now ? '#fff' : '#cfd5de' }}>
    <Ic d={IC.mount} s={30} style={{ color: now ? '#00c389' : '#9aa19d' }} /><span style={{ fontSize: '22px', fontWeight: '800' }} translate="no">{m.name}</span>{m.note && <span className="mu2" style={{ fontSize: '13px', fontWeight: '600' }}>{m.note}</span>}</div>;
  return <>
    <div className="pane" style={{ left: '388px', top: '160px', width: '1000px', bottom: '24px', padding: '28px 30px' }} data-info-pane>
      <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">{move ? '무엇이 바뀌었나' : '무엇이 있었나'}</span>
        <span className="row mu2" style={{ gap: '8px', fontSize: '13.5px', fontWeight: '600' }}><Ic d={IC.info} s={17} />{e.severity === 'INFO' ? '정보 단계 사건은 영상 없이 기록만 남깁니다' : '이 사건은 영상 없이 기록만 남았습니다'}</span></div>
      <div className="row" style={{ gap: '26px', marginTop: '30px', justifyContent: 'center' }}>
        {photo && !bad && <img className="u8-photo" src={api.photoUrl(photo)} alt="찍은 사진" loading="lazy" decoding="async" onError={() => setBad(true)} />}
        {(e.code === 'PHOTO_STORED' && (!photo || bad)) && <span className="u8-photo u8-nophoto" data-photo="bad">사진을 불러오지 못함</span>}
        {e.code === 'PHOTO_STORE_FAILED' && <span className="u8-photo u8-nophoto" data-photo="failed">사진 저장 실패</span>}
        {e.code === 'SENSOR_LOG_STORED' && <SensorLog e={e} />}
        {move ? <>{card(move.from, false)}<span style={{ color: '#9aa19d', display: 'flex' }}><Ic d={IC.back} s={28} style={{ transform: 'scaleX(-1)' }} /></span>{card(move.to, true)}</>
        : <div className="u8-said" style={{ minHeight: '200px', borderRadius: '20px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', background: 'rgba(0,195,137,.12)', boxShadow: 'inset 0 0 0 1px rgba(0,195,137,.45)', color: '#fff' }}>
          <Ic d={g?.ic ?? IC.info} s={30} style={{ color: '#00c389' }} />
          <span style={{ fontSize: '22px', fontWeight: '800' }} data-said>{title(e)}</span>
          {/* 문장 속 원시 코드(LINK_DROP …)는 사람 말로 바꿔 보이고, 원래 코드는 여기 펼침 안 작은 회색 글로만(rawcode.ts · AUDIT-APP-2330 98 줄) */}
          {!told(e.message) && rawCodes(e.message).length > 0 && <details className="u8-raw" data-rawcode><summary>상세</summary><span translate="no">{rawCodes(e.message).join(' · ')}</span></details>}
        </div>}
      </div>
      {step && <><div style={{ marginTop: '52px', fontSize: '15px', fontWeight: '800', marginBottom: '8px' }}>진행 순서</div>
      <div className="row" style={{ height: '64px', gap: '14px', borderBottom: '1px solid var(--line)', fontSize: '14.5px', fontWeight: '700' }} data-step>
        <span className="mu2" style={{ width: '80px', fontSize: '13.5px' }}>{clock(stamp(e))}</span><Ic d={g?.ic ?? IC.info} s={19} style={{ color: '#00c389' }} />
        <span>{step.name}</span><span className="mu2">임무 {step.mission ? `${step.mission} · ` : ''}{step.point} 번째 지점 · {step.step} 번째 단계</span></div></>}
      {move && <>
        {/* 모드 전환 그때 값(조정 12/03 16:10 「나」): 클립 없이 일어난 곳 · 사건 전 속도 · 알림 · 장면 그림 한 장. 클립 화면 아래 줄과 같은 칸 */}
        <div style={{ marginTop: '36px', fontSize: '15px', fontWeight: '800', marginBottom: '8px' }}>바뀐 때</div>
        <div className="inf" data-scene-facts style={{ position: 'relative', left: 'auto', right: 'auto', top: 'auto', bottom: 'auto', height: '152px', borderTop: '1px solid var(--line)', borderBottom: '1px solid var(--line)' }}>
          <ScenePlace both scene={scene} shot={poster && !shotBad ? 'poster' : 'none'}>{poster && !shotBad && <img src={poster} alt="" aria-hidden onError={() => setShotBad(true)} />}</ScenePlace>
          <SpeedCell scene={scene} />
          <AlertCell scene={scene} />
        </div>
        {/* 그날 이 로봇의 모드 바뀜(조정 12/03 18:48 ②): 같은 로봇 그날 사건(GET /events) 중 모드 전환만 · 시각 순 · 이 사건 표시. 하나뿐이면 줄을 그리지 않음 */}
        {(() => { const days = moves.items.filter((x) => modeMove(x)).sort((a, b) => stamp(a).localeCompare(stamp(b)));
          return days.length > 1 && <>
            <div style={{ marginTop: '32px', fontSize: '15px', fontWeight: '800', marginBottom: '8px' }}>그날 모드 바뀜</div>
            <ModeDay key={e.id} days={days} at={e.id} pick={pick} /></>; })()}
      </>}
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${1 + (e.robot_at ? 1 : 0) + (who ? 1 : 0)},1fr)`, gap: '0', position: 'absolute', left: '30px', right: '30px', bottom: '28px', borderTop: '1px solid var(--line)', paddingTop: '24px' }}>
        {who && <div><div className="mu2" style={{ fontSize: '13px', fontWeight: '600' }}>{who[0]}</div><div style={{ fontSize: '18px', fontWeight: '800', marginTop: '6px' }} data-fact="who">{who[1]}</div></div>}
        {e.robot_at && <div><div className="mu2" style={{ fontSize: '13px', fontWeight: '600' }}>로봇 시각</div><div style={{ fontSize: '18px', fontWeight: '800', marginTop: '6px' }} data-fact="robot-at">{full(e.robot_at)}</div></div>}
        <div><div className="mu2" style={{ fontSize: '13px', fontWeight: '600' }}>서버가 받은 시각</div><div style={{ fontSize: '18px', fontWeight: '800', marginTop: '6px' }} data-fact="at">{full(e.at)}</div></div>
      </div>
    </div>
    <div className="pane" style={{ left: '1412px', top: '160px', right: '24px', bottom: '24px', padding: '28px 24px' }} data-near>
      <div className="ttl">같은 시간대{r ? ` ${r}` : ''}</div>
      <div className="mu2" style={{ fontSize: '13px', fontWeight: '600', marginTop: '6px' }}>그날 사건</div>
      <div className="u8-near" style={{ marginTop: '16px' }}>
        {foldNoise(near.items).list.map((x) => { const xl = lvOf(x);
          return <button type="button" key={x.id} className={`sev${x.id === e.id ? ' sel' : ''}`} style={{ height: '64px' }} onClick={() => pick(x)}><span className={`dt ${xl}`}><Ic d={LV[xl][1]} s={17} /></span>
            <div style={{ flex: '1', minWidth: '0' }}>{title(x)}<small>{clock(stamp(x))}</small></div>{clipEvent(x) && <Ic d={IC.film} s={16} style={{ color: '#9aa19d' }} />}</button>; })}
        {near.err && <p className="u8-msg" role="alert">그날 사건을 받지 못했습니다. {why(near.err)}</p>}
        {near.busy && <p className="u8-msg mu2" role="status">불러오는 중…</p>}
      </div>
      <div style={{ position: 'absolute', left: '24px', right: '24px', bottom: '24px', fontSize: '12.5px', fontWeight: '600', color: 'var(--mu2)', lineHeight: '1.6', borderTop: '1px solid var(--line)', paddingTop: '16px' }}>영상이 있는 사건만 <Ic d={IC.film} s={14} style={{ verticalAlign: '-2px' }} /> 표시가 붙습니다.</div>
    </div>
  </>;
}

/** 창 틀(u8_6 · u8_8 .dim + .g.mdl): Esc · 바깥 누름 · × 로 닫음, 열면 첫 칸에 초점 */
function Modal({ name, close, children }: { name: string; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;   // 닫으면 연 단추로 초점을 돌림
    box.current?.querySelector<HTMLElement>('button:not([disabled]):not([data-x]),input:not([disabled])')?.focus();
    return () => { if (from?.isConnected) from.focus(); };
  }, []);
  return <>
    <div className="dim" onClick={close} />
    <div ref={box} className="g mdl" role="dialog" aria-modal="true" aria-label={name} onKeyDown={(x) => { if (x.key === 'Escape') close(); }}>
      <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">{name}</span><button type="button" id="n-x" data-x aria-label="닫기" onClick={close}><Ic d={IC.x} s={22} /></button></div>
      {children}
    </div>
  </>;
}
/** 고르기 칩(.ck): 서버 거르기는 한 값이라 «전부 켜짐 = 전체» 또는 «하나만». 전부 켜졌을 때 누르면 그것만, 하나뿐인 것을 누르면 다시 전부 */
const pickOne = (cur: string, k: string) => (cur === '' ? k : cur === k ? '' : k);

/** 내보내기 창(u8_6): 기간 · 묶음 · 등급 → 서버 CSV(export.csv). 형식 JSON · 클립 묶음은 서버에 없어 잠금 + 까닭. 내려받으면 목록 머리에 u8_7 줄 */
/** 오늘에서 n 일 뒤(음수 = 앞) 현지 날짜 YYYY-MM-DD */
const ymd = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv'); };
/** 날짜 칸: 브라우저 언어 날짜 고르개 대신 시안 꼴 YYYY-MM-DD 글 칸. 다 쓴 값(있는 날짜)이나 빈 값만 넘긴다 */
function DayBox({ label, value, set }: { label: string; value: string; set: (v: string) => void }) {
  const [d, setD] = useState(value);
  useEffect(() => setD(value), [value]);
  const ok = (v: string) => v === '' || (/^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00`).toLocaleDateString('sv') === v);
  return <input className="num u8-day" type="text" inputMode="numeric" maxLength={10} placeholder="YYYY-MM-DD" aria-label={label} value={d}
    onChange={(x) => { const v = x.target.value; setD(v); if (ok(v)) set(v); }} onBlur={() => setD(value)} />;
}
/** 서버 내보내기 한도(events_api EXPORT_LIMIT · 넘으면 400 EXPORT_LIMIT) */
export const EXPORT_MAX = 10_000;
/** 시안 u8_7 「폴더 열기」 자리: 브라우저는 내려받은 폴더를 열 수 없어 어디 있는지만 알린다(단추로 꾸미지 않음) */
export const GOT_WHERE = '다운로드 폴더에 저장됨';
export const GOT_WHERE_HINT = '웹 화면은 폴더를 직접 열 수 없습니다. 브라우저 다운로드 목록(Chrome · Edge 는 Ctrl+J, Mac 은 ⌘+Shift+J)에서 파일을 여세요.';
/** 셈 결과: n = 센 건수(over 면 한도 + 1 에서 멈춤) · cut = 한도째(새 것부터 10,000 번째) 사건의 현지 날짜 · err = 끝까지 못 셈 */
export type Count = { n: number; done: boolean; over: boolean; cut: string; err: string };
/** 내보내기 전에 건수를 셈(u8_6 · W6 1130): 서버에 건수 API 가 없어 같은 거르기로 GET /events(100 건씩)를 한도 + 1 건까지 넘겨 셈. 읽기만.
 *  거르기가 바뀌면 앞 셈은 끊는다. 같은 cursor 가 다시 오면(어긋난 응답) 멈추고 «세지 못함» */
function useExportCount(q: URLSearchParams | null, cancel?: AbortSignal): Count | null {
  const [c, setC] = useState<Count | null>(null), key = q?.toString() ?? '';
  useEffect(() => {
    if (!q) { setC(null); return; }
    const stop = new AbortController(), off = () => stop.abort();
    cancel?.addEventListener('abort', off);
    let n = 0, cut = '', cursor: string | null = null;
    const seen = new Set<string>();
    setC({ n: 0, done: false, over: false, cut: '', err: '' });
    (async () => {
      try {
        for (;;) {
          const p = new URLSearchParams(q); p.set('limit', '100'); if (cursor) p.set('cursor', cursor);
          const r = await api.events(p, stop.signal);
          if (stop.signal.aborted) return;
          const items = Array.isArray(r?.items) ? r.items : [];
          if (!cut && n + items.length >= EXPORT_MAX) cut = new Date(items[EXPORT_MAX - n - 1].at).toLocaleDateString('sv');
          n += items.length;
          if (n > EXPORT_MAX) { setC({ n, done: true, over: true, cut, err: '' }); return; }
          if (!r.next_cursor) { setC({ n, done: true, over: false, cut, err: '' }); return; }
          if (seen.has(r.next_cursor)) { setC({ n, done: true, over: false, cut, err: '서버가 같은 쪽을 다시 주었습니다.' }); return; }
          seen.add(r.next_cursor); cursor = r.next_cursor;
          setC({ n, done: false, over: false, cut, err: '' });
        }
      } catch (x) {
        if (stop.signal.aborted || (x instanceof ApiFail && x.code === 'CANCELED')) return;
        setC({ n, done: true, over: false, cut, err: x instanceof ApiFail ? x.message : '서버에 연결하지 못했습니다.' });
      }
    })();
    return () => { stop.abort(); cancel?.removeEventListener('abort', off); };
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  return c;
}
/** 한도 안에 드는 기간 시작: 한도째 사건 날의 다음 날(그날 뒤 사건은 한도보다 적음). 끝을 넘으면(하루만으로도 넘음) 없음 */
export const fitFrom = (cut: string, to: string) => { if (!cut) return ''; const d = new Date(`${cut}T00:00:00`); d.setDate(d.getDate() + 1); const s = d.toLocaleDateString('sv'); return to && s > to ? '' : s; };
function ExportModal({ c, f, close, done }: { c: HistoryCtx; f: Filter; close: () => void; done: (g: Got) => void }) {
  // 시안 u8_6: 지금 필터에 기간이 있으면 그 기간, 없으면 최근 7 일(오늘 포함)을 채워 둔다
  const [from, setFrom] = useState(() => (f.from || f.to ? f.from : ymd(-6))), [to, setTo] = useState(() => (f.from || f.to ? f.to : ymd(0))), [cat, setCat] = useState(f.category), [sev, setSev] = useState(f.severity);
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const late = !!from && !!to && from > to, days = from && to && !late ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 : 0;
  // 건수를 먼저 셈(W6 1130 u8_6: 기본 7 일 · 전체가 서버 400 「10,000개 넘음」). 넘으면 내보내기를 끄고 까닭 + 줄일 기간
  const count = useExportCount(late ? null : params({ ...f, category: cat, severity: sev, from, to }), c.cancel);
  const over = !!count?.over, fit = over && !f.source ? fitFrom(count.cut, to) : '';
  // 기본 7 일(지금 필터에 기간 없음)이 한도를 넘으면 한 번만 들어가는 기간으로 줄여 둔다(무엇을 줄였는지 한 줄로)
  const auto = useRef(!(f.from || f.to)), [cut, setCut] = useState('');
  useEffect(() => { if (auto.current && over && fit) { auto.current = false; setCut(from); setFrom(fit); } else if (count?.done) auto.current = false; }, [over, fit, count?.done]);   // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => {
    const q = params({ ...f, category: cat, severity: sev, from, to });
    if (late) { setErr('기간 시작이 끝보다 늦습니다.'); return; }
    if (over) return;
    if (!q) { setErr(`내보내지 못했습니다. ${BAD_DAY.message}`); return; }
    setBusy(true); setErr('');
    try { done(await download(q, fileName(from, to), c.cancel)); } catch (x) { if (!(x instanceof ApiFail && x.code === 'CANCELED')) setErr((x as Error).message); setBusy(false); }
  };
  return <Modal name="기록 내보내기" close={close}>
    <div className="fm">
      <span>기간</span>
      <div className="inp u8-days" style={{ justifyContent: 'space-between' }} aria-invalid={late || undefined}>
        <span className="row" style={{ gap: '6px' }}><DayBox label="내보낼 기간 시작" value={from} set={setFrom} />~<DayBox label="내보낼 기간 끝" value={to} set={setTo} />
          <span data-span>{days ? `· ${days} 일` : !from && !to ? '· 처음부터 지금까지' : ''}</span></span><Ic d={IC.cal} s={18} /></div>
      <span>묶음</span>
      <div className="ck" role="group" aria-label="내보낼 묶음">{GROUPS.filter((g) => g.k).map((g) => <button key={g.name} type="button" className={!cat || cat === g.k ? 'on' : undefined} aria-pressed={cat === g.k} onClick={() => setCat(pickOne(cat, g.k))}>
        {(!cat || cat === g.k) && <Ic d={IC.check} s={14} />}{g.name}</button>)}</div>
      <span>등급</span>
      <div className="ck" role="group" aria-label="내보낼 등급">{SEVS.map(([k, l]) => <button key={k} type="button" className={!sev || sev === k ? 'on' : undefined} aria-pressed={sev === k} onClick={() => setSev(pickOne(sev, k))}>
        {(!sev || sev === k) && <Ic d={IC.check} s={14} />}{LV[l][0]}</button>)}</div>
      <span>형식</span>
      <div className="lseg"><span className="on">CSV · 표</span><span {...DISABLED} data-missing="json" title="지금은 CSV 로만 내보냅니다">JSON · 분석용</span></div>
      <span>클립</span>
      <div className="row" style={{ justifyContent: 'space-between', fontWeight: '700' }} aria-disabled="true" data-missing="clip-zip" title="영상은 사건 화면에서 하나씩 내려받습니다">영상 (MP4) 과 관절 재현 기록을 함께 담습니다<span className="sw" /></div>
    </div>
    {/* 시안 u8_6 아래 한 줄: 「사건 n 건」 + 안내. 넘음 · 세지 못함만 따로 경고 줄 */}
    <p className="note" role="status" data-export-count={!count ? undefined : over ? 'over' : count.err ? 'err' : count.done ? 'done' : 'counting'}>
      {count && !over && !count.err ? <>{count.done ? '사건' : '사건을 세는 중'} <b className="num" data-n={count.n}>{count.n.toLocaleString('en-US')}</b> {'건'}{'. '}</> : null}
      {'CSV 로 내보내며 10,000 건까지 담습니다.'}</p>
    {(over || count?.err) && <p className="u8-msg" role="alert" data-export-warn>
      {over ? <>{'내보낼 기록이 10,000 건을 넘어 내보낼 수 없습니다.'} {fit ? '기간을 줄이세요.' : '묶음이나 등급을 하나로 골라 줄이세요.'}</> : <>{'건수를 세지 못했습니다.'} {count!.err}</>}
      {fit && <> <button type="button" className="btns" data-export-fit={fit} onClick={() => { setCut(''); setFrom(fit); }}>{'이 기간으로 줄이기'} <span className="num">{fit} ~ {to}</span></button></>}</p>}
    {cut && !over && <p className="note" data-export-cut={cut}>{'기본 7 일은 10,000 건을 넘어 기간 시작을 줄였습니다.'} <span className="num">{cut} → {from}</span></p>}
    {err && <p className="u8-msg" role="alert">{err}</p>}
    <div className="mb"><button type="button" className="cn" id="n-cancel" onClick={close}>취소</button>
      <button type="button" className="btnp" id="n-go" disabled={busy || late || over} title={over ? '내보낼 기록이 10,000 건을 넘어 내보낼 수 없습니다.' : undefined} onClick={go}><Ic d={IC.dl} s={18} />{busy ? '내보내는 중…' : '내보내기'}</button></div>
  </Modal>;
}

/** 지금 장면 저장 창(u8_8 · POST robots/{id}/records/mark-now): 내 로봇 하나 · 메모(200 자) → 주의 등급 · 클립 원함으로 남김.
 *  서버가 돌려준 클립 상태는 그대로 알림 줄에(지금은 NOT_BUILT = 서버 까닭 문장) */
export function MarkModal({ c, close, done }: { c: HistoryCtx; close: () => void; done: (t: { text: string; sub: string }) => void }) {
  const mine = myRobots(c.user, c.robots).filter((robot) => !c.historyOnly?.has(robot.id)), here = c.robot && mine.some((r) => r.id === c.robot!.id) ? c.robot.id : mine[0]?.id ?? '';
  const [robot, setRobot] = useState(here), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [now] = useState(() => clock(new Date().toISOString())), sending = useRef(false);
  const send = async () => {
    if (sending.current || !robot) return;   // 두 번 눌러도 한 번만
    sending.current = true; setBusy(true); setErr('');
    try {
      const r = await records.markNow(robot, { severity: 'WARN', note: note.trim() || null, clip: true }, c.cancel);
      done({ text: '지금 장면을 남겼습니다', sub: r.clip ? (r.clip.status === 'READY' ? '클립이 준비됐습니다.' : reason(r.clip)) : '영상 없이 기록만 남겼습니다.' });
    } catch (x) {
      if (!(x instanceof ApiFail && x.code === 'CANCELED')) setErr(`남기지 못했습니다. ${fail(x)}`);
    } finally { sending.current = false; setBusy(false); }
  };
  return <Modal name="지금 장면 저장" close={close}>
    <div className="fm">
      <span>로봇</span>
      <div className="ck" role="group" aria-label="로봇">{mine.map((r) => <button key={r.id} type="button" className={robot === r.id ? 'on' : undefined} aria-pressed={robot === r.id} onClick={() => setRobot(r.id)}>
        {robot === r.id && <Ic d={IC.check} s={14} />}<span translate="no">{r.name}</span> · {robotStatus(r).text}</button>)}</div>
      <span>메모</span>
      <label className="inp"><input aria-label="메모" maxLength={200} placeholder="메모(200 자까지)" value={note} onChange={(x) => setNote(x.target.value)} /></label>
      <span>남는 것</span>
      <div style={{ fontWeight: '700', lineHeight: '1.5' }}>{now} 의 10 초 전부터 5 초 뒤까지<br /><span className="mu" style={{ fontWeight: '600', fontSize: '13.5px' }}>영상 클립 · 메모 · 남긴 사람</span></div>
    </div>
    <p className="note">클립은 서버가 만듭니다. 묶음은 「임무」 로 들어갑니다.</p>
    {err && <p className="u8-msg" role="alert">{err}</p>}
    <div className="mb"><button type="button" className="cn" id="n-cancel" onClick={close}>취소</button>
      <button type="button" className="btnp" id="n-go" disabled={busy || !robot} onClick={send}><Ic d={IC.flag} s={18} />{busy ? '남기는 중…' : '남기기'}</button></div>
  </Modal>;
}

/** #26: 클립만 보기인데 서버가 준 사건 중 클립을 남긴 것이 없음 */
export const CLIPS_EMPTY = '재생할 수 있는 클립이 없습니다. 영상을 남긴 사건이 생기면 여기에 보입니다.';
/** 클립만 거름은 받은 쪽에만 걸림: 다음 쪽(ev.next)이 남았으면 「없다」 고 단정하지 않음(검토 stage 3 · 4) */
export const CLIPS_EMPTY_LOADED = '불러온 기록 중에는 재생할 수 있는 클립이 없습니다. 「더 보기」 로 이전 기록을 더 불러오세요.';
/** u11_8 빈 기록(.pane.empty · 그림은 생성 그림 records · emptyart W64) */
export const EmptyLog = () => <div className="pane empty" data-empty="log" aria-label="아직 기록이 없습니다"><EmptyArt kind="records" className="art" w={480} />
  <h2>아직 기록이 없습니다</h2><p>임무를 실행하거나 알림이 생기면 여기에 시간 순서로 남습니다.</p></div>;
