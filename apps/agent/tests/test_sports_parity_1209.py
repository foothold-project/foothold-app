"""팀장 12/09 01:05: Sports 의 행동 명령 · 방향키 이동 출력은 d055cf3f3 와 같아야 한다. 같은 입력 (Sports 100 · 몸 멈춤 표본)
에서 순정 SDK 호출 (정상 · 비상 길) 차례와 Move 속도를 d055cf3f3 에서 뽑은 기대값 (SPORTS_GOLDEN) 과 맞춘다.
기대값 sports_parity_d055cf3f3.json 은 d055cf3f3 사본에서 이 파일의 scenario() 를 돌려 뽑았다 (StopMove 포함 그대로 같아야 함).
12/09 23:0x (악수 뒤집힘 · 팀장 12/09 00:50 「로봇을 멈추는 것은 사람 STOP 뿐」): Hello · Heart · Stretch 뒤 1006 중 비상 길 StopMove
하나 (d055cf3f3 에 있던 몸짓 중 에이전트 정지) 만 기대값에서 뺐다. 방향키 Move · 동작 앞 StopMove · Sit 은 그대로."""
import json, os

from test_stock_classic_final9c import Replay

ACTIONS = ('Hello', 'Heart', 'Stretch', 'Sit')


def scenario():
    import test_go2_server_drive as drive
    now, sink, normal, emergency, session, client, measured, frame = drive.rig()
    for axes in ((1.5, 0., 0.), (0., 0., .5), (1.5, 1., 0.), (0., 1., 0.), (-1.5, 0., 0.), (1.5, 0., -.5), (0., 0., 0.)):
        drive.hold_for(now, sink, session, measured, frame, axes, seconds=1.)
    out = {'drive': [[c[0], [round(x, 6) for x in c[1]]] for c in normal.calls],
           'drive_emergency': [c[0] for c in emergency.calls]}
    r = Replay(code=100)
    for i, action in enumerate(ACTIONS):
        r.code = 100; r.mode = 0; r.height = .32
        r.normal.calls.clear(); r.emergency.calls.clear(); r.calls.clear()
        out[action] = list(r.act(action, f'a{i}'))
        r.go(2.5)
        out[action + ':normal'] = [c[0] for c in r.normal.calls]
        out[action + ':replay'] = [c[0] for c in r.calls]
        r.frame('unlock', lease_id='fake-lease', stop_gen=r.session.core.stop_gen)
        r.go(.5)
    return out


def test_sports_drive_and_actions_match_d055cf3f3():
    with open(os.path.join(os.path.dirname(__file__), 'sports_parity_d055cf3f3.json')) as f:
        golden = json.load(f)
    got = json.loads(json.dumps(scenario()))
    assert got == golden   # 방향키 Move 속도 · 행동 명령 SDK 호출 (StopMove 포함) 차례 그대로


if __name__ == '__main__':
    print(json.dumps(scenario(), ensure_ascii=False))
