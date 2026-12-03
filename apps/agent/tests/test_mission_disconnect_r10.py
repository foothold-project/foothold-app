"""Codex 10차 반려 2 (codex-5b5e9dbe6-ad93d0adc/test_mission_disconnect.py 를 고친 뒤 기대로): 설치형 임무는 같은 조종권자
소켓 끊김 1 · 3 · 10 s 에서 0 · PAUSED (LINK_LOST) 로 서고, 같은 lease 재확인 뒤 사람 손 없이 같은 임무를 이어 간다.
사람 STOP 이 끊김 동안 끼면 이어 가지 않는다. 끊김 종류 (disconnect · 다시 붙을 transport_closed) 는 가리지 않는다
(팀장 02:42 「그 자리에 서고 연결이 돌아오면 자동으로 이어 감」). 다시 붙지 않는 마지막 닫힘 (retry=False) 은 지금처럼 끝."""
import pytest

from foothold_agent.safety.core import Z
from test_setup_real_mission import make_go2  # noqa: F401 (fixture)


KINDS = ['disconnect', 'transport_closed']


def drop(go, gap, kind='disconnect'):
    go.emit(go.session.disconnect() if kind == 'disconnect' else go.session.transport_closed(1006, retry=True))
    assert go.session.core.out == Z
    snap = go.mission.runs.snapshot()
    assert snap['status'] == 'PAUSED' and snap['wait_reason'] == 'LINK_LOST', snap
    for _ in range(round(gap / .02)):
        go.clock.value += .02
        go.measured()
        go.emit(go.session.tick())
        go.emit(go.mission.tick())
        go.sink.drain()
        assert go.session.core.out == Z


@pytest.mark.parametrize('kind', KINDS)
@pytest.mark.parametrize('gap', [1., 3., 10.])
def test_installed_mission_resumes_after_same_lease_socket_drop(make_go2, gap, kind):
    go = make_go2()
    go.frame('run.start', **go.request)
    go.until(lambda: go.session.core.out[0] > 0)
    lease, run_id = go.session.lease_id, go.mission.runs.snapshot()['run_id']
    drop(go, gap, kind)
    go.emit(go.session.connect())
    go.frame('lease', lease_id=lease, holder_type='USER')
    go.until(lambda: go.session.core.out[0] > 0, steps=300)   # 사람 손 없이 다시 움직인다
    snap = go.mission.runs.snapshot()
    assert snap['run_id'] == run_id and snap['status'] == 'MOVING', snap
    assert not go.session._reported_latch()
    go.until(lambda: go.mission.runs.snapshot()['status'] == 'COMPLETED')


@pytest.mark.parametrize('kind', KINDS)
def test_person_stop_during_drop_ends_the_mission_as_before(make_go2, kind):
    go = make_go2()
    go.frame('run.start', **go.request)
    go.until(lambda: go.session.core.out[0] > 0)
    lease = go.session.lease_id
    drop(go, 1., kind)
    go.emit(go.session.voice_stop())   # 로봇 마이크 「정지」 (사람 STOP)
    go.emit(go.session.connect())
    go.frame('lease', lease_id=lease, holder_type='USER')
    for _ in range(50):
        go.step()
        assert go.session.core.out == Z
    snap = go.mission.runs.snapshot()
    assert snap['status'] == 'PAUSED' and snap['wait_reason'] == 'STOPPED_BY_USER', snap


def test_final_close_without_retry_ends_the_mission_as_before(make_go2):
    go = make_go2()
    go.frame('run.start', **go.request)
    go.until(lambda: go.session.core.out[0] > 0)
    go.gate.revoke_with_cause = lambda cause: None   # 이 묶음의 가짜 관문은 거두기만 받는다
    go.emit(go.session.transport_closed(1008, retry=False))   # 다시 붙지 않는 닫힘: 이어 가기 아님
    for _ in range(50):
        go.step()
        assert go.session.core.out == Z
    snap = go.mission.runs.snapshot()
    assert snap['status'] != 'MOVING' and snap.get('wait_reason') != 'LINK_LOST', snap
