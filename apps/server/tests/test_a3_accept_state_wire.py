"""A3 · Codex r7 P2 가 에이전트 state 받기 (accept_state) 에 실제로 이어져 있는지 (reviewer bundle5h 23:57 변이 E1 · E2).

E2: state 를 받을 때마다 handoff_live 가 돌아야 넘겨받은 임무가 멈추거나 끝났을 때 lease 가 돌아온다.
E1: state 의 run_result 가 accept_resume_result 로 가야 거절된 재개의 창이 닫힌다.
부르기를 지우면 이 시험이 깨진다."""
from uuid import UUID

from apps.contracts import models as C
from apps.server.fh_server.realtime import Realtime
from .test_realtime import state
from .test_response_latency import rig

RUN = str(UUID(int=7))


def spy(monkeypatch):
    calls = []
    monkeypatch.setattr(Realtime, 'handoff_live', lambda self, rid: calls.append(('handoff_live', rid, dict(self.agents[rid].state))))
    monkeypatch.setattr(Realtime, 'accept_resume_result', staticmethod(lambda peer, result: calls.append(('resume_result', result))))
    return calls


def test_every_accepted_state_checks_the_handed_lease(monkeypatch):
    calls = spy(monkeypatch)
    runtime, peer, rid = rig()
    report = state(reported_run={'run_id': RUN, 'status': 'PAUSED', 'step': 1, 'progress': {'done': 1, 'total': 3},
                                 'wait_reason': None, 'fail_code': None})
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(report))
    live = [c for c in calls if c[0] == 'handoff_live']
    assert len(live) == 1 and live[0][1] == rid
    # handoff_live 는 이번 보고를 저장한 뒤에 본다 (지난 보고로 판단하지 않음)
    assert live[0][2]['phone_reported'] is True and str(live[0][2]['reported_run']['run_id']) == RUN
    assert live[0][2]['reported_run']['status'] == 'PAUSED'


def test_refused_state_skips_the_handed_lease_check(monkeypatch):
    calls = spy(monkeypatch)
    runtime, peer, rid = rig()
    peer.closing = True
    assert not Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state()))
    assert calls == []


def test_run_result_in_state_reaches_resume_window(monkeypatch):
    calls = spy(monkeypatch)
    runtime, peer, rid = rig()
    result = {'request_id': 'res-1', 'op': 'resume', 'run_id': RUN, 'status': 'REJECTED', 'code': 'RESUME_REJECTED'}
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(run_result=result)))
    got = [c[1] for c in calls if c[0] == 'resume_result']
    assert len(got) == 1 and got[0]['request_id'] == 'res-1' and got[0]['status'] == 'REJECTED'


def test_rejected_resume_in_state_closes_window_end_to_end(monkeypatch):
    """대역 없이 진짜 accept_resume_result: state 로 온 같은 request id 의 REJECTED 가 창 (peer.resumed) 을 닫는다."""
    monkeypatch.setattr(Realtime, 'handoff_live', lambda self, rid: None)
    runtime, peer, rid = rig()
    peer.resumed = (RUN, runtime.clock(), 'res-1')
    other = {'request_id': 'other', 'op': 'resume', 'run_id': RUN, 'status': 'REJECTED', 'code': 'RESUME_REJECTED'}
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(run_result=other)))
    assert peer.resumed  # 다른 요청의 거절은 창을 닫지 않음
    mine = dict(other, request_id='res-1')
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(run_result=mine)))
    assert 'resumed' not in peer.__dict__
