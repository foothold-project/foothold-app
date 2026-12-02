// 로봇 탭 점검 창(시안 u4_4)의 「상세」(팀장 12/02 16:38 B2): 점검 줄에 없는 값만, 사람이 읽는 말을 앞에 · 숫자는 작게.
// 자세 · 위치 · 배터리 · 관절 온도 · 장치 · 최근 사건. 시뮬 · 데모 · 실제 같은 줄(데모 = 실제 · 「시뮬 배터리」 같은 장치 이름을 줄로 쓰지 않음).
// 서버 · 로봇 · 잠금 연결 칩(점검 줄 · 위 섬과 같은 정보) · 「현장 Wi-Fi로 옮기기」(로봇 설정 「연결」 로) 는 뺌.
// 고를 때 GET /robots/{id} · 구독 로봇의 장치 · 위치는 실시간 state 가 덮는다. 남의 로봇(요약)은 「확인 안 됨」, 값이 없으면 없다고 쓴다.
import { useEffect, useState, type ReactNode } from 'react';
import type { RobotSummary } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import { batPct, toRobot, type Robot } from '../../fake';
import { rt, useRt, withLive } from '../../rt';
import { PhoneRelay, useRelayExpiry } from '../../phoneRelay';
import { pickInfo, sdeg } from '../../go2status';
import { RecentEvents } from '../history';
import { hotJoint } from '../readycheck';
import { floorName, floorsOf, useTree } from '../mapbase';
import { Chip, DEVICE, KIND, SHOWN, attn, codeText, type Ctx } from '../../screens';

const SENSOR = new Set(['CAMERA_RGB', 'CAMERA_DEPTH', 'LIDAR']);
const POSE: Record<string, string> = { STANDING: '서 있음', SITTING: '앉아 있음', LYING: '엎드림', TRANSITIONING: '자세 바꾸는 중' };
const STREAM: [string, string][] = [['cam_fps', '앞 카메라'], ['lidar_hz', '라이다'], ['depth_fps', '깊이'], ['imu_hz', 'IMU']];
/** 한 줄: 이름 | 값 + 작은 글 */
const kv = (k: string, value: ReactNode, small?: ReactNode, attrs: Record<string, unknown> = {}) =>
  <div className="kv" key={k} data-line={k} {...attrs}><span>{k}</span><span className="v">{value}{small ? <small>{small}</small> : null}</span></div>;

export function Detail({ c, r: r0 }: { c: Ctx; r: Robot }) {
  useRt();
  const [got, setGot] = useState<RobotSummary | null>(null), [err, setErr] = useState('');
  useEffect(() => {
    api.robot(r0.id, c.cancel).then(setGot, (e: ApiFail) => {
      if (e.code === 'CANCELED') return;
      if (e.status !== 404) return setErr(`상세를 받지 못했습니다. ${e.message}`);
      setErr('이 로봇을 찾을 수 없습니다. 지워졌을 수 있어 목록을 다시 받습니다.');
      c.refresh();
    });
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const tree = useTree(c.cancel);
  const r = got ? withLive(toRobot(got)) : r0, hidden = r.unknown === 'summary';
  useRelayExpiry(r.phoneRelay, r.phoneRelayAt);
  const l = rt.get(r.id), s = r.unknown ? null : l.state, live = r.online && !r.unknown;
  const loc = s ? s.location : r.location ?? null, devices = s ? s.devices : r.devices ?? [];
  const broken = hidden ? [] : devices.filter((v) => v.state !== 'OK'), note = hidden ? '' : attn(r0, SHOWN);
  // 자세: 서버 posture 낱말을 앞에, 기울기는 작게. 넘어짐은 서버 fallen 값만(화면에서 각도로 판단하지 않음)
  const info = pickInfo(r.sim && r.robotInfo ? { ...r, sim: false } : r), v = info?.v ?? null;
  const word = live ? POSE[s?.posture?.state ?? ''] : undefined;
  const tilt = v ? [`roll ${sdeg(v.roll) ?? '모름'} · pitch ${sdeg(v.pitch) ?? '모름'}`, v.code != null && v.code !== 0 ? `상태 번호 ${v.code}` : '', info?.via ?? ''].filter(Boolean).join(' · ') : '';
  const fallen = v?.fallen ? <Chip tone="warn" text="넘어짐 의심" /> : null;
  const p = floorsOf(tree.tree).find((x) => x.floor.id === loc?.floor_id), place = p ? `${p.building.name} ${floorName(p.floor.name)}` : '';
  const xy = loc && loc.x != null && loc.y != null ? `x ${loc.x.toFixed(1)} · y ${loc.y.toFixed(1)} m` : '';
  const ml = live ? (s?.battery as { minutes_left?: unknown } | null | undefined)?.minutes_left : null, left = typeof ml === 'number' && Number.isInteger(ml) && ml >= 0 ? ml : null;
  const hot = hotJoint(r), hm = /^최고 관절 온도 (.+?)(?: \((.+)\))?$/.exec(hot);
  const sensors = devices.filter((x) => SENSOR.has(x.kind)), m = live ? s?.metrics as Record<string, number | null | undefined> | null | undefined : null;
  const streams = STREAM.filter(([k]) => { const x = m?.[k]; return typeof x === 'number' && Number.isFinite(x) && x > 0; }).map(([, n]) => n);
  const sBad = sensors.filter((x) => x.state !== 'OK');
  return <section aria-label="로봇 상세" data-u4-detail>
    {broken.length > 0 && <p className="fh-msg" role="status" data-detail-alert>장치 문제: {broken.map((x) => `${x.label} ${(DEVICE[x.state] ?? DEVICE.ERROR).text}`).join(', ')}</p>}
    {note && kv('주의', note)}
    {kv('자세', hidden ? '확인 안 됨' : <>{word ?? (v ? '자세 낱말 없음' : info?.why ?? '모름')}{fallen}</>, tilt, { 'data-robot-info': v ? (info?.via ? 'phone' : 'direct') : 'none' })}
    {kv('위치', hidden ? '확인 안 됨' : !loc ? '위치 없음' : place || '지도 모름', loc && !hidden ? xy : '')}
    {kv('배터리', hidden ? '확인 안 됨' : live && r.battery != null ? `${batPct(r.battery)} %` : '지금 값 없음', left != null ? `약 ${left} 분` : '')}
    {kv('관절 온도', hidden ? '확인 안 됨' : !live || !hm || hm[1].startsWith('서버') ? '지금 값 없음' : `최고 ${hm[1]}`, live && hm?.[2] ? hm[2] : '')}
    {kv('장치', hidden ? '확인 안 됨' : sensors.length ? sensors.map((x) => x.label).join(' · ') : streams.length ? streams.join(' · ') : '장치 정보 없음',
      hidden ? '' : sensors.length ? (sBad.length ? sBad.map((x) => `${x.label} ${(DEVICE[x.state] ?? DEVICE.ERROR).text}`).join(' · ') : `${sensors.length}개 다 정상`) : streams.length ? '받는 중' : '')}
    {/* 문제 · 상태 코드가 있는 장치는 낱낱이(종류 · 상태 · 코드) · 다 정상이면 위 한 줄만 */}
    {!hidden && devices.filter((x) => x.state !== 'OK' || (x.status_code && x.status_code.level !== 'OK')).map((x) => <div className="kv" key={x.key} data-device={x.key}><span />
      <span className="v">{x.label}<small>{KIND[x.kind] ?? KIND.OTHER} · <Chip {...(DEVICE[x.state] ?? DEVICE.ERROR)} />{codeText(x)}</small></span></div>)}
    {!hidden && r.phoneRelay && <div className="kv" data-line="폰 경유"><span>폰 경유</span><span className="v"><PhoneRelay key={r.id} report={r.phoneRelay} receivedAt={r.phoneRelayAt} compact /></span></div>}
    {(c.user.role === 'ORG_ADMIN' || r0.owner === c.user.id) && <div className="u4-events"><RecentEvents robot={r.id} cancel={c.cancel} open code merge /></div>}{/* 같은 사건이 잇달면 한 줄 · 횟수(B2) */}
    {err && <p className="fh-msg" role="alert">{err}</p>}
  </section>;
}
