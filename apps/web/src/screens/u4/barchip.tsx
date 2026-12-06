// 머리줄 칩(시안 u11_2 ~ u11_4 · 11-29 가볍게): App 머리줄이 로봇 탭(robotu4.tsx) 없이 쓰게 여기로 옮겼다. 값 · 동작은 robotu4.tsx 때 그대로, robotu4.tsx 가 다시 내보낸다
import { useLive } from '../../rt';
import type { Robot } from '../../fake';
import { useRobotLine } from '../../proto/u11';

/** 시안 u11_2 ~ u11_4 머리줄 칩: 로봇 탭에서 보는 로봇이 리모컨 우선(내 조종) = 「K-01 리모컨 우선」 · 넘겨준 뒤 = 「K-01 보기 전용」 ·
 *  내 요청을 기다리는 동안 = 「(지금 조종자) 조종 중」. 그 밖 = 내 조종권 로봇들(「K-01 조종 중」 · 「K-01 외 n 대 조종 중」) · 없으면 칩 없음 */
export function barChipText(o: { at: 'link' | 'remote' | 'ask' | 'handed' | null; name: string; holder: string | null; driving: string[]; /** 조종권만 쥔 로봇(서버 lease.driving 아님 · 입력 2 초 없음 · Codex UI3 2) */ held?: string[]; /** 이 화면에 알림 섬이 있음(로봇 탭 · W123) */ isle?: boolean }) {
  // 리모컨이 쥐면 머리줄도 그 로봇은 「리모컨 조종 중」(팀장 12/06 16:00: 섬 「리모컨 조종 중」 인데 칩이 「조종 중」 으로 남아 상태가 둘로 읽힘 · 옛 W123 은 섬에서만 말함)
  if (o.at === 'remote') return o.isle ? `${o.name} 리모컨 조종 중` : `${o.name} 리모컨 우선`;
  if (o.at === 'handed') return `${o.name} 보기 전용`;
  if (o.at === 'ask' && o.holder) return `${o.holder} 조종 중`;
  const held = o.held ?? [];
  if (!o.driving.length) return !held.length ? null : held.length > 1 ? `${held[0]} 외 ${held.length - 1} 대 조종권` : `${held[0]} 조종권`;
  return o.driving.length > 1 ? `${o.driving[0]} 외 ${o.driving.length - 1} 대 조종 중` : `${o.driving[0]} 조종 중`;
}
/** 예행으로 대신 걷는 시뮬 이름 → 화면 이름(「Go2 X 예행」 · 팀장 12/03 19:21). 모의 실행 화면이 넣고 뺀다 */
export const NAME_AS = new Map<string, string>();
/** 머리줄 칩(App PcBar 자리): 로봇 탭에서 보는 로봇(robot)의 u11 한 줄 상태 + 내 조종권 로봇들 */
/** 머리줄 조종 칩 흐림 조건(W133): 서버 연결 끊김 · 거부, 또는 내 조종권 로봇이 모두 ONLINE 아님 */
export const chipCut = (conns: (string | null)[], link: string) => link === 'lost' || link === 'denied' || (conns.length > 0 && conns.every((c) => c !== 'ONLINE'));
/** cut = 칩의 로봇이 연결 끊김(서버 · 로봇): 조종권은 끊김에도 남으므로 글은 그대로 · 회색으로 흐림(W133 · mai 03:28 · 끊김 사실은 섬 한 곳) */
export function BarChip({ robot, me, driving, held = [], cut = false }: { robot: Robot | null; me: string; driving: string[]; held?: string[]; cut?: boolean }) {
  const f = useRobotLine(robot?.id ?? '', me), l = useLive(robot?.id ?? ''), h = l.holder ?? robot?.holder ?? null;
  // 로봇 탭에서 보는 로봇이 정지 잠금이면 그 로봇의 「조종 중」 은 빼고(섬 「정지 잠금 · 조종 시작으로 풀기」 와 어긋남 · mai 02:16 · W127) 남은 내 조종 로봇만
  const shown = (robot && l.state?.latched === true ? driving.filter((n) => n !== robot.name) : driving).map((n) => NAME_AS.get(n) ?? n);
  const held1 = (robot && l.state?.latched === true ? held.filter((n) => n !== robot.name) : held).map((n) => NAME_AS.get(n) ?? n);
  const t = barChipText({ at: robot ? f?.at ?? null : null, name: robot?.name ?? '', holder: h?.type === 'USER' && h.id !== me ? h.name || null : null, driving: shown, held: held1, isle: !!robot });   // robot = 로봇 탭(섬 있음)
  return t ? <span className={`livechip${cut ? ' cut' : ''}`} data-cut={cut || undefined} role="status" data-driving={shown.join(' ')} data-held={held1.join(' ') || undefined} data-bar-chip={robot ? (f?.at === 'remote' ? '' : f?.at ?? '') : ''}><i></i>{t}</span> : null;
}
