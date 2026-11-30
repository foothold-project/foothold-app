"""입력 장치별 끄기 (팀장 11/30 11:42): 키보드 · 조이스틱 · 모바일 폰.

조직 설정 input_keyboard_enabled · input_joystick_enabled · input_mobile_enabled (기본 켬, 총괄만 PATCH).
꺼진 장치에서 온 움직이는 cmd 는 서버가 INPUT_SOURCE_DISABLED 로 거절하고 에이전트로 보내지 않는다.
STOP · 0 입력 cmd 는 스위치와 상관없이 지난다. 장치 판정: 앱 (Bearer) 세션 = mobile,
웹 (쿠키) 세션은 cmd.source (keyboard · joystick), source 없는 웹 cmd 는 둘 다 켜져 있어야 지난다."""
import time

import pytest

from apps.contracts import models as C
from apps.server.fh_server.realtime import input_source_refusal
from .conftest import login
from .test_realtime import agent, app_token, receive, reply, rt, screen, send, take  # noqa: F401 (fixture)

P = '/api/v1/org/settings'
WEB = {'origin': 'https://testserver'}


def admin(client):
    return app_token(client, 'admin')


def patch(client, **values):
    result = client.patch(P, json=values, headers=admin(client))
    assert result.status_code == 200, result.text
    return result.json()


class Seq:
    def __init__(self):
        self.n = 0

    def __call__(self):
        self.n += 1
        return self.n


def drive(ws, rid, lease, seq, axes=(0.1, 0, 0), **extra):
    time.sleep(.06)  # stay under the 20 Hz movement budget
    return reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=seq(), axes=list(axes), **extra))


def no_cmd(ag):
    """The agent got no cmd frame (a ping or nothing at all within a short wait)."""
    with pytest.raises(BaseException):
        receive(ag, 'cmd', timeout=.3)


# 계약

def test_defaults_on_and_optional_in_responses():
    s = C.OrgSettings()
    assert (s.input_keyboard_enabled, s.input_joystick_enabled, s.input_mobile_enabled) == (True, True, True)
    assert C.OrgSettings.from_stored({}).input_mobile_enabled is True
    required = C.OrgSettings.model_json_schema(mode='serialization').get('required', [])
    assert not {'input_keyboard_enabled', 'input_joystick_enabled', 'input_mobile_enabled'} & set(required)
    with pytest.raises(Exception):
        C.OrgSettingsPatch(input_keyboard_enabled='no')
    assert C.ScreenCmd.model_validate({'t': 'cmd', 'id': 'a', 'robot': '00000000-0000-0000-0000-000000000001',
        'lease_id': '00000000-0000-0000-0000-000000000002', 'seq': 1, 'axes': [0, 0, 0]}).source is None
    with pytest.raises(Exception):
        C.ScreenCmd.model_validate({'t': 'cmd', 'id': 'a', 'robot': '00000000-0000-0000-0000-000000000001',
            'lease_id': '00000000-0000-0000-0000-000000000002', 'seq': 1, 'axes': [0, 0, 0], 'source': 'mouse'})


@pytest.mark.parametrize('client_kind,source,off,refused', [
    ('web', 'keyboard', 'keyboard', 'keyboard'),
    ('web', 'joystick', 'keyboard', None),
    ('web', 'joystick', 'joystick', 'joystick'),
    ('web', None, 'joystick', 'joystick'),       # 옛 웹 (source 없음): 웹 장치 둘 중 하나라도 꺼지면 거절
    ('web', None, 'mobile', None),
    ('web', 'mobile', 'mobile', 'mobile'),
    ('app', None, 'mobile', 'mobile'),
    ('app', 'joystick', 'mobile', 'mobile'),     # 앱 세션은 source 와 상관없이 모바일 스위치를 본다
    ('app', 'joystick', 'joystick', 'joystick'),
    ('app', None, 'keyboard', None),
])
def test_source_rule(client_kind, source, off, refused):
    settings = C.OrgSettings(**{f'input_{off}_enabled': False})
    assert input_source_refusal(client_kind, source, [0.1, 0, 0], settings) == refused
    assert input_source_refusal(client_kind, source, [0, 0, 0], settings) is None   # 0 입력은 늘 지난다


# 설정 API

def test_settings_round_trip_and_admin_only(client, seeded):
    assert client.get(P, headers=admin(client)).json()['input_keyboard_enabled'] is True
    body = patch(client, input_keyboard_enabled=False, input_mobile_enabled=False)
    assert (body['input_keyboard_enabled'], body['input_joystick_enabled'], body['input_mobile_enabled']) == (False, True, False)
    again = client.get(P, headers=admin(client)).json()
    assert (again['input_keyboard_enabled'], again['input_joystick_enabled'], again['input_mobile_enabled']) == (False, True, False)
    refused = client.patch(P, json={'input_keyboard_enabled': True}, headers=app_token(client, 'one'))
    assert refused.status_code == 403
    assert client.get(P, headers=admin(client)).json()['input_keyboard_enabled'] is False
    assert client.patch(P, json={'input_joystick_enabled': None}, headers=admin(client)).status_code in (400, 422)


# 실시간 길

def test_keyboard_off_rejects_keyboard_drive_allows_joystick_and_stop(client, seeded, rt):
    rid = seeded['robots']['mine']
    seq = Seq()
    login(client)
    with agent(client, seeded) as ag, screen(client, WEB) as ws:
        lease = take(ws, ag, rid)
        assert drive(ws, rid, lease, seq, source='keyboard')['ok']
        assert receive(ag, 'cmd')['axes'] == [0.1, 0, 0]
        patch(client, input_keyboard_enabled=False)
        deadline = time.monotonic() + 2
        while True:   # a policy snapshot read before the commit answers POLICY_STALE, never ok
            result = drive(ws, rid, lease, seq, source='keyboard')
            assert not result['ok'], result
            if result['error']['code'] != 'POLICY_STALE' or time.monotonic() > deadline:
                break
        assert result['error']['code'] == 'INPUT_SOURCE_DISABLED'
        assert result['error']['detail'] == {'status': 403, 'source': 'keyboard'}
        no_cmd(ag)
        assert not drive(ws, rid, lease, seq)['ok']                 # 옛 웹 (source 없음) 도 거절
        no_cmd(ag)
        assert drive(ws, rid, lease, seq, axes=(0, 0, 0), source='keyboard')['ok']   # 손 뗌 0 입력은 지남
        assert receive(ag, 'cmd')['axes'] == [0, 0, 0]
        assert drive(ws, rid, lease, seq, source='joystick')['ok']
        assert receive(ag, 'cmd')['axes'] == [0.1, 0, 0]
        assert reply(ws, send(ws, 'stop', rid))['ok']                # STOP 은 늘 지난다
        assert receive(ag, 'stop')['t'] == 'stop'


def test_mobile_off_rejects_phone_drive_and_stop_still_delivered(client, seeded, rt):
    rid = seeded['robots']['mine']
    seq = Seq()
    patch(client, input_mobile_enabled=False)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        result = drive(ws, rid, lease, seq)
        assert result['error']['code'] == 'INPUT_SOURCE_DISABLED' and result['error']['detail']['source'] == 'mobile'
        result = drive(ws, rid, lease, seq, source='joystick')
        assert result['error']['code'] == 'INPUT_SOURCE_DISABLED' and result['error']['detail']['source'] == 'mobile'
        no_cmd(ag)
        assert reply(ws, send(ws, 'stop', rid))['ok']
        assert receive(ag, 'stop')['t'] == 'stop'


def test_switch_back_on_reaches_the_live_connection(client, seeded, rt):
    rid = seeded['robots']['mine']
    seq = Seq()
    patch(client, input_mobile_enabled=False)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        assert drive(ws, rid, lease, seq)['error']['code'] == 'INPUT_SOURCE_DISABLED'
        patch(client, input_mobile_enabled=True)
        deadline = time.monotonic() + 2
        while True:
            result = drive(ws, rid, lease, seq)
            if result['ok'] or time.monotonic() > deadline:
                break
            assert result['error']['code'] in ('POLICY_STALE', 'INPUT_SOURCE_DISABLED'), result
        assert result['ok'], result
        assert receive(ag, 'cmd')['axes'] == [0.1, 0, 0]


def test_patch_marks_older_policy_snapshots_stale(client, seeded, rt):
    before = rt.input_settings_changed_at
    patch(client, input_joystick_enabled=False)
    assert rt.input_settings_changed_at > before
    marked = rt.input_settings_changed_at
    patch(client, battery_low_pct=25)       # 입력 칸이 없는 PATCH 는 표시를 바꾸지 않는다
    assert rt.input_settings_changed_at == marked


def test_zero_cmd_passes_while_policy_snapshot_is_stale(client, seeded, rt):
    """설정을 바꾼 직후 (정책 확인 전) 에도 손 뗌 0 입력은 지난다 (reviewer I5)."""
    rid = seeded['robots']['mine']
    seq = Seq()
    login(client)
    with agent(client, seeded) as ag, screen(client, WEB) as ws:
        lease = take(ws, ag, rid)
        patch(client, input_keyboard_enabled=True)
        rt.input_settings_changed_at = float('inf')   # 어느 정책 사진도 새 설정을 아직 못 읽은 순간을 고정
        result = drive(ws, rid, lease, seq, source='keyboard')
        assert result['error']['code'] == 'POLICY_STALE', result
        no_cmd(ag)
        assert drive(ws, rid, lease, seq, axes=(0, 0, 0), source='keyboard')['ok']
        assert receive(ag, 'cmd')['axes'] == [0, 0, 0]
