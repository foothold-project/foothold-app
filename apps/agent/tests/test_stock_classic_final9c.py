"""final9c 재현 (Codex VERIFY-STOCK1 막음 1 · 2 · 4, deliver-1205/verify-stock1-codex/replay_agent.py 의 Replay 를 그대로 옮김).
가짜 SDK 는 StopMove 를 받으면 Classic (2010) 을 Sports (100) 로 바꾼다 (실기 GO2X-INPLACE-1922 8-2 관찰).
팀장 규칙: 에이전트 · 서버가 스스로 거는 STOP 없음, 리모컨으로 둔 Classic 이 Sports 로 바뀌면 안 됨. 사람 STOP 은 지금처럼 StopMove."""

import pytest

from test_go2_posture import rig, low, sport
from test_go2_actions import send
from test_go2x_sitting import SIT_Q, SIT_RPY
from test_go2_feedback import STAND_Q
class Replay:
    def __init__(self, code=100, dq=.0):
        self.clock,self.sink,self.normal,self.emergency,self.session,self.client,_,self.frame=rig(0)
        self.tick_id=100
        self.code=code
        self.dq=dq
        self.height=.32
        self.mode=0
        self.calls=[]
        self.stop_detail=[]
        for lane, sdk in [('normal',self.normal),('emergency',self.emergency)]:
            sdk.StopMove=lambda lane=lane: self.stop(lane)
        for action in ('Sit','Stretch','Heart','Hello','StandDown','StandUp'):
            setattr(self.normal,action,lambda action=action: self.call(action))
        self.normal.ClassicWalk=self.switch
        self.go(.50)
        self.calls.clear()
        self.stop_detail.clear()

    def stop(self,lane):
        self.calls.append(('StopMove', lane, round(self.clock(),2), self.code))
        self.stop_detail.append(dict(lane=lane, sample=self.state(), human=self.sink._human_stop,\
            app_motion=self.sink._app_motion_open(), inflight=self.sink._motion_inflight,\
            special_recent=self.sink._special_recent, posture_stop_only=self.sink._posture_stop_only,\
            queued=bool(self.sink.actions.job), executing=bool(self.sink.actions.executing), core_cause=self.session.core.latch_cause))
        if self.code == 2010:
            self.code=100
        return 0

    def call(self,name):
        self.calls.append((name,'normal',round(self.clock(),2),self.code))
        if name=='Sit':
            self.mode,self.height,self.code=10,.23,1007
        if name in ('Stretch','Heart','Hello'):
            self.code=1006
        return 0

    def switch(self,classic):
        self.calls.append(('ClassicWalk','normal',round(self.clock(),2),classic))
        self.code=2010 if classic else 100
        return 0

    def go(self, seconds=.05):
        for _ in range(round(seconds/.05)):
            self.tick_id += 1
            self.clock.value += .05
            self.session.feedback.lowstate(low(self.tick_id,dq=self.dq,
                q=SIT_Q if self.mode==10 else STAND_Q, rpy=SIT_RPY if self.mode==10 else (0.,0.,0.)))
            self.session.feedback.sportmodestate(sport(self.tick_id,mode=self.mode,error_code=self.code,body_height=self.height))
            self.session.feedback.consume(self.client)
            self.frame('ping')
            self.sink.drain()
            self.sink.check_watchdog()

    def act(self,name,rid):
        send(self.frame,name,request_id=rid)
        self.go()
        ret=self.sink.actions.result
        return ret['status'],ret['code']

    def state(self):
        s=self.sink._posture_sample()
        return {k:s.get(k) for k in ('state','still','settled','motion_state')}

r=Replay(dq=.14)


@pytest.mark.parametrize('action', ['Sit', 'Hello'])
def test_first_action_in_classic_keeps_classic(action):
    r = Replay(code=2010)
    assert r.act(action, 'first') == ('SUCCEEDED', 'SDK_ACCEPTED')
    assert [c for c in r.calls if c[0] == 'StopMove'] == [], r.calls
    assert (action, 'normal', r.calls[0][2], 2010) == r.calls[0], r.calls


def test_app_classic_switch_stays_classic():
    r = Replay()
    r.frame('gait', request_id='g1', lease_id='fake-lease', gait='classic')
    r.go(2.0)
    assert r.sink.gait_result['status'] == 'SUCCEEDED'
    assert r.code == 2010, r.calls
    after = r.calls[[c[0] for c in r.calls].index('ClassicWalk') + 1:]
    assert [c for c in after if c[0] == 'StopMove'] == [], r.calls


def test_human_stop_in_classic_still_sends_stop_move():
    r = Replay(code=2010)
    r.frame('stop', stop_ref=123)
    r.go()
    assert {c[1] for c in r.calls if c[0] == 'StopMove'} == {'normal', 'emergency'}


@pytest.mark.parametrize('action', ['Stretch', 'Heart'])
def test_no_stop_move_after_gesture_with_joint_jitter(action):
    r = Replay()
    assert r.act(action, 'first') == ('SUCCEEDED', 'SDK_ACCEPTED')
    r.dq = .14
    r.code = 1013; r.go(.60)
    n = len(r.calls)
    r.code = 100; r.go(2.0)
    assert [c for c in r.calls[n:] if c[0] == 'StopMove'] == [], r.calls


@pytest.mark.parametrize('dq', [0., .08, .10, .11, .14])
def test_finished_gesture_hold_releases_with_joint_jitter(dq):
    # Codex ROBOT3 (probe_jitter_unlock): 동작 끝 뒤 몸통 정지 · 관절 떨림 0.11 · 0.14 에서 action_requested 잠금이 남아
    # 풀기가 STOP_UNCONFIRMED. 끝난 동작의 정지 묶음은 몸통 정지로 풀리고, 자발 StopMove 는 여전히 없다
    r = Replay()
    assert r.act('Stretch', 'gesture') == ('SUCCEEDED', 'SDK_ACCEPTED')
    r.dq = dq
    r.code = 100
    r.go(2.5)
    r.frame('unlock', lease_id='fake-lease', stop_gen=r.session.core.stop_gen)
    r.go(.25)
    assert not r.session.core.latch, (r.session.core.latch_cause, r.session.unlock_refused)
    assert [c for c in r.calls if c[0] == 'StopMove' and c[2] > 1000.6] == [], r.calls


def test_human_stop_after_gesture_still_needs_joint_stop():
    r = Replay()
    assert r.act('Stretch', 'gesture') == ('SUCCEEDED', 'SDK_ACCEPTED')
    r.dq = .25   # 12/09: 서 있는 흔들림 0.20 안 (0.14 등) 은 정지 확인 · 그 위 관절 움직임은 그대로 막음
    r.code = 100
    r.go(2.5)
    r.frame('stop', cause='user_stop', stop_ref=5)
    r.go(.5)
    r.frame('unlock', lease_id='fake-lease', stop_gen=r.session.core.stop_gen)
    r.go(.25)
    assert r.session.core.latch
