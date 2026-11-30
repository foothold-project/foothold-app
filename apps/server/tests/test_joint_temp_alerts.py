"""관절 온도 급상승 · 한 관절만 뜨거움 (설정 알림 정책 「이상 감지」 두 줄).

서버가 에이전트 state 의 robot_info.temperature.joints (SDK 순서 FR · FL · RR · RL × hip · thigh · calf) 를
로봇 연결마다 짧은 창으로 들고 본다. 시뮬 · 실기 같은 state 길."""
from types import SimpleNamespace as NS
from typing import get_args
from uuid import UUID

import pytest
from sqlalchemy import select

from apps.contracts import models as C
from apps.server.fh_server.joint_temp import JointTempWatch
from apps.server.fh_server.leases import Effect
from apps.server.fh_server.models import Event, Notification, now
from apps.server.fh_server.realtime import Peer, Realtime
from .test_api import csrf
from .test_realtime import rt, state  # noqa: F401 (fixture)

P = '/api/v1/org/settings'
POLICY = C.OrgSettings()
SPIKE = C.OrgSettings(joint_temp_outlier_alert=False)  # spike cases only: a lone hot joint is also an outlier
NAMES = list(get_args(C.Go2JointName))


def temps(base=40, **joints):
    """12 readings in SDK order; keyword = joint name without _joint (FR_calf=55)."""
    values = [base] * 12
    for key, value in joints.items():
        values[NAMES.index(key + '_joint')] = value
    return values


def codes(alerts):
    return [(code, data['joint']) for code, data in alerts]


def policy(**kw):
    return C.OrgSettings(**kw)


# 계약: 칸 · 기본값 · 범위

def test_defaults_match_the_settings_screen_rows():
    assert (POLICY.joint_temp_spike_alert, POLICY.joint_temp_spike_c, POLICY.joint_temp_spike_window_s) == (True, 10, 120)
    assert (POLICY.joint_temp_outlier_alert, POLICY.joint_temp_outlier_c) == (True, 15)


def test_joint_order_is_the_sdk_motor_order():
    assert NAMES[:3] == ['FR_hip_joint', 'FR_thigh_joint', 'FR_calf_joint']
    assert [n[:2] for n in NAMES[::3]] == ['FR', 'FL', 'RR', 'RL']


# 급상승

def test_spike_inside_the_window_alerts_with_joint_and_rise():
    w = JointTempWatch()
    assert w.observe(0, temps(), SPIKE) == []
    alerts = w.observe(119, temps(FR_calf=50), SPIKE)
    assert codes(alerts) == [('JOINT_TEMP_SPIKE', 'FR_calf_joint')]
    data = alerts[0][1]
    assert data == {'joint': 'FR_calf_joint', 'leg': 'FR', 'temperature_c': 50, 'from_c': 40, 'rise_c': 10,
                    'window_s': 120}


def test_spike_just_below_threshold_or_outside_window_is_quiet():
    w = JointTempWatch()
    w.observe(0, temps(), SPIKE)
    assert w.observe(60, temps(FR_calf=49), SPIKE) == []      # 9 °C
    w2 = JointTempWatch()
    w2.observe(0, temps(), SPIKE)
    assert w2.observe(121, temps(FR_calf=50), SPIKE) == []    # 10 °C but over 121 s


def test_spike_follows_the_stored_window_and_rise():
    w = JointTempWatch()
    w.observe(0, temps(), policy(joint_temp_spike_c=5, joint_temp_spike_window_s=30, joint_temp_outlier_alert=False))
    assert w.observe(31, temps(RL_hip=46), policy(joint_temp_spike_c=5, joint_temp_spike_window_s=30, joint_temp_outlier_alert=False)) == []
    w = JointTempWatch()
    w.observe(0, temps(), policy(joint_temp_spike_c=5, joint_temp_spike_window_s=30, joint_temp_outlier_alert=False))
    assert codes(w.observe(29, temps(RL_hip=45), policy(joint_temp_spike_c=5, joint_temp_spike_window_s=30, joint_temp_outlier_alert=False))) == [
        ('JOINT_TEMP_SPIKE', 'RL_hip_joint')]


def test_spike_alerts_once_and_rearms_after_it_clears():
    w = JointTempWatch()
    w.observe(0, temps(), SPIKE)
    assert len(w.observe(100, temps(FL_thigh=52), SPIKE)) == 1
    assert w.observe(101, temps(FL_thigh=53), SPIKE) == []    # still the same rise
    assert w.observe(110, temps(FL_thigh=54), SPIKE) == []
    # 40 °C leaves the window; 52..54 within 120 s is no longer a rise of 10: cleared.
    assert w.observe(230, temps(FL_thigh=54), SPIKE) == []
    assert w.observe(300, temps(FL_thigh=54), SPIKE) == []
    # 300 s after the first alert (the minimum interval) a new rise of 10 alerts again.
    assert codes(w.observe(400, temps(FL_thigh=64), SPIKE)) == [('JOINT_TEMP_SPIKE', 'FL_thigh_joint')]


def test_spike_skips_unreported_readings():
    w = JointTempWatch()
    w.observe(0, temps(FR_calf=None), SPIKE)
    assert w.observe(60, temps(FR_calf=60, FR_hip=None, FR_thigh=None), SPIKE) == []  # no earlier reading to rise from
    w.observe(61, temps(FR_calf=None), SPIKE)                                           # a gap does not clear or alert
    assert w.observe(62, temps(FR_calf=None), SPIKE) == []


def test_spike_disabled_is_quiet_and_alerts_when_turned_back_on():
    w = JointTempWatch()
    off = policy(joint_temp_spike_alert=False, joint_temp_outlier_alert=False)
    w.observe(0, temps(), off)
    assert w.observe(60, temps(FR_calf=55), off) == []
    assert codes(w.observe(61, temps(FR_calf=55), SPIKE)) == [('JOINT_TEMP_SPIKE', 'FR_calf_joint')]


# 한 관절만 뜨거움

def test_outlier_boundary_is_the_hotter_of_the_other_two():
    w = JointTempWatch()
    assert w.observe(0, temps(FR_hip=40, FR_thigh=45, FR_calf=59), POLICY) == []   # 14 °C over 45
    alerts = JointTempWatch().observe(0, temps(FR_hip=40, FR_thigh=45, FR_calf=60), POLICY)
    assert codes(alerts) == [('JOINT_TEMP_OUTLIER', 'FR_calf_joint')]
    assert alerts[0][1] == {'joint': 'FR_calf_joint', 'leg': 'FR', 'temperature_c': 60, 'others_c': 45, 'diff_c': 15}


def test_outlier_is_per_leg():
    # RR_calf 60 is 15 over FR legs' 45 but its own leg is 50: 10 °C, quiet.
    assert JointTempWatch().observe(0, temps(FR_thigh=45, RR_hip=50, RR_thigh=50, RR_calf=60), POLICY) == []


def test_outlier_once_rearm_disabled_and_null():
    w = JointTempWatch()
    hot, only = temps(RL_thigh=60), policy(joint_temp_spike_alert=False)  # 50 -> 60 is also a spike
    assert len(w.observe(0, hot, only)) == 1
    assert w.observe(1, hot, only) == []
    assert w.observe(2, temps(RL_thigh=50), only) == []      # 10 °C: cleared (below 15 - 2)
    assert w.observe(3, hot, only) == []                     # held again, but within 300 s of the alert
    assert w.observe(299, hot, only) == []
    assert codes(w.observe(300, hot, only)) == [('JOINT_TEMP_OUTLIER', 'RL_thigh_joint')]
    assert JointTempWatch().observe(0, hot, policy(joint_temp_outlier_alert=False)) == []
    assert JointTempWatch().observe(0, temps(RL_thigh=60, RL_hip=None), POLICY) == []     # other joint unreported
    assert JointTempWatch().observe(0, temps(RL_thigh=None), POLICY) == []
    assert JointTempWatch().observe(0, temps(RL_thigh=70), policy(joint_temp_outlier_c=31)) == []


# 경계 흔들림: 정수 °C 는 문턱에서 1 씩 오르내린다 (reviewer 09:46 의 두 꼴)

def test_outlier_wobbling_at_the_threshold_alerts_once():
    w = JointTempWatch()
    alerts = []
    for step in range(600):  # 10 Hz, 60 s: 54 · 55 by turns against 40 · 40
        alerts += w.observe(step / 10, temps(RL_calf=55 if step % 2 else 54), POLICY)
    assert codes(alerts) == [('JOINT_TEMP_OUTLIER', 'RL_calf_joint')]


def test_slow_rise_with_jitter_alerts_once_per_joint():
    w = JointTempWatch()
    alerts = []
    for step in range(1200):  # 10 Hz, 120 s: every joint rises 0.1 °C/s with ±1 °C jitter
        at = step / 10
        alerts += w.observe(at, [40 + int(at * .1) + (-1, 0, 1)[(step + i) % 3] for i in range(12)], POLICY)
    assert sorted(codes(alerts)) == sorted(('JOINT_TEMP_SPIKE', name) for name in NAMES)


def test_clear_needs_two_degrees_below_the_condition():
    only = policy(joint_temp_spike_alert=False)
    w = JointTempWatch()
    assert len(w.observe(0, temps(FR_hip=55), only)) == 1   # 15 over 40
    assert w.observe(1, temps(FR_hip=53), only) == []       # 13: not cleared
    w.observe(301, temps(FR_hip=53), only)
    assert w.observe(302, temps(FR_hip=55), only) == []     # still the first alert, interval passed or not
    w.observe(303, temps(FR_hip=52), only)                  # 12: cleared
    assert len(w.observe(304, temps(FR_hip=55), only)) == 1


def test_history_is_bounded():
    w = JointTempWatch()
    for step in range(20000):  # rising readings are the worst case for a window minimum
        w.observe(step * .01, [1 + step % 150] * 12, policy(joint_temp_spike_window_s=600))
    assert max(len(lows) for lows in w.lows) <= 150


# state 길: accept_state 가 감지를 부르고 사건을 낸다

def rig(policy_value):
    clock = NS(t=0.0)
    rid = str(UUID(int=1))
    peer = Peer(None, auth_checked=0, simulation=False)
    queued = []
    runtime = NS(agents={rid: peer}, clock=lambda: clock.t, owner_uncertain=False, runs={},
                 last_state_received={}, apply=lambda _: None, temp_policy=policy_value,
                 queue_audit=lambda effect: queued.append(effect) or True, audit=None,
                 arbiter=NS(robot=lambda _: NS(transfer=None), state=lambda *args: []))
    return runtime, peer, rid, clock, queued


def report(joints):
    info = dict(source='GO2_DDS', attitude=dict(roll=0., pitch=0.), error_code=None, fallen=False,
                fallen_source='imu_tilt_estimate',
                temperature=dict(joints=joints, battery=[None] * 4, imu=None, body=[None, None], age_s=0.1))
    return C.AgentState.model_validate(state(robot_info=info))


def test_state_reports_reach_the_watch_and_queue_one_event():
    runtime, peer, rid, clock, queued = rig(POLICY)
    assert Realtime.accept_state(runtime, rid, peer, report(temps()))
    clock.t = 30.
    peer.auth_checked = clock.t
    assert Realtime.accept_state(runtime, rid, peer, report(temps(FR_calf=51)))
    peer.auth_checked = clock.t = 31.
    assert Realtime.accept_state(runtime, rid, peer, report(temps(FR_calf=52)))
    assert [(e.target, e.robot, e.body['op'], e.body['code'], e.body['severity'], e.body['data']['joint'])
            for e in queued] == [('audit', rid, 'JOINT_TEMP_SPIKE', 'JOINT_TEMP_SPIKE', 'WARN', 'FR_calf_joint')]


def test_full_history_drops_the_alert_and_keeps_the_link():
    from apps.server.fh_server.audit import FairAuditQueue

    class Full(FairAuditQueue):
        def __init__(self):
            pass

        def admission_open(self, rid):
            return False
    runtime, peer, rid, clock, queued = rig(POLICY)
    runtime.audit = Full()
    assert Realtime.accept_state(runtime, rid, peer, report(temps(FR_calf=60)))
    assert queued == []


def test_late_patch_or_hello_read_never_replaces_a_newer_policy():
    a, b, c = policy(joint_temp_spike_c=20), policy(joint_temp_spike_c=30), policy(joint_temp_spike_c=40)
    clock = NS(t=10.)
    org = UUID(int=9)
    runtime = NS(settings=NS(org_id=org), clock=lambda: clock.t, temp_policy=None, temp_policy_update=(0, float('-inf')))
    Realtime.temp_policy_changed(runtime, org, b, 5)
    Realtime.temp_policy_changed(runtime, org, a, 4)        # an older commit published late
    assert runtime.temp_policy is b
    Realtime.temp_policy_changed(runtime, UUID(int=8), c, 6)  # another organization
    assert runtime.temp_policy is b
    Realtime.adopt_temp_policy(runtime, a, 9.)              # hello read started before the PATCH at 10
    assert runtime.temp_policy is b
    Realtime.adopt_temp_policy(runtime, None, 11.)          # read failed
    assert runtime.temp_policy is b
    Realtime.adopt_temp_policy(runtime, c, 11.)             # started after it
    assert runtime.temp_policy is c


def test_state_without_a_policy_or_temperature_queues_nothing():
    runtime, peer, rid, clock, queued = rig(None)
    Realtime.accept_state(runtime, rid, peer, report(temps()))
    peer.auth_checked = clock.t = 10.
    Realtime.accept_state(runtime, rid, peer, report(temps(FR_calf=70)))
    assert queued == []
    runtime, peer, rid, clock, queued = rig(POLICY)
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state()))
    assert queued == []


# 서버: 설정 PATCH · 사건 · 알림

@pytest.mark.parametrize('bad', [
    {'joint_temp_spike_c': 2}, {'joint_temp_spike_c': 51}, {'joint_temp_spike_c': 10.0},
    {'joint_temp_spike_window_s': 29}, {'joint_temp_spike_window_s': 601},
    {'joint_temp_outlier_c': 4}, {'joint_temp_outlier_c': 51}, {'joint_temp_outlier_c': '15'},
    {'joint_temp_spike_alert': 'yes'}, {'joint_temp_outlier_alert': 1}, {'joint_temp_spike_c': None}])
def test_out_of_range_is_400_validation(client, bad):
    admin = csrf(client, 'admin')
    response = client.patch(P, headers=admin, json=bad)
    assert response.status_code == 400, response.text
    assert response.json()['error']['code'] == 'VALIDATION'


def test_patch_round_trip_and_realtime_uses_the_new_policy(client):
    change = dict(joint_temp_spike_alert=False, joint_temp_spike_c=3, joint_temp_spike_window_s=600,
                  joint_temp_outlier_alert=False, joint_temp_outlier_c=50)
    operator = csrf(client, 'one')
    assert client.patch(P, headers=operator, json=change).status_code == 403
    admin = csrf(client, 'admin')
    result = client.patch(P, headers=admin, json=change)
    assert result.status_code == 200, result.text
    assert {k: result.json()[k] for k in change} == change
    assert {k: client.get(P).json()[k] for k in change} == change
    held = client.app.state.realtime.temp_policy
    assert {k: getattr(held, k) for k in change} == change


def test_recorded_event_is_safety_with_its_sentence_and_pages(client, seeded):
    rid = str(seeded['robots']['mine'])
    rt = client.app.state.realtime
    data = {'joint': 'FR_calf_joint', 'leg': 'FR', 'temperature_c': 50, 'from_c': 40, 'rise_c': 10, 'window_s': 120}
    spike = rt.record(Effect('audit', rid, {'op': 'JOINT_TEMP_SPIKE', 'code': 'JOINT_TEMP_SPIKE',
                                            'severity': 'WARN', 'data': data, 'at': now()}))
    assert (spike['category'], spike['severity'], spike['message_code']) == ('SAFETY', 'WARN', 'JOINT_TEMP_SPIKE')
    assert spike['message'][6:] == 'mine 오른쪽 앞다리 종아리 관절 온도가 120초 안에 10 °C 올랐습니다 · 지금 50 °C.'
    odd = {'joint': 'RL_hip_joint', 'leg': 'RL', 'temperature_c': 61, 'others_c': 45, 'diff_c': 16}
    outlier = rt.record(Effect('audit', rid, {'op': 'JOINT_TEMP_OUTLIER', 'code': 'JOINT_TEMP_OUTLIER',
                                              'severity': 'WARN', 'data': odd, 'at': now()}))
    assert outlier['message'][6:] == 'mine 왼쪽 뒷다리 엉덩이 관절만 뜨겁습니다 · 61 °C, 같은 다리 다른 관절보다 16 °C 높음.'
    with client.app.state.realtime.audit_factory() as db:
        titles = {n.title_code: n.title for n in db.scalars(select(Notification).where(
            Notification.title_code.in_(('NOTICE_JOINT_TEMP_SPIKE', 'NOTICE_JOINT_TEMP_OUTLIER'))))}
        stored = db.scalar(select(Event).where(Event.code == 'JOINT_TEMP_OUTLIER'))
    assert titles == {'NOTICE_JOINT_TEMP_SPIKE': '관절 온도 급상승', 'NOTICE_JOINT_TEMP_OUTLIER': '한 관절만 뜨거움'}
    assert stored.data['joint'] == 'RL_hip_joint' and stored.data['diff_c'] == 16


def test_agent_link_end_to_end_one_outlier_event(client, seeded, rt):
    """Real agent WebSocket: hello loads the policy, states reach the watch, one stored event and page."""
    import time
    from .test_realtime import agent, drain_audit
    hot = report(temps(FR_calf=60)).model_dump(mode='json', exclude_unset=True)
    with agent(client, seeded) as ws:
        for _ in range(3):
            ws.send_json(hot)
            time.sleep(.05)
        drain_audit(client, rt)
    with rt.audit_factory() as db:
        rows = list(db.scalars(select(Event).where(Event.code == 'JOINT_TEMP_OUTLIER')))
        pages = list(db.scalars(select(Notification).where(Notification.title_code == 'NOTICE_JOINT_TEMP_OUTLIER')))
    assert [(e.category, e.severity, e.data['joint'], e.data['diff_c']) for e in rows] == [
        ('SAFETY', 'WARN', 'FR_calf_joint', 20)]
    assert pages and all(p.event_id == rows[0].id for p in pages)
