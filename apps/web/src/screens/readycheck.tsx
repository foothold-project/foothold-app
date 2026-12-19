// 순서 점검(u2_4 · L66) · 「조종 준비」 칸 안 접힌 「자세히 점검」: 에이전트 Wi-Fi → 서버 → 에이전트 → 걷기 정책 → 몸통 → 센서 → 배터리 · 관절을 차례로 한 표에.
// 보기 전용이다. 단계마다 «확인됨 · 막힘(까닭) · 서버에 값 없음» 셋 중 하나만 쓰고, 조종을 허락하는 듯한 말은 쓰지 않는다(조종 가부는 조종 화면 판정이 정함).
// 로봇 쪽 컴퓨터 프로그램은 다른 화면(근처 로봇 · 시뮬 · 실행) 처럼 «에이전트» 로 부른다.
// 계약에 없는 값(에이전트 쪽 Wi-Fi 이름 · 걷기 정책)은 «서버에 값 없음» 으로 두고 짓지 않는다. 로봇이 끊기면 마지막 값으로 «확인됨» 하지 않는다.
// «다시 점검» 은 받는 값을 다시 받기만 한다(로봇 목록 다시 받기 · 로봇에 명령 없음).
import { useState } from 'react';
import { batPct } from '../fake';
import type { Robot } from '../fake';
import type { Device } from '../../../contracts/ts';
import { pickInfo } from '../go2status';
import { JOINTS, jointName } from '../go2model';
import { TEMP_STALE_S } from '../go2model';
import './readycheck.css';

type State = 'ok' | 'blocked' | 'none';
type Step = { key: string; name: string; state: State; why: string };
const STATE: Record<State, [string, string]> = { ok: ['✓', '확인됨'], blocked: ['!', '막힘'], none: ['·', '받기 전'] };
const SENSORS = new Set(['CAMERA_RGB', 'CAMERA_DEPTH', 'LIDAR']);
/** 화면이 만드는 시뮬 센서(에이전트 장치 키 sim-* 의 카메라 · 깊이) */
export const SCREEN_MADE = (d: { key?: string | null; kind: string }) => !!d.key?.startsWith('sim-') && d.kind !== 'LIDAR';
const NOW_NONE = '로봇이 연결되어 있지 않아 지금 값이 없습니다.';

/** 최고 관절 온도 한 마디(u4_4 가): 값 · 어느 관절만. 문턱이 정해지지 않아(#389 잠정) 단계 상태 · 색은 바꾸지 않는다.
 *  12 개가 아니거나 · 값이 없거나 · 3 초 넘게 오래된 값(pcdrive TEMP_STALE_S)은 지금 값이 아니라 «서버에 값 없음» */
export function hotJoint(r: Robot): string {
  const t = r.robotInfo?.temperature, j = Array.isArray(t?.joints) && t.joints.length === 12 && t.age_s <= TEMP_STALE_S ? t.joints : [];
  const hi = j.reduce<number>((b, v, i) => (typeof v === 'number' && Number.isFinite(v) && (b < 0 || v > (j[b] as number)) ? i : b), -1);
  return `최고 관절 온도 ${hi < 0 ? STATE.none[1] : `${Math.round(j[hi] as number)} °C (${jointName(JOINTS[hi])})`}`;
}

/** 단계 판정. server = 이 화면과 관제 서버 연결 */
export function checks(r: Robot, server: boolean): Step[] {
  const live = r.online && !r.unknown;   // 지금 값인지(끊김 · 요약만 · 대기면 마지막 값을 쓰지 않음)
  const agent: [State, string] = r.unknown ? ['none', r.unknown === 'summary' ? '남의 로봇은 서버가 요약만 보냅니다.' : r.unknown === 'wait' ? '서버에서 이 로봇의 첫 상태를 기다리는 중입니다.' : '서버와 끊겨 로봇 상태를 모릅니다.']
    : r.online ? ['ok', '로봇 상태를 받고 있습니다.'] : ['blocked', r.status ? '에이전트와 연결이 끊겼습니다.' : '에이전트가 아직 연결된 적이 없습니다.'];
  const v = live ? pickInfo(r)?.v ?? null : null;
  const body: [State, string] = !live ? ['none', NOW_NONE] : v?.fallen ? ['blocked', '넘어짐 의심 (기울기로 추정한 값)'] : v?.fallen === false ? ['ok', '넘어지지 않음 (기울기로 추정한 값)'] : ['none', '자세 값을 받지 못했습니다.'];
  // 시뮬 앞 카메라 · 깊이(sim-camera …)는 PC · 폰 화면이 현장 3D 에서 직접 그리는 센서(metrics.tsx own · 12/03 04:14). 시뮬 에이전트가 알리는 MISSING 은 막힘이 아님(mai 15:23 · 폰 「시뮬 앞 카메라 없음」 vs PC 14 fps)
  const dev = (r.devices ?? []).filter((d) => SENSORS.has(d.kind) && !SCREEN_MADE(d)), bad = dev.find((d) => d.state !== 'OK');
  const sensors: [State, string] = !live ? ['none', NOW_NONE] : !dev.length ? ['none', '카메라 · 라이다 목록을 받지 못했습니다.']
    : bad ? ['blocked', `${bad.label} ${bad.state === 'MISSING' ? '없음' : '오류'}`] : ['ok', dev.map((d) => d.label).join(' · ')];
  const bat = live && r.battery != null, joints = live && !!r.robotInfo?.joints;
  const power: [State, string] = !live ? ['none', NOW_NONE] : [bat && joints ? 'ok' : 'none', `${bat ? `배터리 ${batPct(r.battery!)} %` : '배터리 받기 전'} · ${joints ? '관절 값 받음' : '관절 받기 전'} · ${hotJoint(r)}`];
  return ([
    ['wifi', '에이전트 Wi-Fi', ['none', '에이전트가 붙은 Wi-Fi 이름은 서버가 아직 보내지 않습니다.']],
    ['server', '서버', server ? ['ok', '이 화면이 관제 서버와 연결되어 있습니다.'] : ['blocked', '이 화면이 관제 서버와 연결되어 있지 않습니다.']],
    ['agent', '에이전트', agent],
    ['policy', '걷기 정책', ['none', '걷기 정책 상태는 서버가 아직 보내지 않습니다.']],
    ['body', '몸통', body],
    ['sensors', '센서', sensors],
    ['power', '배터리 · 관절', power],
  ] as [string, string, [State, string]][]).map(([key, name, [state, why]]) => ({ key, name, state, why }));
}

/** 「조종 준비」 칸 맨 아래 접힌 「자세히 점검 (7 단계)」. 접힌 동안은 첫 막힘 한 줄만(없으면 아무것도), 펼치면 일곱 단계 + 다시 점검 */
export function ReadyCheck({ r, server, again }: { r: Robot; server: boolean; again: () => void }) {
  const [open, setOpen] = useState(false), list = checks(r, server), first = list.find((s) => s.state === 'blocked');
  return <div className="ck-box">
    {!open && first && <p className="fh-msg" role="status" data-check-head>{first.name} 막힘 · {first.why}</p>}
    <details className="fh-fold ck-fold" data-readycheck onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>자세히 점검 (7 단계)</summary>
      <ol className="ck-steps">{list.map((s) => <li key={s.key} className="ck-step" data-check={s.key} data-state={s.state} data-first={s === first || undefined}>
        <span className="ck-mark" data-check-mark aria-hidden="true">{STATE[s.state][0]}</span>
        <span className="ck-name">{s.name}</span>
        <span className="ck-state" data-check-state>{STATE[s.state][1]}</span>
        <span className="lbl ck-why" data-check-why>{s.why}</span>
      </li>)}</ol>
      <div className="fh-row ck-foot"><p className="lv-note fh-grow">보기 전용입니다. 조종 가부는 조종 화면이 정합니다. 다시 점검은 서버 값을 다시 받기만 합니다.</p>
        <button type="button" className="btn" onClick={again}>다시 점검</button></div>
    </details>
  </div>;
}

/** 로봇 탭 「순서 점검」 한 줄(팀장 12/02 16:38 B2 가): 앞 줄이 뒤 줄의 조건이 되는 차례로 위에서부터 잰다.
 *  ok = 통과 · blocked = 막힘(여기서 멈추고 그 아래에 까닭 · 할 일) · none = 서버가 값을 보내지 않음(회색 · 멈추지 않음) · skip = 이 종류는 재지 않음(시뮬 Wi-Fi · 회색) */
export type SeqState = 'ok' | 'blocked' | 'none' | 'skip';
export type SeqLine = { key: string; name: string; state: SeqState; value: string; /** 막혔을 때 그 줄 아래 한 줄(까닭 · 할 일) */ fix?: string; /** 줄 이름 아래 작은 글(점검 v2 「연결」 줄의 foothold-robot 값) */ sub?: string; /** 마우스를 올리면 보일 긴 글 */ why: string };
/** 점검이 읽는 실시간 값(rt state 의 일부 · 계약 LiveMetrics · gait · posture) */
export type SeqLive = { metrics?: { link?: string | null; gait_mode?: string | null; policy_hz?: number | null; rtt_ms?: number | null; cam_fps?: number | null; lidar_hz?: number | null; depth_fps?: number | null; imu_hz?: number | null } | null;
  latency_ms?: number | null; gait?: { gait?: string | null } | null; posture?: { state?: string | null } | null; devices?: Device[] | null } | null | undefined;
/** 장치 오류 = 상태 ERROR 또는 상태 코드 등급 ERROR(ACCEPTED 는 서버가 허용한 코드라 오류 아님). 화면이 만드는 시뮬 센서는 뺌 */
export const deviceFault = (list: Device[] | null | undefined): Device | undefined => (list ?? []).find((d) => !SCREEN_MADE(d) && (d.state === 'ERROR' || d.status_code?.level === 'ERROR'));
export const SEQ_NAME: Record<string, string> = { server: '서버', agent: 'foothold-robot', wifi: 'Wi-Fi', policy: '걷기 정책', body: '몸통', sensors: '센서', power: '배터리 · 관절' };
export const SEQ_ORDER = ['server', 'agent', 'wifi', 'policy', 'body', 'sensors', 'power'] as const;
export const SEQ_NO_VALUE = '받기 전', SEQ_SIM_WIFI = '시뮬 로봇은 재지 않음';
/** Wi-Fi 신호(서버 RobotSummary.wifi_signal) 사람 말 */
export const WIFI_SIGNAL: Record<'GOOD' | 'FAIR' | 'WEAK', string> = { GOOD: '신호 좋음', FAIR: '신호 보통', WEAK: '신호 약함' };
/** 망 이름을 아직 못 받은 연결된 로봇: 점검 · 로봇 설정이 같은 말(PUBLIC-GAP A3 · 설정 「연결됨 · 망 이름 확인 중」) */
export const WIFI_CONNECTED = '연결됨', WIFI_NAME_WAIT = '망 이름 확인 중';
/** 기체번호 보이는 꼴: 에이전트가 Go2 DDS 값 두 개를 그대로 이은 날 숫자(「4294934045-1969288585」 · 0-0)는 읽을 수 없어 null(화면은 「확인 중」) */
export const serialReadable = (x: string | null | undefined): string | null => (!x || /^\d+-\d+$/.test(x) ? null : x);
const GAIT_NAME: Record<string, string> = { classic: 'Classic', sport: 'Sports', start: 'START', ame2: 'AME-2' };
const LINK_NAME: Record<string, string> = { wifi: 'Wi-Fi 연결', lte: 'LTE 연결', wired: '유선 연결', ethernet: '유선 연결' };
const POSE_NAME: Record<string, string> = { STANDING: '서 있음', SITTING: '앉아 있음', LYING: '엎드림', TRANSITIONING: '자세 바꾸는 중' };
const STREAM_NAME: [keyof NonNullable<NonNullable<SeqLive>['metrics']>, string][] = [['cam_fps', '앞 카메라'], ['lidar_hz', '라이다'], ['depth_fps', '깊이'], ['imu_hz', 'IMU']];

/** 일곱 줄 판정(보기 전용 · 조종 가부를 말하지 않음). sim = 순수 시뮬 꼴(데모는 실제와 같은 꼴 · 팀장 B2 「데모 = 실제」) */
/** serverMs = 이 화면 ↔ 관제 서버 왕복(rt.link().latencyMs · 실시간 ping). 로봇 에이전트 왕복(metrics.rtt_ms · latency_ms)은 서버 줄에 쓰지 않음(Codex 12/08 막음) */
export function seqLines(r: Robot, server: boolean, s: SeqLive, sim: boolean, serverMs?: number | null): SeqLine[] {
  const live = r.online && !r.unknown, m = live && s?.metrics ? s.metrics : null;
  // 실시간 프레임 장치가 있으면 목록 응답보다 그것을 읽음(점검 아래 행 「장치」 와 같은 값 · Codex 19:42 2 차: 목록 빈 채 실시간 ERROR 인데 「모두 통과」)
  const devs = live && s?.devices ? s.devices : r.devices ?? [], fault = live ? deviceFault(devs) : undefined;
  const base = Object.fromEntries(checks(devs === r.devices ? r : { ...r, devices: devs }, server).map((x) => [x.key, x]));
  const line = (key: string, state: SeqState, value: string, why: string, fix?: string): SeqLine => ({ key, name: SEQ_NAME[key], state, value, why, ...(fix && { fix }) });
  const out: SeqLine[] = [];
  // 응답 시간 = 서버 줄(시안 B2 m1 「서버 · 응답 41 ms」 · 팀장 12/08 13:12) · 아직 못 쟀으면 「연결됨」
  out.push(server ? line('server', 'ok', serverMs != null && Number.isFinite(serverMs) ? `응답 ${Math.round(serverMs)} ms` : '연결됨', base.server.why)
    : line('server', 'blocked', '끊김', base.server.why, '이 화면이 관제 서버와 끊겼습니다. 이 컴퓨터의 네트워크를 확인한 뒤 점검 하기를 누르세요.'));
  const ag = base.agent, on = ag.state === 'ok';
  // 판 = 로봇 설정 「로봇 프로그램」 줄과 같은 값(RobotSummary.agent_version · 시안 B2 m1 「켜짐 · 판 1.4」)
  out.push(on ? line('agent', 'ok', [sim ? '시뮬 서버 · 켜짐' : '켜짐', r.agentVersion ? `판 ${r.agentVersion}` : ''].filter(Boolean).join(' · '), ag.why)
    : line('agent', 'blocked', r.unknown === 'wait' ? '상태 기다리는 중' : r.unknown ? '상태 모름' : r.status ? '응답 없음' : '연결 전', ag.why,
      r.unknown === 'wait' ? '서버가 이 로봇의 첫 상태를 기다리는 중입니다. 잠시 뒤 점검 하기를 누르세요.'
      : sim ? '시뮬 로봇이 서버에 붙지 않았습니다. 설정의 시뮬 서버 상태를 확인한 뒤 점검 하기를 누르세요.'
      : '로봇 쪽 프로그램이 서버에 붙지 않았습니다. 로봇 전원과 현장 Wi-Fi 를 확인한 뒤 점검 하기를 누르세요.'));
  const link = m?.link ? LINK_NAME[m.link.toLowerCase()] ?? m.link : null;
  // 망 이름 = 서버 last_ssid(실기 · 데모 · 시안 B2 m1 「FACTORY-5G · 신호 좋음」). 없으면 연결 방식, 그것도 없으면 로봇 설정과 같은 말
  const ssid = r.lastSsid ?? null, signal = r.wifiSignal ? WIFI_SIGNAL[r.wifiSignal] : '';
  out.push(sim ? line('wifi', 'skip', SEQ_SIM_WIFI, '시뮬 로봇은 망을 거치지 않고 시뮬 서버에서 붙습니다.')
    : ssid && live ? line('wifi', 'ok', [ssid, signal].filter(Boolean).join(' · '), `로봇이 붙은 망: ${ssid}`)
    : link ? line('wifi', 'ok', link, `로봇이 알린 연결 방식: ${link}`)
    : line('wifi', 'none', live ? `${WIFI_CONNECTED} · ${WIFI_NAME_WAIT}` : SEQ_NO_VALUE, base.wifi.why));
  const g = live ? m?.gait_mode ?? s?.gait?.gait ?? null : null, hz = m?.policy_hz;
  out.push(g ? line('policy', 'ok', `${GAIT_NAME[g] ?? g} 실행 중${hz != null && Number.isFinite(hz) ? ` · ${Math.round(hz)} Hz` : ''}`, '로봇이 알린 지금 걷기 모드')
    : line('policy', 'none', SEQ_NO_VALUE, base.policy.why));
  const b = base.body, pose = live ? POSE_NAME[s?.posture?.state ?? ''] : undefined;
  out.push(b.state === 'blocked' ? line('body', 'blocked', '넘어짐 의심', b.why, '로봇이 넘어진 것 같습니다. 주변을 확인하고 조종 탭에서 일어서기를 한 뒤 점검 하기를 누르세요.')
    : b.state === 'ok' ? line('body', 'ok', pose ?? '넘어지지 않음', b.why)
    : pose ? line('body', 'ok', pose, '로봇이 알린 자세') : line('body', 'none', live ? '자세 받기 전' : SEQ_NO_VALUE, b.why));
  const sn = base.sensors, streams = STREAM_NAME.filter(([k]) => { const v = m?.[k]; return typeof v === 'number' && Number.isFinite(v) && v > 0; }).map(([, n]) => n);
  out.push(sn.state === 'blocked' ? line('sensors', 'blocked', sn.why, sn.why, `${sn.why.replace(/ (없음|오류)$/, '')} 연결을 확인한 뒤 점검 하기를 누르세요.`)
    : fault ? line('sensors', 'blocked', `${fault.label} 오류`, `${fault.label} 오류`, `${fault.label} 연결을 확인한 뒤 점검 하기를 누르세요.`)
    : sn.state === 'ok' ? line('sensors', 'ok', sn.why, sn.why)
    : streams.length ? line('sensors', 'ok', `${streams.join(' · ')} 받는 중`, '로봇이 보내는 센서 흐름') : line('sensors', 'none', live ? '목록 받기 전' : SEQ_NO_VALUE, sn.why));
  const p = base.power, bat = live && r.battery != null ? `${batPct(r.battery)} %` : null, hot = hotJoint(r).replace(/ \(.*\)$/, '').replace(`최고 관절 온도 ${STATE.none[1]}`, '관절 온도 받기 전');
  out.push(!live ? line('power', 'none', SEQ_NO_VALUE, p.why) : line('power', bat ? 'ok' : 'none', `${bat ?? '배터리 받기 전'} · ${hot}`, p.why));
  return out;
}
