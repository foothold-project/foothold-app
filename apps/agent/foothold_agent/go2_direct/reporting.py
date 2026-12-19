"""Optional registered-server telemetry; no second Core or cloud motion port."""
from collections import deque
from copy import deepcopy
import json
import math
from pathlib import Path
import time

from foothold_agent.go2_readonly.state import STALE_S as REPLAY_STALE_S
from foothold_agent.link.client import Client
from foothold_agent.link.session import Effects
from foothold_agent.link.telemetry import STALE_S, number
from foothold_agent.phone.observer import Observer, DiscardSink
from foothold_agent.phone.tickets import json_object


def fresh(snapshot, topic, *, max_age_s=STALE_S):
    value = snapshot.get('sources', {}).get(topic, {})
    age = value.get('age_s')
    return value.get('fresh') is True and number(age) and 0 <= age <= max_age_s


# START C++ 실행기 --mode auto 가 1 초마다 바꿔 쓰는 지도 켬/끔 상태 (live 일 때만 · 순정 복귀 때 지움).
START_MAP = Path('/tmp/foothold-start-map.json')
START_MAP_STALE_S = 3.0


def start_map(path=START_MAP, wall=time.time):
    """StartMapState 꼴 (보고만) 또는 None. 오래됐거나 (3 초) 꼴이 틀리면 버린다."""
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None
    if (not isinstance(data, dict) or not number(data.get('wall')) or not 0 <= wall() - data['wall'] <= START_MAP_STALE_S
            or data.get('policy_map') not in ('on', 'off') or data.get('depth_link') not in ('usb3', 'usb2', 'none')
            or type(data.get('map_hold')) is not bool):
        return None
    gap = data.get('depth_gap_s')
    return dict(policy_map=data['policy_map'], depth_link=data['depth_link'],
                depth_gap_s=round(gap, 3) if number(gap) and 0 <= gap <= 86400 else None, map_hold=data['map_hold'])


def project(snapshot, now):
    """Display fields only; no invented pose, clock or safety feedback."""
    low, sport = fresh(snapshot, 'lowstate'), fresh(snapshot, 'sportmodestate')
    pose = snapshot.get('attitude', {})
    angles = {k: (pose.get(k) if low and number(pose.get(k))
                  and -math.pi <= pose[k] <= math.pi else None) for k in ('roll', 'pitch')}
    error = snapshot.get('error_code')
    fallen = snapshot.get('fallen')
    info = dict(source='GO2_DDS', attitude=angles,
                error_code=error if sport and type(error) is int and 0 <= error <= 0xFFFFFFFF else None,
                fallen=fallen if low and all(v is not None for v in angles.values()) and type(fallen) is bool else None,
                fallen_source='imu_tilt_estimate')
    # Reuse the read-only snapshot's 2 s display lifetime, independently of
    # motion feedback and the shorter battery/speed reporting lifetime.
    info.update({field: deepcopy(snapshot[field]) for field, topic in (
        ('joints', 'lowstate'), ('quaternion', 'lowstate'), ('position', 'sportmodestate'),
        ('temperature', 'lowstate'))
        if snapshot.get(field) is not None and fresh(snapshot, topic, max_age_s=REPLAY_STALE_S)})
    result = dict(speed=None, battery={'soc': None},
                  robot_info=info,
                  pose=dict.fromkeys(('floor_id', 'map_version_id', 'x', 'y', 'yaw', 'confidence')))
    if fresh(snapshot, 'lowstate'):
        battery = snapshot.get('battery', {})
        if number(battery.get('soc')) and 0 <= battery['soc'] <= 100:
            result['battery']['soc'] = battery['soc']
        if number(battery.get('voltage')) and battery['voltage'] >= 0:
            result['battery']['voltage'] = battery['voltage']
    speed = snapshot.get('speed_sample')
    if (fresh(snapshot, 'sportmodestate') and isinstance(speed, dict) and
            number(speed.get('received')) and 0 <= now-speed['received'] <= STALE_S and
            number(speed.get('speed')) and speed['speed'] >= 0):
        result['speed'] = speed['speed']
    if (mapped := start_map()) is not None:
        result['policy_map'] = mapped
    # 본체 상태 (lowstate) 를 마지막으로 받은 뒤 지난 초 (보고만). 한 번도 못 받았으면 넣지 않는다.
    # 서버 연결은 살아 있는데 배터리 · 온도 칸이 빌 때 화면이 「본체 상태 없음 N 초」 를 보이는 근거.
    age = snapshot.get('sources', {}).get('lowstate', {}).get('age_s')
    if number(age) and age >= 0:
        result['body_age_s'] = round(min(age, BODY_AGE_MAX_S), 1)
    return result


BODY_AGE_MAX_S = 86400.


def devices(snapshot, now):
    low, sport = fresh(snapshot, 'lowstate'), fresh(snapshot, 'sportmodestate')
    pose = snapshot.get('attitude', {})
    tilt_known = all(number(pose.get(k)) for k in ('roll', 'pitch'))
    error = snapshot.get('error_code')
    code = snapshot.get('status_code')
    result = [dict(key='go2-battery', kind='BATTERY', label='기체 배터리',
                 state='OK' if low and number(snapshot.get('battery', {}).get('soc')) else 'MISSING'),
            dict(key='go2-imu', kind='OTHER', label='기체 자세 센서',
                 state='MISSING' if not low or not tilt_known else
                       'ERROR' if snapshot.get('fallen') is True else 'OK'),
            dict(key='go2-sport', kind='OTHER', label='기체 기본 보행 상태',
                 state='MISSING' if not sport or not number(error) else
                       'OK' if error == 0 or (code and code['level'] == 'ACCEPTED') else 'ERROR')]
    if sport and number(error) and code:
        result[-1]['status_code'] = deepcopy(code)
    for device, topic in zip(result, ('lowstate', 'lowstate', 'sportmodestate')):
        age = snapshot.get('sources', {}).get(topic, {}).get('age_s')
        device['received_monotonic_s'] = now-age if number(age) and age >= 0 else float('-inf')
    return result


class ReadOnlyObserver(Observer):
    """The cloud may maintain liveness, revoke credentials and send a person's STOP; never motion."""
    def __init__(self, hub, feedback):
        super().__init__(hub)
        self.feedback = feedback
        self.voice_reply_routing = False
        self.voice_reply_output = 'body'
        self.voice_replies = deque(maxlen=4)

    def connect(self):
        effects = super().connect()
        if self.voice_reply_routing:
            effects.messages[0]['voice_reply_routing'] = True
        return effects

    def queue_voice_reply(self, cue):
        if self.connected and self.voice_reply_output == 'app':
            self.voice_replies.append({'t': 'voice.reply', 'cue': cue})

    def tick(self):
        effects = super().tick()
        replies = tuple(self.voice_replies) if self.connected else ()
        self.voice_replies.clear()
        return Effects(effects.motion, (*effects.messages, *replies))

    def disconnect(self):
        self.voice_replies.clear()
        return super().disconnect()

    shutdown = disconnect

    def _state(self):
        return {**super()._state(), **project(self.feedback.telemetry(), self.now())}

    def receive(self, raw):
        try:
            frame = json_object(raw) if isinstance(raw, (str, bytes)) else raw
        except (ValueError, TypeError, UnicodeError, RecursionError):
            return self.tick()
        if (isinstance(frame, dict) and frame.get('t') == 'voice.routing'
                and self.voice_reply_routing and frame.get('output') in ('body', 'app')):
            self.voice_reply_output = frame['output']
            self.voice_replies.clear()
            return self.tick()
        if isinstance(frame, dict) and frame.get('t') == 'slam' and getattr(self, 'mapping', None) is not None:
            self.mapping.command(frame)
            return Effects((), self.tick().messages)
        if isinstance(frame, dict) and (frame.get('t') in ('ping', 'phone.revoke', 'voice.settings', 'voice.wake', 'run.start', 'run.control')
                                        or (frame.get('t') == 'stop' and frame.get('cause') == 'user_stop')):
            # run.* only to report the physical run gate (FORBIDDEN) back; no lease/unlock bridge here.
            # A person's app/web STOP (mai 11/29 19:34) takes the Hub's own STOP path: latch, never motion.
            return super().receive(frame)
        return self.tick()  # includes housekeeping STOP, lease, cmd, unlock, reset


class Reporting:
    def __init__(self, hub, feedback, settings):
        self.hub, self.feedback = hub, feedback
        self.observer = ReadOnlyObserver(hub, feedback)
        hub.session.identity['robot_model'] = 'unitree_go2'
        self.update()
        self.client = Client(self.observer, DiscardSink(), settings)
        hub.record = self.observer.retain

    def update(self):
        # Updated on the same loop as Hub; unknown/stale values remain MISSING.
        self.observer.update_devices(deepcopy(devices(self.feedback.telemetry(), self.observer.now())))

    async def run(self):
        await self.client.run()
