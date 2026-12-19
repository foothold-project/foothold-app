"""Codex VERIFY-SIMREAL 재현 (SIM-REAL-1556 8 절): 실제 Observer · ScenarioRun 이 재접속 resume 을 받는다.

격리 PostgreSQL · ASGI WebSocket · 시험 시뮬. 옛 코드에서는 resume 이 NOT_CONTROLLER 로 거절되고 근무조는 run_paused STOP 2 회 ·
RUN 조종권 2 개였다 (Codex 원본 apps/server/tests/test_verify_simreal_external.py). 고친 뒤 기대: 고정 시뮬 · 근무조 모두
같은 실행이 다시 MOVING, 서버가 스스로 거는 STOP 은 늘지 않음 (근무조 run_paused 1 회 · RUN 조종권 1 개), 사람 STOP 은 그대로."""
import time
from datetime import timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Robot
from apps.server.tests.test_realtime import app_token, hello, reply, rt, screen, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import FakeAgent, T0, add_slot, agent_ws, demo, frames, run_ticks, slot_row
from test_sim_boot_unlatched import booted, sim_up


def configure(seeded, crew=False):
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        robot = db.get(Robot, seeded['robots']['mine'])
        robot.name = 'K-10-test'
        robot.shift_crew = 'DAY' if crew else None
        if crew:
            robot.shift_group = 'ON_DUTY'
        robot.sim_state = 'ACTIVE'
        db.commit()
    engine.dispose()


class ObserverPipe:
    def __init__(self, harness, ws):
        self.harness = harness
        self.observer = harness.observer
        self.ws = ws
        self.seen = []

    def send_state(self):
        state = self.observer._state()
        self.ws.send_json(state)

    def pump(self):
        self.harness.state(self.harness.hub.session.core.latch)
        self.observer.phone.tick()
        for f in frames(self.ws):
            self.seen.append(f)
            if f['t'] in ('stop', 'lease', 'unlock', 'run.start', 'run.control'):
                self.observer.receive(f)
        self.send_state()


@pytest.mark.parametrize('stop_case,age', [('none', 1), ('none', 61), ('app_stop', 61), ('local_stop', 61), ('crew', 61)])
def test_relink_resume_real_observer_1556(demo, seeded, stop_case, age):
    client, sched, clock = demo
    rt = client.app.state.realtime
    rid = str(seeded['robots']['mine'])
    crew = stop_case == 'crew'
    configure(seeded, crew)
    good = synthetic_assignment(seeded)
    slot_id = add_slot(seeded, good)
    clock[0] = T0 + timedelta(minutes=2, seconds=1)
    h = booted()
    try:
        sim_up(h)
        with agent_ws(client, seeded) as ws:
            ws.send_json(hello())
            agent = FakeAgent(ws)
            agent.pump()
            assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
            assert (rid in rt.__dict__.get('fixed_sim_ids', set())) == (not crew)
            start = next(f for f in agent.seen if f['t'] == 'run.start')
            lease = next(f for f in agent.seen if f['t'] == 'lease' and f['lease_id'] == start['lease_id'])
            h.observer.receive(lease)
            h.observer.receive({**start, **{k: v for k, v in h.start.items() if k not in ('run_id', 'screen_id')}})
            assert h.observer.run_result['code'] == 'OK', h.observer.run_result
            deadline = time.monotonic() + 2
            while h.runs.snapshot()['status'] == 'PREPARING' and time.monotonic() < deadline:
                h.hub.tick()
                time.sleep(.001)
            assert h.runs.snapshot()['status'] == 'MOVING'
            if stop_case == 'app_stop':
                with screen(client, app_token(client)) as sc:
                    assert reply(sc, send(sc, 'stop', rid))['ok']
                    pipe = ObserverPipe(h, ws)
                    pipe.pump()
                    assert any(f['t'] == 'stop' and f['cause'] == 'user_stop' for f in pipe.seen)
            elif stop_case == 'local_stop':
                phone, _, welcome = h.connect()
                assert phone in h.hub.peers, welcome
                assert h.send(phone, 'stop')['ok']
            if stop_case not in ('none', 'crew'):
                assert h.hub.session.core.latch
        h.observer.disconnect()
        paused = h.runs.snapshot()
        assert paused['status'] == 'PAUSED'
        assert paused['wait_reason'] == ('LINK_LOST' if stop_case in ('none', 'crew') else 'STOPPED_BY_USER'), paused
        assert not any(h.hub.session.core.out)
        h.clock.t += age
        h.state(h.hub.session.core.latch)
        h.observer.connect()
        with agent_ws(client, seeded) as ws:
            ws.send_json(dict(hello(), latched=h.hub.session.core.latch, run=paused))
            pipe = ObserverPipe(h, ws)
            for _ in range(9):
                pipe.pump()
                if rid in rt.relinked_runs and rt.arbiter.robot(rid).holder:
                    break
            mark = rt.relinked_runs[rid]
            rt.relinked_runs[rid] = (mark[0], rt.clock() - age)
            run_ticks(client, sched, pipe, 9)
            if crew:
                from apps.server.tests.test_mission_handover import events
                assert events(seeded, 'SHIFT_SUBSTITUTE_NONE')
                assert not events(seeded, 'SHIFT_SUBSTITUTED')
                assert h.observer.run_result['op'] == 'resume' and h.observer.run_result['code'] == 'OK', h.observer.run_result
                assert h.runs.snapshot()['status'] == 'MOVING', h.runs.snapshot()
                # 61 초 더: 서버 시계만 넘긴다 (실제로는 그동안 서버 프레임이 계속 와서 에이전트 링크는 살아 있다.
                # 에이전트 시계를 한 번에 61 초 넘기면 에이전트가 링크 끊김으로 스스로 세운다: 시험 꼴이지 서버 STOP 아님)
                clock[0] += timedelta(seconds=61)
                if rid in rt.relinked_runs:
                    mark = rt.relinked_runs[rid]
                    rt.relinked_runs[rid] = (mark[0], rt.clock() - age)
                run_ticks(client, sched, pipe, 9)
            resumes = [f for f in pipe.seen if f['t'] == 'run.control' and f['op'] == 'resume']
            unlocks = [f for f in pipe.seen if f['t'] == 'unlock']
            stops = [f.get('cause') for f in pipe.seen if f['t'] == 'stop']
            print('case', stop_case, 'age', age, 'resumes', len(resumes), 'unlocks', len(unlocks), 'stops', stops,
                  'result', h.observer.run_result, 'run', h.runs.snapshot(), 'latch', h.hub.session.core.latch)
            if stop_case in ("none", "crew"):
                assert not unlocks and not h.hub.session.core.latch
            if crew:
                # 한 번만: 60 초 넘긴 거둠 1 회 · 받을 로봇 없음 → 다시 걺 1 회 → resume 수락. 61 초 더 가도 다시 거두지 않음
                assert len({f['request_id'] for f in resumes}) == 1 and len({f['lease_id'] for f in resumes}) == 1, resumes
                assert stops.count('run_paused') == 1 and stops.count('agent_connected') == 1, stops
                assert h.runs.snapshot()['status'] == 'MOVING' and h.runs.snapshot()['run_id'] == paused['run_id']
            elif stop_case == 'none':
                assert resumes and all(f['run_id'] == start['run_id'] for f in resumes)
                assert len({f['lease_id'] for f in resumes}) == 1
                assert stops == ['agent_connected'], stops   # 서버가 스스로 거는 STOP 은 재접속 회수 하나뿐
                assert h.observer.run_result['op'] == 'resume' and h.observer.run_result['code'] == 'OK', h.observer.run_result
                assert h.runs.snapshot()['status'] == 'MOVING' and h.runs.snapshot()['run_id'] == paused['run_id']
            else:
                assert not resumes and not unlocks, (resumes, unlocks)
                assert h.hub.session.core.latch   # 사람 STOP 은 사람만 푼다
                assert h.runs.snapshot()['status'] == 'PAUSED'
    finally:
        h.observer._messages.close()
        h.hub.close()
        h.runs.journal.close()
        h.verifier.close()


