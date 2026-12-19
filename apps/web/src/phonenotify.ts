// 폰 로컬 알림 (팀장 12/03 결정 · 12/05 21:06 「오늘 다 진행해」): 앱이 켜진 동안만, FCM 없음.
// 무엇을 띄울지는 PC 알림 (종 · 서버 notifications.py KINDS) 갈래를 따른다. 네 갈래:
//   경고 warn    = 정지 잠금 · 정지 요청 · 넘어짐 · 연결 끊김 · 임무 실패 · 데모 온도 경고 · 사람 감지 정지
//   주의 caution = 관절 온도 급등 · 관절 온도 이상 · 데모 온도 주의 · 배터리 부족 · 길 벗어남
//   임무 끝 run   = 임무 완료
//   조종권 요청 lease = 조종권 요청 (서버 lease.requested 프레임) · 넘겨주기 (lease.offered)
// 결재 · 담당 바꿈 · 기간 끝 같은 일은 앱 안 종에만 둔다. 앱 껍데기 (apps/mobile MainActivity) 가 FootholdNative 를 넣었을 때만 보낸다
import type { Notification } from '../../contracts/ts';

export type PhoneKind = 'warn' | 'caution' | 'run' | 'lease';
export const PHONE_KIND_NAME: Record<PhoneKind, string> = { warn: '경고', caution: '주의', run: '임무 끝', lease: '조종권 요청' };
/** 서버 알림 kind → 폰 알림 갈래. 없는 kind 는 폰 알림을 띄우지 않는다 */
export const PHONE_KINDS: Record<string, PhoneKind> = {
  STOP_LATCHED: 'warn', STOP_REQUESTED: 'warn', STOP_REQUEST_CONFIRMED: 'warn', ROBOT_FALL_OBSERVED: 'warn', LINK_LOST: 'warn',
  RUN_FAILED: 'warn', DEMO_TEMP_WARNING: 'warn', DEMO_PERSON_STOP: 'warn',
  JOINT_TEMP_SPIKE: 'caution', JOINT_TEMP_OUTLIER: 'caution', DEMO_TEMP_CAUTION: 'caution', BATTERY_LOW: 'caution', ROUTE_DEVIATION: 'caution',
  RUN_COMPLETED: 'run',
};

type Native = { notify(kind: string, tag: string, title: string, body: string): boolean };
const native = (): Native | null => {
  const n = (globalThis as { FootholdNative?: Partial<Native> }).FootholdNative;
  return n && typeof n.notify === 'function' ? (n as Native) : null;
};
const sent = new Set<string>();

/** 한 건 보냄. 같은 tag 는 앞 알림을 바꾼다(네이티브). 껍데기가 없으면(PC · 브라우저) false */
export function phoneNotify(kind: PhoneKind, tag: string, title: string, body: string): boolean {
  const n = native();
  if (!n) return false;
  try { return n.notify(kind, tag, `${PHONE_KIND_NAME[kind]} · ${title}`, body) === true; } catch { return false; }
}

/** 종이 새로 받은 안 읽은 알림 가운데 네 갈래만, 한 알림은 한 번 */
export function phoneNotifyNotes(fresh: readonly Notification[]): number {
  if (!native()) return 0;
  let n = 0;
  for (const x of fresh) {
    const kind = PHONE_KINDS[x.kind];
    if (!kind || x.read_at || sent.has(x.id)) continue;
    sent.add(x.id);
    if (phoneNotify(kind, `note-${x.id}`, x.title, x.body)) n++;
  }
  return n;
}
