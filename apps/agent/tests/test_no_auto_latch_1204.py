"""팀장 12/04 02:42 「그렇게 바꿔」: 잠금은 사람 STOP (앱 · 폰 · 음성) 과 손 리모컨만.
그 밖의 원인 (끊김 · 서버 회수 · 권한 늦음 · 에이전트 자체 · 켜질 때) 은 안에서만 잠가 바로 0 으로 서고, 원인이 풀려
조종권이 확인되면 사람 손 없이 같은 풀기 관문으로 스스로 풀린다. 화면 · 서버에는 잠금으로 알리지 않는다.
"""
import pytest

from foothold_agent.go2_direct.server import DriveSession
from test_go2_reconnect_scene_0100 import (GatedRig, lose_link, never_latched, reconnect, resumes,
                                           standing_still, watch_reports)


@pytest.mark.parametrize('gap', [1., 3., 10.])
def test_socket_drop_1_3_10_s_resumes_without_a_person_and_stands_at_zero_between(monkeypatch, gap):
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    lose_link(rig, socket_gap=gap)   # 끊긴 동안 출력 0 (lose_link 가 pending == 0 을 본다)
    reconnect(rig)
    assert resumes(rig)              # 「조종 시작」 없이 손 뗌 한 번 뒤 움직임
    assert never_latched(sent)


@pytest.mark.parametrize('extra', [1., 3., 10.])
def test_server_silence_then_return_resumes_without_a_person(monkeypatch, extra):
    from test_go2_reconnect_scene_0100 import silence
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    lose_link(rig)                   # LINK_TIMEOUT 뒤 link_lost
    silence(rig, extra)
    reconnect(rig)
    assert resumes(rig)
    assert never_latched(sent)


@pytest.mark.parametrize('gap', [1., 3., 10.])
def test_person_stop_then_drop_stays_latched_and_reported(monkeypatch, gap):
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    rig.frame('stop', cause='user_stop')
    rig.run(2)
    lose_link(rig, socket_gap=gap)
    reconnect(rig)
    rig.run(20)
    assert rig.session.core.latch and rig.session.core.human_latch and rig.gate.active.sink.latched
    assert sent[-1]['latched'] is True and sent[-1]['latch_cause'] == 'user_stop'
    assert standing_still(rig)


def test_voice_stop_latches_like_an_app_stop(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.session.core.stop('voice STOP', cause='user_stop')
    rig.run(20)
    assert rig.session.core.latch and rig.session._state()['latched'] is True


def test_remote_wins_no_self_release_while_the_remote_is_held(monkeypatch):
    rig = GatedRig(monkeypatch)
    held = [True]
    monkeypatch.setattr(DriveSession, 'remote_held', property(lambda self: held[0]))
    rig.session.core.stop('output stalled')
    rig.run(20)
    assert rig.session.core.latch   # 리모컨을 쥔 동안은 스스로 풀지 않는다 (리모컨이 이김)
    held[0] = False
    rig.run(20)
    assert not rig.session.core.latch and standing_still(rig)   # 놓으면 풀리고 새 입력 전까지 0


def test_other_holder_after_drop_is_released_but_stays_at_zero(monkeypatch):
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    lose_link(rig, socket_gap=3.)
    reconnect(rig, lease='other-lease')
    rig.run(20)
    assert rig.gate.active is None or standing_still(rig)
    assert never_latched(sent)
