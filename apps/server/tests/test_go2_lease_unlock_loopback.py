"""Go2 X 조종권 → 잠금 풀기 왕복: 실제 서버 (realtime · leases) 와 실제 에이전트 DriveSession 을 한 프로세스에서 잇는다.

팀장 12/03 21:19: 「조종 시작 → 풀고 조종 시작 누르면 막히는 것 없이 무조건 조종」. 순정 Classic (정책 없음) 에서도
서 있음 · 엎드림 · 앉음 모두 lease.take → unlock → 풀림 (latched false) 이 서버를 거쳐 화면까지 와야 한다.

서버: TestClient 의 agent ws · screen ws (Postgres 는 conftest 의 임시 DB). 에이전트: foothold_agent.go2_direct 의
DriveSession · Feedback · Go2Sink (offline_test_mode, SDK · DDS · 로봇 없음). 표본은 합성 lowstate · sportmodestate.
에이전트 소스는 FH_AGENT_SRC (기본 이 저장소 apps/agent) 에서 읽는다.
"""
import asyncio
import json
import os
from pathlib import Path
import sys

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Robot
from .test_realtime import app_token, receive, reply, rt, screen, send  # noqa: F401

AGENT = Path(os.environ.get('FH_AGENT_SRC') or Path(__file__).resolve().parents[2] / 'agent')
for path in (AGENT, AGENT / 'tests'):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
try:
    from foothold_agent.go2_direct import server as go2
    from foothold_agent.go2_direct.feedback import Feedback, STILL_HOLD_S  # noqa: F401  (정지 확인 창 · 735fef02c 이후)
    from foothold_agent.go2_direct.sink import Go2Sink
    from foothold_agent.link.client import Client, Settings
    from test_go2_direct import Clock
    from test_go2_feedback import low, sport
    from test_go2_posture import Sport
    from test_go2x_sitting import SIT_Q, SIT_RPY
    from test_setup_pairing import SERIAL
except ImportError as error:   # 이 가지의 apps/agent 가 옛 판이면 FH_AGENT_SRC 로 새 에이전트를 준다
    pytest.skip(f'agent source without go2 helpers: {error}', allow_module_level=True)

STEP = .002   # Go2 lowstate 500 Hz

# 순정 (Classic · 정책 없음) 자세 표본. mode 0 · body_height 로 자세가 갈린다 (feedback._posture).
POSES = {
    'standing': dict(sport=dict(mode=1, body_height=.30, error_code=1001), low={}),   # 리모컨 상태값 1001 = 걸을 수 없음
    'standing_walk': dict(sport=dict(mode=1, body_height=.30, error_code=0), low={}),
    'lying': dict(sport=dict(mode=0, body_height=.08, error_code=1001), low={}),
    'sitting': dict(sport=dict(mode=0, body_height=.33, error_code=1001), low=dict(q=SIT_Q, rpy=SIT_RPY)),
}


def frames(ws, timeout=.02):
    async def wait():
        out = []
        try:
            async with asyncio.timeout(timeout):
                while True:
                    packet = await ws._send_rx.receive()
                    ws._raise_on_close(packet)
                    out.append(json.loads(packet['text']))
        except TimeoutError:
            return out
    return ws.portal.call(wait)


class Outbox:
    """Client._outgoing 자리: 에이전트가 보낼 글을 모았다가 서버 agent ws 로 넘긴다."""
    def __init__(self):
        self.items = []

    def put_nowait(self, message):
        self.items.append(message)


class Loop:
    def __init__(self, ws, pose):
        self.ws, self.pose, self.tick = ws, POSES[pose], 100
        self.clock = Clock()
        normal, emergency = Sport(), Sport()
        self.feedback = Feedback(SERIAL, now=self.clock)
        self.sink = Go2Sink(normal, emergency, now=self.clock, offline_test_mode=True)
        self.feedback.sink = self.sink
        self.session = go2.DriveSession(self.feedback, now=self.clock)
        self.client = Client(self.session, go2.ServerSink(self.sink, self.session), Settings('ws://127.0.0.1/ws', 'fake-token'))
        self.out = Outbox()
        self.client._outgoing = self.out
        self.seen, self.sent = [], []
        self.client._emit(self.session.connect())
        self.flush()

    def flush(self):
        self.sent.extend(self.out.items)
        for message in self.out.items:
            self.ws.send_json(message)
        self.out.items.clear()

    def pump(self, seconds=.1):
        """seconds 만큼 합성 표본 (500 Hz) 을 먹이고 20 Hz 로 tick · 서버 글을 받는다."""
        for i in range(max(1, round(seconds/STEP))):
            self.clock.value += STEP
            self.tick += 1
            self.feedback.lowstate(low(self.tick, **self.pose['low']))
            self.feedback.sportmodestate(sport(self.tick, **self.pose['sport']))
            self.feedback.consume(self.client)
            if i % 10 == 0:
                self.sink.drain()   # 출력 일꾼 한 바퀴 (offline_test_mode 는 실 스레드 없음 · 실기는 50 Hz)
            if i % 25 == 0:
                self.client._emit(self.session.tick())
        for frame in frames(self.ws):
            self.seen.append(frame)
            self.client._emit(self.session.receive(frame))
        self.flush()

    def until(self, cond, seconds=3.):
        for _ in range(round(seconds/.1)):
            self.pump()
            if cond():
                return True
        return False


@pytest.fixture
def physical(client, seeded, rt, monkeypatch):  # noqa: F811
    """mine 로봇을 실기 (simulation false) 로: 순정 Go2 X 와 같은 서버 길. 서버 조종 허용 (8830 FH_SERVER_DRIVE_ROBOTS 와 같은 값)."""
    monkeypatch.setattr(type(rt.settings), 'drive_enabled', lambda self, robot_id: True)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        row = db.get(Robot, seeded['robots']['mine'])
        # 짝 맺은 실기 (serial · 담당자) = 서버 자동 현장 승인 (verify_agents)
        row.simulation, row.serial, row.owner_user_id = False, SERIAL, seeded['users']['one']
        db.commit()
    engine.dispose()
    return rt


@pytest.mark.parametrize('pose', ['standing_walk', 'standing', 'lying', 'sitting'])
def test_take_then_unlock_releases_in_every_factory_posture(client, seeded, physical, pose):
    rid = str(seeded['robots']['mine'])
    with client.websocket_connect('wss://testserver/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + rid}) as ag:
        loop = Loop(ag, pose)
        assert loop.until(lambda: rid in physical.agents and physical.agents[rid].state), 'agent hello/state'
        assert loop.until(lambda: loop.session.core.st is not None), 'agent measurement'
        posture = loop.session._state().get('posture', {})
        assert (posture or {}).get('state') == pose.split('_')[0].upper(), posture
        # 순정 Classic: 엎드림 · 앉음은 걸을 수 없음 = 에이전트 policy_running false (풀기 관문에서 POLICY_NOT_RUNNING 이 나던 값).
        # 선 자세의 상태값 1001 은 막지 않는다 (팀장 12/04 13:08 · 844f0e8fd: 리모컨 사용 판정은 막대 · 키 활동만)
        assert loop.session.core.st['policy_running'] is pose.startswith('standing'), loop.session.core.st
        with screen(client, app_token(client)) as sc:
            send(sc, 'sub', robots=[rid], streams=['state'])
            assert loop.until(lambda: physical.field_approved(rid)), 'field approval'
            took = reply(sc, send(sc, 'lease.take', rid))
            assert took['ok'], took
            assert loop.until(lambda: loop.session.core.controller is not None), [
                (f.get('t'), f.get('lease_id'), f.get('cause')) for f in loop.seen if f.get('t') != 'ping'][-8:]
            lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
            # 넘김 STOP 뒤 정지 확인 (stop_ref) 이 서버까지 와야 「풀고 조종 시작」 이 받아들여진다
            assert loop.until(lambda: physical.arbiter.robot(rid).latched is True and loop.session.core.latch), 'latched'
            gen = loop.session.core.stop_gen
            assert loop.until(lambda: loop.session._state()['stop_confirm']['confirmed'] is True), loop.session._state()['stop_confirm']
            loop.pump(.3)
            answer = reply(sc, send(sc, 'unlock', rid, lease_id=lease, stop_gen=gen))
            assert answer['ok'], answer
            assert loop.until(lambda: physical.arbiter.robot(rid).latched is False), (
                loop.session.core.resume_refused, loop.session._state().get('unlock_refused'), list(loop.session.core.events)[:4])
            assert loop.session.core.resume_refused is None
            assert loop.session.core.controller is not None and not loop.session.core.latch
            screen_state = receive(sc, 'state', predicate=lambda m: m.get('robot') == rid and m.get('latched') is False, timeout=3)
            assert screen_state.get('unlock_refused') in (None, {}), screen_state.get('unlock_refused')


class Moving(Loop):
    """몸이 아직 움직임 (Codex 22:39 browser-moving-v4 와 같은 합성: 관절 dq · 몸 속도 0.4 m/s)."""
    moving = True

    def pump(self, seconds=.1):
        from foothold_agent.go2_direct.feedback import STILL_DQ_HARD
        for i in range(max(1, round(seconds/STEP))):
            self.clock.value += STEP
            self.tick += 1
            self.feedback.lowstate(low(self.tick, **self.pose['low'], **(dict(dq=STILL_DQ_HARD + .05) if self.moving else {})))
            self.feedback.sportmodestate(sport(self.tick, **self.pose['sport'], **(dict(velocity=(.4, 0., 0.)) if self.moving else {})))
            self.feedback.consume(self.client)
            if i % 10 == 0:
                self.sink.drain()
            if i % 25 == 0:
                self.client._emit(self.session.tick())
        for frame in frames(self.ws):
            self.seen.append(frame)
            self.client._emit(self.session.receive(frame))
        self.flush()


def test_take_while_moving_grants_lease_locked_then_unlocks_once_stopped(client, seeded, physical):
    """팀장 12/03 22:43 「사용자가 조종권을 가져가면 무조건 가져가게」 (Codex 22:39 반려 1): 잠긴 로봇이 움직이는 동안
    「조종 시작」 (lease.take) → 2 초 넘어도 조종권은 옴 (CANCELED · STOP_CONFIRM_FAILED 아님) · 잠금 · 출력 0 그대로 ·
    움직이는 동안 보낸 풀기는 에이전트가 거절 (STOP_UNCONFIRMED) · 멈춘 뒤 풀기 한 번에 풀림."""
    import time
    rid = str(seeded['robots']['mine'])
    with client.websocket_connect('wss://testserver/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + rid}) as ag:
        loop = Moving(ag, 'standing')
        loop.moving = False
        assert loop.until(lambda: rid in physical.agents and physical.agents[rid].state), 'agent hello/state'
        assert loop.until(lambda: loop.session.core.st is not None), 'agent measurement'
        with screen(client, app_token(client)) as sc:
            send(sc, 'sub', robots=[rid], streams=['state'])
            assert loop.until(lambda: physical.field_approved(rid)), 'field approval'
            # 사람 STOP 으로 잠김 (조종권 없음) · 그 뒤 몸이 움직임
            assert reply(sc, send(sc, 'stop', rid))['ok']
            assert loop.until(lambda: physical.arbiter.robot(rid).latched is True and loop.session.core.latch), 'latched'
            loop.moving = True
            loop.pump(.5)
            assert loop.session._state()['stop_confirm']['confirmed'] is False
            took = reply(sc, send(sc, 'lease.take', rid))
            assert took['ok'], took
            end = time.monotonic() + 4
            while time.monotonic() < end and not physical.arbiter.robot(rid).holder:
                loop.pump(.05); time.sleep(.02)
            holder = physical.arbiter.robot(rid).holder
            assert holder is not None and holder.actor is not None, [(f.get('t'), f.get('result'), f.get('error')) for f in loop.seen][-6:]
            # 조종권은 왔고 잠금 · 출력 0 그대로 (움직이는 중)
            assert loop.moving and loop.session.core.latch and loop.sink.latched
            assert list(loop.session.core.out) == [0, 0, 0]
            assert physical.arbiter.robot(rid).latched is True
            lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
            assert loop.until(lambda: loop.session.core.controller is not None), 'agent lease'
            gen = loop.session.core.stop_gen
            # 움직이는 동안 풀기 = 에이전트 거절 · 잠금 유지
            assert reply(sc, send(sc, 'unlock', rid, lease_id=lease, stop_gen=gen))['ok']
            loop.pump(.3)
            assert loop.session.core.latch and loop.sink.latched and physical.arbiter.robot(rid).latched is True
            assert (loop.session.unlock_refused or {}).get('reason') == 'STOP_UNCONFIRMED', loop.session.unlock_refused
            # 멈추면 풀기 한 번
            loop.moving = False
            assert loop.until(lambda: loop.session._state()['stop_confirm']['confirmed'] is True), loop.session._state()['stop_confirm']
            loop.pump(.3)
            answer = reply(sc, send(sc, 'unlock', rid, lease_id=lease, stop_gen=gen))
            assert answer['ok'], answer
            assert loop.until(lambda: physical.arbiter.robot(rid).latched is False), loop.session._state().get('unlock_refused')
            assert not loop.session.core.latch and loop.session.core.controller is not None
