"""Fixed-version scenario data and fail-closed single-floor plan validation."""
from foothold_agent import USER_AGENT
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import math
from urllib.request import Request
from urllib.parse import urlsplit
from urllib.error import HTTPError, URLError
import json

from foothold_agent.phone.tickets import uuid


FETCH_TIMEOUT_S = 10.  # per attempt; the run stays PREPARING (motion ZERO) while it waits
FETCH_ATTEMPTS = 3     # first try + 2 retries on no reply (never on an HTTP answer)
FETCH_BUDGET_S = 30.   # whole fetch wall clock, retries and waits included
FETCH_JITTER_S = (.2, 1.)  # random wait x attempt before a retry: robots that lost the same reply do not return together


def plan_from_data(data, request, support=None, *, real=False):
    try:
        if data['id'] != request['scenario_id'] or type(data['number']) is not int or data['number'] != request['scenario_version']:
            raise ValueError('PLAN_UNAVAILABLE')
        points = data['waypoints']
        if not isinstance(points, list) or not 1 <= len(points) <= 200:
            raise ValueError('PLAN_UNAVAILABLE')
        finish = data['finish']
        mode = finish['mode']
        if mode not in ('STAY', 'RETURN_TO_START', 'GO_TO') or (mode == 'GO_TO') != (finish.get('target') is not None):
            raise ValueError('PLAN_UNAVAILABLE')
        proofs = data.get('map_proofs')
        if not isinstance(proofs, list) or len(proofs) != 1 or not isinstance(proofs[0], dict):
            raise ValueError('MAP_VERSION_MISMATCH')
        if 'rehearsal_source' in data:
            keys = ('floor_id', 'map_version_id')
            twin = {k: proofs[0][k] for k in keys}
            expected = twin if request.get('start_reason') == 'ROUTE_RECOVERY' else data['rehearsal_source']
            if (data.get('run_contract') != 'scenario/2'
                    or expected != {k: request[k] for k in keys}
                    or any(uuid(value) != value for value in twin.values())):
                raise ValueError('MAP_VERSION_MISMATCH')
            # Motion and reports use the twin. A recovery already names the
            # twin pinned by the failed run.
            request = {**request, **twin}
        all_points = points + ([finish['target']] if mode == 'GO_TO' else [])
        for p in all_points:
            if p['floor_id'] != request['floor_id']:
                raise ValueError('FLOOR_TRANSITION_UNSUPPORTED')
            if p['map_version_id'] != request['map_version_id']:
                raise ValueError('MAP_VERSION_MISMATCH')
            if not all(type(p.get(k, 0. if k == 'yaw' else None)) in (float, int) and math.isfinite(p.get(k, 0. if k == 'yaw' else None)) for k in ('x', 'y', 'yaw')):
                raise ValueError('PLAN_UNAVAILABLE')
        from .map_proof import validate_proof, VerifiedPlan
        validate_proof(proofs[0], request, real=real)
        executable = data.get('run_contract') == 'scenario/2'
        if ('run_contract' in data or real) and not executable:
            raise ValueError('PLAN_UNAVAILABLE')
        revision = data.get('execution_capability_revision')
        if executable:
            if support is None:
                raise ValueError('EXECUTION_UNAVAILABLE')
            support.require([], revision)
        elif revision is not None:
            raise ValueError('PLAN_UNAVAILABLE')
        goals = []
        for idx, p in enumerate(points):
            if uuid(p['mission_id']) != p['mission_id'] or type(p['mission_version']) is not int or p['mission_version'] < 1 or not isinstance(p['mission_name'], str):
                raise ValueError('PLAN_UNAVAILABLE')
            goals.append({k: deepcopy(p.get(k, 0. if k == 'yaw' else None)) for k in
                          ('waypoint_ref', 'x', 'y', 'yaw', 'mission_id', 'mission_version', 'mission_name')})
            goals[-1]['idx'] = idx
            if executable:
                logs = getattr(support, 'log_uploader', None) is not None
                steps, required = validate_steps(p, battery_log=support.battery_sample is not None,
                                                 operator_confirm=support.operator_poll is not None,
                                                 file_logs=(('lidar',) if logs and getattr(support, 'lidar_sample', None) is not None else ())
                                                 + (('rgb',) if logs else ()),
                                                 gait=getattr(support, 'gait', None) is not None,
                                                 gas=bool(getattr(support, 'gas_virtual', False)))
                support.require(required, revision)
                goals[-1].update(mission_steps=steps, required_capabilities=required)
        end = deepcopy(points[0] if mode == 'RETURN_TO_START' else finish.get('target'))
        plan = VerifiedPlan(segments=[{'floor_id': request['floor_id'], 'map_version_id': request['map_version_id'], 'goals': goals}])
        if real:
            authorization = data['real_authorization']
            keys = {'run_id', 'assignment_id', 'user_id', 'screen_id', 'lease_id'}
            if (not isinstance(authorization, dict) or set(authorization) != keys | {'battery_min_pct', 'max_vx', 'max_wz'}
                    or any(authorization[k] != request[k] for k in keys)
                    or type(authorization['battery_min_pct']) is not int
                    or not 10 <= authorization['battery_min_pct'] <= 90):
                raise ValueError('PLAN_UNAVAILABLE')
            vx, wz = authorization['max_vx'], authorization['max_wz']
            if (type(vx) not in (float, int) or not 0 < vx <= 1.5
                    or type(wz) not in (float, int) or not 0 <= wz <= .5):
                raise ValueError('PLAN_UNAVAILABLE')
            plan.battery_min_pct = authorization['battery_min_pct']
            plan.motion_caps = (vx, wz)
        if executable:
            plan.update(run_contract='scenario/2', execution_capability_revision=revision)
        plan.map_proof = deepcopy(proofs[0])
        charge = data.get('charge_target')
        if charge is not None:
            # 복귀 (11/29): only a charge place on this run's floor and map; anything else is no charge place.
            if (not isinstance(charge, dict) or charge.get('floor_id') != request['floor_id']
                    or charge.get('map_version_id') != request['map_version_id']
                    or not all(type(charge.get(k, 0. if k == 'yaw' else None)) in (float, int)
                               and math.isfinite(charge.get(k, 0. if k == 'yaw' else None)) for k in ('x', 'y', 'yaw'))):
                raise ValueError('PLAN_UNAVAILABLE')
            plan.charge = {k: float(charge.get(k, 0.)) for k in ('x', 'y', 'yaw')}
        return plan, end
    except (KeyError, TypeError, OverflowError):
        raise ValueError('PLAN_UNAVAILABLE') from None


GAITS = ('classic', 'sport', 'start', 'ame2')
GAS_SPOTS = ('normal', 'wastewater', 'loading', 'underground')


def validate_steps(point, *, battery_log=False, operator_confirm=False, file_logs=(), gait=False, gas=False):
    """file_logs: SENSOR_LOG devices this executor records as files (steps.ExecutionSupport log_uploader).
    gait: this executor can switch walking mode (GAIT_SWITCH). gas: it measures virtual gas (GAS_MEASURE, 상위)."""
    steps, required = deepcopy(point['mission_steps']), point['required_capabilities']
    if not isinstance(steps, list) or len(steps) > 100 or not isinstance(required, list):
        raise ValueError('EXECUTION_UNAVAILABLE')
    wanted = set()
    for step in steps:
        if not isinstance(step, dict) or set(step) != {'action', 'params'} or not isinstance(step['params'], dict):
            raise ValueError('EXECUTION_UNAVAILABLE')
        params = step['params']
        if step['action'] == 'WAIT':
            seconds = params.get('seconds', 30)
            if set(params) - {'seconds'} or type(seconds) is not int or not 1 <= seconds <= 3600:
                raise ValueError('EXECUTION_UNAVAILABLE')
            step['params'] = dict(seconds=seconds)
            wanted.add('wait')
        elif step['action'] == 'PHOTO':
            camera = params.get('camera', 'rgb')
            if set(params) - {'camera'} or camera != 'rgb':
                raise ValueError('EXECUTION_UNAVAILABLE')
            step['params'] = dict(camera=camera)
            wanted.add('photo.rgb')
        elif step['action'] == 'SENSOR_LOG' and (battery_log or file_logs):
            device, seconds = params.get('device', 'lidar'), params.get('seconds', 10)
            allowed = (('battery',) if battery_log else ()) + tuple(file_logs)
            if set(params) - {'device', 'seconds'} or device not in allowed or type(seconds) is not int or not 1 <= seconds <= 3600:
                raise ValueError('EXECUTION_UNAVAILABLE')
            step['params'] = dict(device=device, seconds=seconds)
            wanted.add('sensor_log.' + device)
        elif operator_confirm and step['action'] == 'OPERATOR_CONFIRM':
            prompt = params.get('prompt', '계기판 이상 없음?')
            if set(params) - {'prompt'} or not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 500:
                raise ValueError('EXECUTION_UNAVAILABLE')
            step['params'] = dict(prompt=prompt)
            wanted.add('operator_confirm')
        elif gait and step['action'] == 'GAIT_SWITCH':
            name = params.get('gait', 'ame2')
            if set(params) - {'gait'} or name not in GAITS:
                raise ValueError('EXECUTION_UNAVAILABLE')
            step['params'] = dict(gait=name)
            wanted.add('gait.' + name)
        elif gas and step['action'] == 'GAS_MEASURE':
            spot, seconds, rate = params.get('spot', 'normal'), params.get('seconds', 60), params.get('alert_rate', 0.009)
            if (set(params) - {'spot', 'seconds', 'alert_rate'} or spot not in GAS_SPOTS or type(seconds) is not int
                    or not 30 <= seconds <= 300 or type(rate) not in (int, float) or not 0 <= rate <= 1):
                raise ValueError('EXECUTION_UNAVAILABLE')
            step['params'] = dict(spot=spot, seconds=seconds, alert_rate=float(rate))
            wanted.add('gas.virtual')
        else:
            raise ValueError('EXECUTION_UNAVAILABLE')
    if sorted(wanted) != sorted(required) or len(set(required)) != len(required):
        raise ValueError('EXECUTION_UNAVAILABLE')
    return steps, deepcopy(required)


def validate_origin(origin):
    parsed = urlsplit(origin)
    if (not parsed.hostname or (parsed.scheme != 'https' and not (parsed.scheme == 'http' and parsed.hostname in ('127.0.0.1', '::1')))
            or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('', '/')):
        raise ValueError('invalid scenario data origin')
    return origin.rstrip('/')


class ExecutionUnavailable(ValueError):
    def __init__(self, reason):
        super().__init__('EXECUTION_UNAVAILABLE')
        self.reason = reason[:512]


class ScenarioSource:
    """Explicit data-only HTTPS origin. No redirects or token-bearing URL logs."""
    def __init__(self, origin, token, *, support=None, real=False):
        self.origin, self.token = validate_origin(origin), token
        self.support = support
        self.real = real
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='scenario-data')

    def fetch(self, request):
        caps = deepcopy(self.support.advertised) if self.support is not None else None
        def load():
            from .photos import NoRedirect
            from urllib.request import build_opener
            url = self.origin + '/api/v1/agent/scenarios/' + uuid(request['scenario_id']) + '?version=' + str(request['scenario_version'])
            if self.real:
                url += '&run_id=' + uuid(request['run_id'])
            if caps is not None:
                url += '&run_contract=scenario/2&execution_capability_revision=' + str(caps['revision'])
            if request.get('start_reason') == 'ROUTE_RECOVERY':
                url += '&simulation_map_version_id=' + uuid(request['map_version_id'])
            try:
                import random
                import time
                give_up = time.monotonic() + FETCH_BUDGET_S
                for attempt in range(FETCH_ATTEMPTS):
                    if attempt:  # 기다림도 한도 안에서 (12/03 재검토 3 차 3: 한도를 다 쓴 뒤 지터만큼 넘겼다)
                        time.sleep(max(0., min(random.uniform(*FETCH_JITTER_S) * attempt, give_up - time.monotonic())))
                    left = give_up - time.monotonic()
                    if left <= 0:
                        raise URLError(TimeoutError('plan fetch budget spent'))
                    try:
                        with build_opener(NoRedirect).open(Request(url, headers={'User-Agent': USER_AGENT, 'Authorization': 'Bearer ' + self.token}),
                                                           timeout=min(FETCH_TIMEOUT_S, left)) as reply:
                            # 본문도 같은 한도 안에서 (12/03 재검토 2 차 3): 읽기마다 소켓 대기를 남은 시간으로 줄이고
                            # read1 (recv 한 번) 으로 읽는다. read(n) 은 n 바이트를 채울 때까지 recv 를 되풀이해서,
                            # 소켓 timeout 보다 짧은 간격으로 흘러오는 답이면 전체 한도를 넘겨도 멈추지 않았다.
                            sock = getattr(getattr(getattr(reply, 'fp', None), 'raw', None), '_sock', None)
                            read = getattr(reply, 'read1', None) or reply.read
                            raw = b''
                            while len(raw) <= 1048576:
                                left = give_up - time.monotonic()
                                if left <= 0:
                                    raise URLError(TimeoutError('plan fetch budget spent'))
                                # 본문을 다 읽으면 http.client 가 연결을 닫는다 (Content-Length 끝). 닫힌 소켓에
                                # settimeout 을 부르면 EBADF (OSError 9) 라 모든 계획 받기가 PLAN_UNAVAILABLE 이었다
                                # (8830 12/03 21:12 · 실제 HTTP 서버에서만 남. 가짜 reply 시험은 닫지 않음).
                                if getattr(reply, 'isclosed', lambda: False)() is True:
                                    break
                                if sock is not None:
                                    sock.settimeout(min(FETCH_TIMEOUT_S, left))
                                chunk = read(65536)
                                if time.monotonic() > give_up:
                                    raise URLError(TimeoutError('plan fetch budget spent'))
                                if not chunk:
                                    break
                                raw += chunk
                        break
                    except HTTPError:
                        raise  # the server answered: its refusal is final
                    except (URLError, TimeoutError, ConnectionError):
                        # A busy server (8830 12/03 07:20 K-07: no reply in 3 s) is not a missing plan.
                        if attempt + 1 == FETCH_ATTEMPTS or time.monotonic() >= give_up:
                            raise
            except HTTPError as error:
                if error.code == 422:
                    try:
                        body = json.loads(error.read(8193))
                        detail = body.get('error', body)
                        if detail.get('code') == 'EXECUTION_UNAVAILABLE':
                            raise ExecutionUnavailable(detail.get('message', 'Execution unavailable'))
                    except (json.JSONDecodeError, AttributeError, TypeError):
                        pass
                raise
            if len(raw) > 1048576:
                raise ValueError('PLAN_UNAVAILABLE')
            from foothold_agent.phone.tickets import json_object
            return json_object(raw)
        return self.pool.submit(load)
