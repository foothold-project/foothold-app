"""START C++ 실행기와 같은 기기 안 (127.0.0.1 UDP) 앱 입력 길. 규약: runner_cpp/APP-MOVES.md

보내는 것: 키 한 번 {seq, key, action, request_id} · 속도 {seq, vx, vy, wz} (연결 프로그램 출력 주기마다, 0 포함).
  앱 STOP (operator stop) 동안은 속도 대신 {seq, stop: 1, id} 를 출력 주기마다, 잠금 풀기 뒤 {seq, stop: 0, id} 를
  실행기 응답 stopped=false 가 올 때까지. id 는 그 STOP 의 번호라 더 새 STOP 뒤의 옛 해제는 버린다 (양쪽 다).
  모든 묶음에 token: 실행기가 시작 때 만든 0600 파일 (TOKEN_FILE) 값. 값은 기록에 남기지 않는다.
받는 것: 실행기 응답 {seq, result, reason?, request_id?, phase, remote, stopped}. 응답이 없으면 키 요청은 RUNNER_SENT 그대로.
seq 는 CLOCK_MONOTONIC ns (같은 기기라 실행기가 0.5 초 넘은 묶음을 버린다).
"""
import json
import math
import os
import socket
import stat
import threading
import time
from collections import OrderedDict

PORT_ENV = 'FH_START_MOVE_PORT'
STATUS_MAX_AGE_S = .20
MAX_BYTES = 512
ACK_MAX_BYTES = 2048          # obs45 이 실린 응답 (45 수 x 최대 12 자) 까지 받는다
OBS_MAX_AGE_S = .20           # HiPAN 관측 (obs45) 이 이보다 낡으면 없음 (policy/hipan.py 는 격자로 돌아감)
RESULTS = frozenset({'STARTED', 'IGNORED', 'ACCEPTED'})
PHASES = frozenset({'high', 'acquiring', 'standing_up', 'policy', 'sitting', 'dog_sitting', 'moving',
                    'damping', 'returning', 'recovering', 'unknown'})
REASONS = frozenset({'phase', 'remote', 'busy', 'not_stopped', 'stopped', 'stale'})
# 정책 중 어느 저수준 정책인지 (칩 start · ame2, lead 11/30 23:29). 칸이 없거나 모르는 이름이면 None (모름, 팀장 12/01 00:30).
# 모르는 이름은 그 칸만 버리고 응답의 나머지 (stopped · 요청 회신) 는 받는다 (reviewer).
POLICIES = frozenset({'start', 'ame2'})
TOKEN_FILE = '/tmp/foothold-start-app.token'   # runner_cpp app_input.hpp app_token_path
REASONS |= {'not_loaded', 'no_map_source', 'pose_stale', 'map_stale', 'depth_stale'}


def port_from(env=os.environ):
    port = env.get(PORT_ENV, '')
    return int(port) if port.isdigit() and 1024 <= int(port) <= 65535 else None


class RunnerLink:
    def __init__(self, port, *, now=time.monotonic):
        self.port, self.now = port, now
        self._lock = threading.Lock()
        self._seq = 0
        self._sent = OrderedDict()   # seq -> request_id (키 묶음만 · 응답 짝 확인용)
        # seq -> 보낸 때. 응답의 실행기 상태는 그 요청을 보낸 때보다 새롭다고 볼 수 없다: 늦게 온 옛 응답을 받은 때로
        # 새것처럼 쓰면 3 초 묵은 policy 자세로 잠금 중 앉기 키가 나갔다 (final9c · Codex START2 막음 1)
        self._sent_at = OrderedDict()
        self._acks = []
        self._status = None
        self._unknown_policy = None   # 마지막으로 기록한 모르는 정책 이름 (바뀔 때만 다시 기록)
        self._stop_id = 0     # 보낸 STOP 중 가장 새 번호 (그보다 옛 해제는 보내지 않는다)
        self._token = None    # ((st_dev, st_ino, st_mtime_ns), 값)
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(('127.0.0.1', 0))
        self.sock.setblocking(False)

    @classmethod
    def configured(cls, env=os.environ, **kw):
        port = port_from(env)
        return None if port is None else cls(port, **kw)

    def _read_token(self):
        """실행기 세션 토큰. 내 계정 · 0600 파일만 믿는다 (아니면 OSError: 아무것도 보내지 않음)."""
        fd = os.open(TOKEN_FILE, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                    or info.st_mode & 0o077):
                raise PermissionError('runner token file must be 0600 and mine')
            key = (info.st_dev, info.st_ino, info.st_mtime_ns)
            if self._token is None or self._token[0] != key:
                value = os.read(fd, 129).decode('ascii').strip()
                if not value or len(value) > 128:
                    raise PermissionError('runner token file empty')
                self._token = (key, value)
            return self._token[1]
        finally:
            os.close(fd)

    def _send(self, body):
        with self._lock:
            token = self._read_token()
            self._seq = max(self._seq + 1, time.monotonic_ns())
            self._sent_at[self._seq] = self.now()
            while len(self._sent_at) > 256:
                self._sent_at.popitem(last=False)
            body = dict(seq=self._seq, token=token, **body)
            self.sock.sendto(json.dumps(body, separators=(',', ':')).encode(), ('127.0.0.1', self.port))
            return self._seq

    def key(self, key, action, request_id):
        """키 한 번. 소켓 오류는 OSError 로 올린다 (부르는 쪽이 RUNNER_SEND_FAILED)."""
        seq = self._send(dict(key=key, action=action, request_id=request_id))
        with self._lock:
            self._sent[seq] = request_id
            while len(self._sent) > 64:
                self._sent.popitem(last=False)
        return seq

    def velocity(self, velocity):
        """출력 주기마다 한 번. 실패는 삼킨다: 실행기 응답이 끊겨 상태가 낡으면 화면 조종이 막힌다 (닫힌 쪽)."""
        value = (float(velocity[0]), float(velocity[1]), float(velocity[2]))
        try:
            self._send(dict(vx=value[0], vy=value[1], wz=value[2]))
        except OSError:
            return
        # 실제로 내보낸 마지막 속도: 동작 키는 0 이 나간 뒤에만 (actions.runner · Codex VERIFY-SIT-4 막음 1)
        self.sent_velocity = value

    def goal(self, x, y, yaw):
        """AME-2 실행기의 로컬 goal 패킷 (odom m · rad). 앱 목표점은 이 패킷 대신 Core의 속도 관문을 사용한다."""
        values = (float(x), float(y), float(yaw))
        if not all(math.isfinite(v) for v in values) or max(abs(values[0]), abs(values[1])) > 10000 or abs(values[2]) > 2 * math.pi:
            raise ValueError('goal outside odom range')
        return self._send(dict(t='goal', x=values[0], y=values[1], yaw=values[2]))

    def request_obs(self):
        """HiPAN 관측 요청 {t: obs} (움직이지 않음). 응답의 obs45 는 hipan_obs() 로 읽는다. 실패는 삼킨다."""
        try:
            self._send(dict(t='obs'))
        except OSError:
            pass

    def hipan_obs(self):
        """마지막 obs45 (START 관측 앞 45 칸, 실행기가 100 ms 안 걸음 것만 싣는다) 와 받은 시각, 낡거나 없으면 None."""
        with self._lock:
            o = getattr(self, '_obs', None)
            return o if o is not None and 0 <= self.now() - o[1] <= OBS_MAX_AGE_S else None

    def stop(self, on, stop_id):
        """앱 STOP 묶음 {stop: 1, id} (리모컨 막대보다 앞섬) · 해제 {stop: 0, id}. 실패는 velocity 처럼 삼킨다.
        더 새 STOP 을 이미 보냈으면 옛 해제는 보내지 않는다 (참이면 보냄)."""
        with self._lock:
            if on:
                self._stop_id = max(self._stop_id, stop_id)
            elif stop_id < self._stop_id:
                return False
        try:
            self._send(dict(stop=1 if on else 0, id=stop_id))
        except OSError:
            return False
        return True

    def poll(self):
        while True:
            try:
                raw, peer = self.sock.recvfrom(ACK_MAX_BYTES + 1)
            except (BlockingIOError, InterruptedError):
                return
            except OSError:
                return   # 실행기 포트가 닫혀 있으면 ICMP 거부가 여기로 온다
            if peer != ('127.0.0.1', self.port) or len(raw) > ACK_MAX_BYTES:
                continue
            self._feed(raw)

    def _feed(self, raw):
        try:
            msg = json.loads(raw)
            seq, result, phase, remote = msg['seq'], msg['result'], msg['phase'], msg['remote']
            stopped = msg['stopped']
            reason, request_id, policy = msg.get('reason'), msg.get('request_id'), msg.get('policy')
            if (type(seq) is not int or result not in RESULTS or phase not in PHASES or type(remote) is not bool
                    or type(stopped) is not bool or (reason is not None and reason not in REASONS)):
                return
        except (ValueError, TypeError, KeyError):
            return
        if policy is not None and not (type(policy) is str and policy in POLICIES):   # list · dict 도 모름으로
            unknown = policy if isinstance(policy, str) and len(policy) <= 32 else '?'
            if unknown != self._unknown_policy:
                import logging
                logging.getLogger(__name__).warning('GO2_GAIT_UNKNOWN policy=%r', unknown)
            self._unknown_policy, policy = unknown, None
        else:
            self._unknown_policy = None
        with self._lock:
            if seq > self._seq:
                return   # 보낸 적 없는 번호
            sent_at = self._sent_at.get(seq)
            if sent_at is not None and (self._status is None or seq > self._status['seq']):   # 늦게 온 옛 응답이 새 잠금 상태를 덮지 않게
                # 나이는 그 요청을 보낸 때부터. 보낸 기록 (최근 256 개) 에서 밀려난 요청의 응답은 그만큼 오래된 것이라
                # 상태로 쓰지 않는다 (Codex ROBOT3: 256 개 뒤 5.12 초 된 policy 응답이 받은 때로 채택돼 STOP 중 앉기 키 → 기립)
                self._status = dict(phase=phase, remote=remote, stopped=stopped, seq=seq,
                                    received=min(self.now(), sent_at), policy=policy)
            if 'obs45' in msg:
                obs = msg['obs45']
                ok = (isinstance(obs, list) and len(obs) == 45
                      and all(type(v) in (int, float) and math.isfinite(v) for v in obs))
                self._obs = (tuple(float(v) for v in obs), self.now()) if ok else None
            if request_id is not None and self._sent.get(seq) == request_id:
                del self._sent[seq]
                self._acks.append(dict(request_id=request_id, result=result, reason=reason, phase=phase, stopped=stopped))

    def status(self):
        """마지막 응답의 실행기 상태 (0.2 초 안) 또는 None."""
        with self._lock:
            s = self._status
            return dict(s) if s is not None and 0 <= self.now() - s['received'] <= STATUS_MAX_AGE_S else None

    def take_acks(self):
        with self._lock:
            acks, self._acks = self._acks, []
            return acks

    def close(self):
        self.sock.close()
