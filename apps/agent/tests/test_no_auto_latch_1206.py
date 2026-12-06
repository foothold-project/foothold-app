"""팀장 12/06 04:29 「조종도 정지 잠금 이런거 절대 문에 안되게」 · 12/04 02:42 규칙을 지금 판에 다시 건다.

잠금은 사람 STOP (앱 STOP · 음성 「STOP」 · 폰) 만. 풀기는 「조종 시작」. 손 리모컨은 늘 이긴다.
그 밖의 원인 (켜질 때 · 끊김 · 서버 재시작 · 서버 회수 · 권한 늦음 · 실행기 잠김) 은 안에서만 0 으로 서고,
원인이 풀려 조종권이 확인되면 사람 손 없이 같은 풀기 관문으로 스스로 풀린다. 화면 · 서버에는 잠금으로 알리지 않는다.

04:04 공개 그림 증상: 8830 재시작 뒤 Go2 X 가 「정지 잠금 · 기동 잠금」 으로 붙고 「정지 적용을 확인하지 못했습니다」.
"""
import pytest

from test_go2_direct import FakeSport
from test_go2_reconnect_scene_0100 import (GatedRig, lose_link, never_latched, reconnect, resumes,
                                           standing_still, watch_reports)
from test_setup_pairing import OfflineSink


def server_restart(rig, cause='agent_connected'):
    """8830 재시작: 소켓이 닫히고, 새 서버는 조종권을 모른다 → hello 뒤 lease null + STOP (cause agent_connected,
    realtime.py revoke EXPIRE) · 승인 비움 · 새 승인. 그 뒤 사람이 조종권을 쥔다."""
    rig.client._emit(rig.session.disconnect())
    rig.run(4)
    rig.client._emit(rig.session.connect())
    rig.feed()
    rig.frame('lease', lease_id=None, holder_type=None, cause=cause)
    rig.frame('stop', by_user_id=None, stop_ref=5, cause=cause)
    rig.frame('field_approval', expires_at=None)
    rig.frame('field_approval', expires_at=rig.clock()+600)
    rig.gate.activate(None, connect=lambda *_: (FakeSport(), FakeSport()),
                      sink_factory=lambda *a, **kw: OfflineSink(*a, now=rig.clock, **kw))
    rig.feed()


@pytest.mark.parametrize('cause', ['agent_connected', 'agent_disconnected', 'agent_silent'])
def test_server_restart_is_never_reported_latched_and_drives_after_take(monkeypatch, cause):
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    server_restart(rig, cause)
    rig.run(10)
    assert never_latched(sent)              # 조종권 없는 동안에도 「정지 잠금 · 기동 잠금」 으로 알리지 않는다
    assert rig.session._state()['latch_cause'] is None
    rig.frame('lease', lease_id='fake-lease', holder_type='USER')   # 사람이 조종권을 쥠 (「조종 시작」 없이)
    rig.feed()
    assert resumes(rig)
    assert never_latched(sent)


def test_startup_latch_is_internal_only_and_self_releases(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.session.core.stop('startup')
    assert rig.session._state()['latched'] is False
    rig.run(20)
    assert not rig.session.core.latch and standing_still(rig)


def test_start_lowlevel_does_not_block_self_release(monkeypatch):
    import foothold_agent.go2_direct.sink as sink_mod
    rig = GatedRig(monkeypatch)
    rig.session.core.stop('connection/reconnection')
    monkeypatch.setattr(sink_mod, 'start_active', lambda: True)
    assert rig.session.auto_unlock_blocked() is False   # START · AME-2 저수준이라고 「안 됨」 으로 남기지 않는다
    assert rig.session._state()['latched'] is False


def test_human_app_stop_stays_latched_until_drive_start(monkeypatch):
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    rig.frame('stop', cause='user_stop')
    rig.run(20)
    lose_link(rig, socket_gap=3.)
    reconnect(rig)
    rig.run(20)
    assert rig.session.core.latch and rig.session.core.human_latch
    assert sent[-1]['latched'] is True and sent[-1]['latch_cause'] == 'user_stop'


def test_voice_stop_is_a_human_stop(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.session.core.stop('voice STOP', cause='user_stop')
    rig.run(20)
    assert rig.session.core.latch and rig.session._state()['latched'] is True


def test_remote_held_wins_and_release_follows_letting_go(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.session.remote_held = True   # 손 리모컨을 쥔 중 (hello · state 로 서버에도 알리는 값)
    rig.session.core.stop('output stalled')
    rig.run(20)
    assert rig.session.core.latch
    rig.session.remote_held = False
    rig.run(20)
    assert not rig.session.core.latch and standing_still(rig)
