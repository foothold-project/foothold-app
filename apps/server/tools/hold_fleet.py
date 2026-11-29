"""담당 화면처럼 잠금을 풀어 두고 조종권을 쥐고 있기 (app-lx 11/28 18:5x, 팀장 결정 18:31 「데모 여덟 대 잠금 풀고 임무」).

왜: 조종권을 놓으면 서버가 스스로 잠근다 (설계). 예약 실행은 잠긴 로봇을 풀지 않고 (SF-02), 사람이 풀어 둔 채
쥐고 있는 로봇만 RUN lease 로 넘겨받아 서버 자신의 STOP 만 푼다. 그래서 칸 사이에는 담당 계정이 쥐고 있어야 한다.
하는 일 (로봇마다, 기존 화면 WS 만): 도는 run 이 없고 아무도 안 쥐었으면 lease.take → 잠겨 있으면 unlock →
1 초마다 0 축 cmd (화면 심장 박동과 같음, 움직이지 않음). 예약 실행이 넘겨받으면 놓아 두고, run 이 끝나 서버가
다시 잠그면 다시 쥐고 푼다. 사람 STOP (stop_ref 바뀜) · safety_reason 이 있으면 그 로봇은 풀지 않고 멈춘다.
끝: HOLD_FLEET_STOP 파일이 생기면 모두 놓고 끝. 실기 로봇은 다루지 않는다 (fleet8.json 시뮬만).
실행할 때 이 파일을 api.py와 runs/가 있는 시연 작업 폴더에 둔다.
11/28 23:4x (app-lx 요청): 앱 토큰은 900 초라 15 분마다 서버가 WS 를 닫고 (screen_auth_revoked) 도는 임무가
PAUSED 되었다. 이제 만료 60 초 전에 /auth/refresh 로 같은 세션을 늘린다. 서버의 WS 권한 확인은 토큰이 아니라
세션 id 의 expires_at 을 읽으므로 (realtime.py access · load_policy_batch) 열린 WS 와 조종권이 그대로 이어진다.
갱신이 실패하면 전처럼 놓고 새로 로그인해 다시 붙는다. 사람 STOP (latch_reason USER_STOP 또는 run 의
wait_reason STOPPED_BY_USER) 인 로봇은 잡지도 풀지도 이어 가지도 않는다. 그 밖의 PAUSED 임무는 잡고 resume.
  python hold_fleet.py K-01 K-02 ...   사건은 stdout 한 줄씩 · runs/hold_fleet.jsonl
11/29 00:5x (팀장 00:33 · 조정 00:50 「시안 u5_1 이 곧 앱」): 8 칸 = 실기 Go2 X · 시뮬 K-08 · 데모 K-02~07.
임무는 hold_missions.json 의 K-08 (시뮬 · 공정 순찰 A) · K-02 · K-03 · K-05 · K-07 (데모, 팀장 01:07 K-07 야간 순찰) 만. K-04 (충전) ·
K-06 (점검, 일정 MAINTENANCE) · K-01 (8 칸 밖, 지우지 않음) 은 임무 없이 쥐고만 있는다 (놓으면 서버가 잠가 칸이 빨갛게 된다).
충전 · 점검 표시는 서버 가용 state 가 정한다 (이 파일은 손대지 않음).
"""
import json, os, sys, threading, time
from datetime import datetime
from uuid import uuid4
from websockets.sync.client import connect
from api import Api, BASE

fleet = {r['name']: r for r in json.load(open('runs/fleet8.json'))}
log = open('runs/hold_fleet.jsonl', 'a')
lock = threading.Lock()
MISSIONS = json.load(open('runs/hold_missions.json'))  # 로봇 이름 -> 시나리오 · 배정 (factory_missions --create 결과)
IDLE = (None, 'DONE', 'COMPLETED', 'FAILED', 'CANCELED', 'ABORTED', 'SKIPPED')  # COMPLETED: 11/28 23:5x K-03 이 빠져 손 안 댐
SCREEN = str(uuid4())
from api import accounts
TOKEN_S, RENEW_BEFORE, RESUME_EVERY = 900, 60, 10  # 앱 토큰 수명 (api.py login 900 s, refresh 15 min)
HUMAN_BACKOFF = 600  # 팀장 11/29 13:58: 사람이 쥔 로봇은 그 뒤 10 분 동안 잡지도 · 이어 가지도 · 새로 시작하지도 않는다
START_COOLDOWN = 30.
START_RETRY_DELAY = .15
# These explicit failures come from the screen gate before delivery to the agent.
START_RETRY_REPLIES = frozenset({'POLICY_STALE', 'ROBOT_AUTH_PENDING', 'SERVER_BUSY', 'RUN_MOVING'})


class Auth:
    """앱 로그인 (client=app) 하나: access · refresh 토큰과 만료 시각. 값은 출력하지 않는다."""
    def __init__(self, role, clock=time.monotonic):
        self.role, self.clock = role, clock
        self.api = Api.__new__(Api); self.api.token = None
        a = accounts()
        got = self.api.call('POST', '/api/v1/auth/login',
                            {'username': a[role + '_USER'], 'password': a[role + '_PASS'], 'client': 'app'})
        self._take(got)

    def _take(self, got):
        self.api.token, self.refresh_token = got['access_token'], got['refresh_token']
        self.expires = self.clock() + TOKEN_S

    @property
    def token(self):
        return self.api.token

    def due(self):
        return self.clock() >= self.expires - RENEW_BEFORE

    def renew(self):
        """같은 세션 행의 토큰을 바꾸고 expires_at 을 15 분 늘린다 (api.py refresh). 열린 WS 는 세션 id 로 이어진다."""
        old, self.api.token = self.api.token, None
        try:
            self._take(self.api.call('POST', '/api/v1/auth/refresh', {'refresh_token': self.refresh_token}))
        except Exception:
            self.api.token = old
            raise

    def call(self, *args, **kw):
        return self.api.call(*args, **kw)


def user_stopped(st):
    """사람이 누른 STOP: 서버가 잠금 까닭을 USER_STOP 으로 주거나, 임무가 STOPPED_BY_USER 로 멈춤."""
    return st.get('latch_reason') == 'USER_STOP' or (st.get('run') or {}).get('wait_reason') == 'STOPPED_BY_USER'


def person_holds(h, me):
    """hold_fleet 계정이 아닌 사람 (USER) 이 조종권을 쥠. 회수 · 요청 허가 모두."""
    return h.get('holder_type') == 'USER' and (h.get('user') or {}).get('id') != me


def quiet(human_at, now):
    """사람이 쥔 뒤 HUMAN_BACKOFF 안: 놓였거나 돌려받아도 그 로봇은 손대지 않는다."""
    return human_at is not None and now - human_at < HUMAN_BACKOFF


def may_take(st, mine, holder, now, asked, human_at=None):
    run = (st.get('run') or {}).get('status')
    return (not quiet(human_at, now) and not mine and holder is None and (run in IDLE or run == 'PAUSED') and not user_stopped(st)
            and now - asked > 5)


def may_unlock(st, mine, unlocked_for):
    return bool(mine and st.get('latched') and unlocked_for != mine and not user_stopped(st))


def already_unlocked(st, mine, unlocked_for):
    """쥔 로봇이 이미 풀려 있음 (11/29 묶음 c: 시뮬은 켜질 때 잠기지 않음). 풀 것 없이 이 조종권으로 푼 것과 같이 본다.
    사람 STOP 은 잠긴 채라 여기 오지 않는다."""
    return bool(mine and st.get('latched') is False and unlocked_for != mine and not user_stopped(st))


def may_resume(st, mine, unlocked_for, now, resumed):
    run = st.get('run') or {}
    return bool(mine and unlocked_for == mine and st.get('latched') is False and run.get('status') == 'PAUSED'
                and run.get('run_id') and not user_stopped(st) and now - resumed >= RESUME_EVERY)


def may_abort(st, mine, unlocked_for, has_mission, aborted):
    """임무 없는 로봇 (hold_missions.json 밖) 에 도는 · 멈춘 임무가 있으면 한 번 거둔다 (조정 00:54 「K-07 임무 전」).
    이 조종권으로 푼 뒤만, 사람 STOP 은 손대지 않는다. 시뮬 에이전트는 abort 를 CANCELED 로 받고 잠그지 않고 선다."""
    run = st.get('run') or {}
    return bool(not has_mission and mine and unlocked_for == mine and run.get('run_id') and run.get('status') not in IDLE
                and run['run_id'] not in aborted and not user_stopped(st))


def on_relatch(st):
    """이 조종권으로 푼 뒤 다시 잠김. 사람 STOP 이면 손 뗌, 그 밖 (임무 실패 · 시간 초과 뒤 서버 잠금 OTHER 등) 은 다시 푼다.
    11/28 23:41 K-01 · K-02 · K-05 NAV_TIMEOUT 뒤 latch_reason OTHER 에 손 떼고 thread 가 끝났다 (위 머리글 뜻과 어긋남).
    잠금 까닭이 아직 안 온 프레임 (latch_reason 없음) 은 사람 STOP 일 수도 있어 기다린다 ('wait')."""
    if user_stopped(st):
        return 'leave'
    return 'unlock again' if st.get('latch_reason') else 'wait'


def emit(name, what, **f):
    row = dict(at=time.strftime('%H:%M:%S'), timestamp=datetime.now().astimezone().isoformat(timespec='milliseconds'),
               name=name, what=what, **f)
    with lock:
        print(row['at'], name, what, json.dumps(f, ensure_ascii=False) if f else '', flush=True)
        log.write(json.dumps(row, ensure_ascii=False) + '\n'); log.flush()


def hold(name):
    r = fleet[name]; rid = r['robot_id']; me = None; a = None
    while not os.path.exists('HOLD_FLEET_STOP'):
        try:
            if a is None or a.due():
                a = Auth(r['owner'])
            me = me or a.call('GET', '/api/v1/me').get('id')
            with connect(BASE.replace('http:', 'ws:') + '/api/v1/ws',
                         additional_headers={'authorization': 'Bearer ' + a.token}) as ws:
                n = [0]

                def send(t, **f):
                    n[0] += 1
                    m = {'t': t, 'id': f'{name}-{n[0]}', **f}
                    if t != 'sub': m['robot'] = rid
                    if n[0] == 1: m['proto'] = 'fh-rt/1'
                    ws.send(json.dumps(m))
                    return m['id']

                send('sub', robots=[rid], streams=['state'])
                st, holder, mine, seq, beat, asked, unlocked_gen, unlocked_for = {}, None, None, 0, 0., 0., None, None
                start_at, start_request, start_run, start_phase = float('-inf'), None, None, None
                retried_preparing, start_result = False, None
                resumed, aborted, human_at = float('-inf'), set(), None
                while not os.path.exists('HOLD_FLEET_STOP'):
                    try:
                        f = json.loads(ws.recv(timeout=.2)); f = f.get('_delivery', f)
                    except TimeoutError:
                        f = None
                    now = time.monotonic()
                    if f and f.get('t') == 'reply' and start_request and f.get('id') == start_request:
                        code = (f.get('error') or {}).get('code')
                        emit(name, 'run.start.reply', request_id=start_request, run_id=start_run,
                             ok=f.get('ok'), code=code)
                        start_request = None
                        if f.get('ok') is False and code in START_RETRY_REPLIES:
                            start_at = now + START_RETRY_DELAY
                    if f and f.get('t') == 'reply' and not f.get('ok') and str(f.get('id', '')).startswith(name + '-'):
                        emit(name, 'refused', reply=json.dumps(f, ensure_ascii=False)[:300])
                    if f and f.get('robot') == rid:
                        if f.get('t') == 'state':
                            st = f
                            reported = st.get('run') or {}
                            phase = reported.get('status')
                            result = st.get('run_result') or {}
                            if start_run and result.get('run_id') == start_run and result != start_result:
                                start_result = result
                                emit(name, 'run.start.agent', run_id=start_run, request_id=result.get('request_id'),
                                     status=result.get('status'), code=result.get('code'))
                            if start_run and reported.get('run_id') == start_run and phase != start_phase:
                                start_phase = phase
                                failure = reported.get('fail_code')
                                if phase in ('PREPARING', 'MOVING', 'FAILED', 'COMPLETED'):
                                    emit(name, 'run.start.state', run_id=start_run, status=phase, code=failure)
                                if phase == 'COMPLETED':
                                    start_at, retried_preparing = now, False
                                elif phase == 'FAILED' and failure in ('PLAN_UNAVAILABLE', 'NAV_UNAVAILABLE') and not retried_preparing:
                                    # The accepted start did not load a usable plan. Try once on a new run ID.
                                    start_at, retried_preparing = now + START_RETRY_DELAY, True
                        elif f.get('t') == 'lease':
                            h = f.get('holder') or {}
                            ours = h.get('holder_type') == 'USER' and (h.get('user') or {}).get('id') == me
                            new = f.get('lease_id') if ours else None
                            if person_holds(h, me):
                                if human_at is None or not quiet(human_at, time.monotonic()):
                                    emit(name, 'person holds, backing off', seconds=HUMAN_BACKOFF)
                                human_at = time.monotonic()
                            if mine and not new:
                                emit(name, 'handed', holder=h.get('holder_type'))
                            holder, mine = h.get('holder_type'), new
                            if mine: emit(name, 'held', lease=mine[:8])
                    run = (st.get('run') or {}).get('status')
                    if a.due():
                        try:
                            a.renew(); emit(name, 'renewed')
                        except Exception as exc:
                            # 갱신 못 함: 전처럼 놓고 새 로그인으로 다시 붙는다 (아래 release · 바깥 고리).
                            emit(name, 'renew failed', error=type(exc).__name__); a = None; break
                    if st.get('connection') != 'ONLINE':
                        continue
                    if st.get('safety_reason'):
                        emit(name, 'stop: safety', reason=st.get('safety_reason')); time.sleep(5); continue
                    if holder == 'USER' and not mine:
                        human_at = now  # 사람이 쥐고 있는 동안 내내 갱신: 놓은 때부터 10 분
                    calm = not quiet(human_at, now)  # 사람이 쥔 뒤 10 분: 0 입력 심장 박동만, 잡기 · 재개 · 시작 없음
                    if may_take(st, mine, holder, now, asked, human_at):
                        send('lease.take'); asked = now
                    if mine and st.get('latched') and unlocked_for == mine and unlocked_gen is not None and st.get('stop_gen') != unlocked_gen:
                        # 이 조종권으로 한 번 푼 뒤 다시 잠김. 사람 STOP 만 풀지 않고 손 뗌, 그 밖은 다시 푼다 (on_relatch).
                        what = on_relatch(st)
                        if what == 'leave':
                            emit(name, 'stop: relatched while held, leaving it latched', stop_gen=st.get('stop_gen'), reason=st.get('latch_reason'))
                            send('lease.release'); time.sleep(.5); return
                        if what == 'unlock again':
                            emit(name, 'relatched (not a person), unlocking again', stop_gen=st.get('stop_gen'), reason=st.get('latch_reason'))
                            unlocked_for = unlocked_gen = None
                    if already_unlocked(st, mine, unlocked_for):
                        unlocked_for, unlocked_gen = mine, st.get('stop_gen')
                        emit(name, 'already unlocked', stop_gen=st.get('stop_gen'))
                    if may_unlock(st, mine, unlocked_for):
                        send('unlock', lease_id=mine, stop_gen=st['stop_gen']); unlocked_for, unlocked_gen = mine, None
                        emit(name, 'unlock', stop_gen=st.get('stop_gen'))
                    if mine and unlocked_for == mine and st.get('latched') is False:
                        unlocked_gen = st.get('stop_gen')
                    if may_abort(st, mine, unlocked_for, name in MISSIONS, aborted):
                        aborted.add(st['run']['run_id'])
                        send('run.control', lease_id=mine, run_id=st['run']['run_id'], screen_id=SCREEN, op='abort')
                        emit(name, 'run.abort (no mission)', run_id=st['run']['run_id'][:8], status=st['run'].get('status'))
                    if calm and name in MISSIONS and may_resume(st, mine, unlocked_for, now, resumed):
                        resumed = now; seq += 1; beat = now
                        send('cmd', lease_id=mine, seq=seq, axes=[0, 0, 0])  # 재개 관문: 0.3 s 안의 0 입력 (ScenarioRun._safe)
                        send('run.control', lease_id=mine, run_id=st['run']['run_id'], screen_id=SCREEN, op='resume')
                        emit(name, 'run.resume', run_id=st['run']['run_id'][:8], wait=st['run'].get('wait_reason'))
                    mission = MISSIONS.get(name)
                    loc = st.get('location') or {}
                    if (calm and mission and mine and unlocked_for == mine and st.get('latched') is False and run in IDLE
                            and now >= start_at and not user_stopped(st) and loc.get('floor_id') and loc.get('map_version_id')):
                        start_at, start_run = now + START_COOLDOWN, str(uuid4())
                        start_phase = start_result = None
                        start_request = send('run.start', lease_id=mine, run_id=start_run, screen_id=SCREEN,
                                             scenario_id=mission['scenario_id'], scenario_version=mission['scenario_version'],
                                             assignment_id=mission['assignment_id'], floor_id=loc['floor_id'],
                                             map_version_id=loc['map_version_id'])
                        emit(name, 'run.start', request_id=start_request, run_id=start_run, scenario=mission['name'], after=run)
                    if mine and now - beat >= 1:
                        seq += 1; beat = now
                        send('cmd', lease_id=mine, seq=seq, axes=[0, 0, 0])
                if mine:
                    send('lease.release'); time.sleep(.5)
        except Exception as exc:
            emit(name, 'reconnect', error=type(exc).__name__)
            time.sleep(5)
    emit(name, 'end')


if __name__ == '__main__':
    threads = [threading.Thread(target=hold, args=(n,), daemon=True) for n in sys.argv[1:]]
    for thread in threads: thread.start()
    for thread in threads: thread.join()
