"""SIM-REAL-1556: 끊겼다 다시 붙은 시뮬 실행은 받을 로봇이 없으면 원래 로봇이 이어 간다 (8830 12/06 PAUSE_TIMEOUT 20 칸).

- rearm_relink: 대기조가 없을 때 거절 표시를 지우고 재접속 때와 같은 0 확인 예약 · relinked_runs 표시를 다시 건다.
  사람 조종권 · 넘어진 실행 · 대기조에 넘긴 실행 · 끊긴 링크 · 실기에는 걸지 않는다.
- Scheduler.relink: 대신 맡기가 없는 고정 시뮬 (fixed_sim_ids) 은 60 초 (RESUME_GRACE) 뒤에도 거절하지 않고 resume 을 보낸다.
  조 로봇은 60 초 뒤 거절 (대기조 차례) 그대로. 사람 STOP 잠금은 어느 쪽도 풀지 않는다."""
from types import SimpleNamespace as NS
from uuid import uuid4

from apps.server.fh_server.scheduler import Scheduler, rearm_relink


class Rt:
    def __init__(self, holder=None, transfer=None, simulation=True, closing=False, state=None):
        self.now = 1000.0
        self.agents = {'r1': NS(closing=closing, simulation=simulation, state=state or {}, state_received_at=1000.0)}
        self.robot_state = NS(holder=holder, transfer=transfer, stop_ref=7, stop_gen=3, user_stop=False)
        self.arbiter = NS(robot=lambda rid: self.robot_state, effect=lambda *a, **k: ('effect', a, k),
                          revoke=lambda *a, **k: [('revoke', a, k)])
        self.relink_refused = {'run-1'}
        self.relink_stopping = {'r1': ('run-1', 6, 0.0)}
        self.source_gates = {'run-1': {'resent': 2}}
        self.scheduled_runs, self.sent, self.applied = {}, [], []

    def clock(self):
        return self.now

    def put(self, peer, body):
        self.sent.append(body)

    def apply(self, effects):
        self.applied.extend(effects)

    def blocked_agent_control(self, peer, body):
        return False


def test_rearm_after_no_substitute_reserves_the_original_again():
    rt = Rt()
    assert rearm_relink(rt, 'r1', 'run-1') is True
    assert 'run-1' not in rt.relink_refused and 'r1' not in rt.relink_stopping and 'run-1' not in rt.source_gates
    assert rt.relinked_runs['r1'] == ('run-1', 1000.0)
    t = rt.robot_state.transfer
    assert t.actor is None and t.hold is True and t.stop_ref == 7


def test_no_rearm_for_a_person_lease_a_fall_a_handover_a_closed_link_or_a_real_robot():
    person = Rt(holder=NS(holder_type='USER', actor=object()))
    assert rearm_relink(person, 'r1', 'run-1') is False and 'run-1' in person.relink_refused
    fell = Rt(); fell.fallen_runs = {'run-1'}
    assert rearm_relink(fell, 'r1', 'run-1') is False
    handed = Rt(); handed.handed_over_runs = {'run-1'}
    assert rearm_relink(handed, 'r1', 'run-1') is False
    assert rearm_relink(Rt(closing=True), 'r1', 'run-1') is False
    assert rearm_relink(Rt(simulation=False), 'r1', 'run-1') is False


RUN, LEASE = str(uuid4()), str(uuid4())


def relink_after(rt, seconds, fixed, latched=False, reason='LINK_LOST'):
    """재접속 표시 뒤 seconds 가 지난 PAUSED 실행에 relink 한 번."""
    rt.relink_refused = set()
    rt.agents['r1'].state = {'latched': latched, 'applied': [0, 0, 0], 'latch_reason': reason}
    rt.robot_state.holder = NS(holder_type='RUN', actor=None, lease_id=LEASE)
    rt.relinked_runs = {'r1': (RUN, rt.now - seconds)}
    if fixed:
        rt.fixed_sim_ids = {'r1'}
    sched = NS(rt=rt, latch_kind=lambda rid, peer: Scheduler.latch_kind(NS(rt=rt), rid, peer))
    item = dict(robot_id='r1', run_id=RUN, slot_id=uuid4(), user_id=uuid4())
    Scheduler.relink(sched, item, {'status': 'PAUSED'})
    return rt


def test_fixed_sim_keeps_resuming_after_the_minute_but_a_crew_robot_is_refused():
    fixed = relink_after(Rt(), 61, fixed=True)
    assert [b['op'] for b in fixed.sent] == ['resume'] and RUN not in fixed.relink_refused
    crew = relink_after(Rt(), 61, fixed=False)
    assert crew.sent == [] and RUN in crew.relink_refused


def test_fixed_sim_never_clears_a_person_stop():
    rt = relink_after(Rt(), 61, fixed=True, latched=True, reason='USER_STOP')
    assert rt.sent == [] and rt.applied == []


def test_a_rearmed_crew_run_is_not_revoked_or_rearmed_again():
    # Codex VERIFY-SIMREAL 2: 받을 로봇 없는 근무조가 run_paused STOP 2 회 · RUN 조종권 2 개 (회수 · 재발급 두 바퀴) 였다.
    # 다시 건 실행은 60 초가 또 지나도 거두지 않고 (resume 을 계속 같은 조종권으로), 두 번째 rearm 도 없다.
    rt = Rt()
    assert rearm_relink(rt, 'r1', RUN) is True
    assert rearm_relink(rt, 'r1', RUN) is False   # 한 실행에 한 번
    rt.relink_rearmed = {RUN}
    relink_after(rt, 61, fixed=False)
    assert [b['op'] for b in rt.sent] == ['resume'] and RUN not in rt.relink_refused
    assert rt.applied == []   # revoke (run_paused STOP) 없음
