"""Nonblocking scenario/2 steps. No robot commands, camera readers or disk I/O."""
import base64
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import math
from urllib.error import HTTPError, URLError

from foothold_agent.camera.stream import MAX_BYTES, jpeg_size
from .photos import validate_log_receipt, validate_receipt
from . import gas_virtual

GAIT_SETTLING = ('GAIT_MOVING', 'GAIT_NOT_STANDING')   # 지점에 막 선 몸: 잠깐 뒤 다시 청하면 받는 거절
GAIT_RETRY_S = .5
CONFIRM_SETTLE_S = 1.   # 마감 때 진행 중인 (또는 마지막) 조회의 답을 기다리는 짧은 상한


class PhotoFrameTooLarge(ValueError):
    pass


class ExecutionSupport:
    """Snapshot only on hello; advertised revision is fixed until next hello."""
    def __init__(self, *, camera=None, media=None, now, uploader=None, sim_camera=None, battery_sample=None, operator_poll=None,
                 lidar_sample=None, log_uploader=None, gait=None, gas_virtual=False):
        self.camera, self.media, self.now, self.uploader = camera, media, now, uploader
        self.sim_camera, self.battery_sample = sim_camera, battery_sample
        self.operator_poll = operator_poll
        # SENSOR_LOG lidar/rgb files: lidar_sample() -> (received, media.points header, xyz payload) or None,
        # log_uploader = SensorLogClient. Without both, those keys are never SUPPORTED.
        self.lidar_sample, self.log_uploader = lidar_sample, log_uploader
        # GAIT_SWITCH: gait = object with available() -> [GaitName], request(gait) -> request_id,
        # result(request_id) -> GaitResult dict or None, cancel(). None = the executor cannot switch (never SUPPORTED).
        # GAS_MEASURE: virtual values only (상위 · 가상 값, executor/gas_virtual.py). Only the sim bridge turns it on;
        # the hardware path (ros_bridge) keeps advertising exactly what it did before.
        self.gait, self.gas_virtual = gait, gas_virtual
        self.revision = 0
        self.advertised = None

    def rgb_ready(self):
        if self.sim_camera is not None:
            return self.sim_camera.available
        if self.media is not None and self.media.available('rgb'):
            latest = self.media.latest.get('rgb')
            if latest is not None and 0 <= self.now() - latest[0] <= 1:
                return True
        return (self.camera is not None and not self.camera.closed
                and self.camera.latest is not None and self.camera.received is not None
                and 0 <= self.now() - self.camera.received <= 1)

    def hello(self):
        ready = self.rgb_ready() and self.uploader is not None
        actions = [dict(key='wait', state='SUPPORTED', reason=None),
                   dict(key='photo.rgb', state='SUPPORTED' if ready else 'UNAVAILABLE',
                        reason=None if ready else 'Fresh RGB source or photo storage client unavailable')]
        if self.battery_sample is not None:
            actions.append(dict(key='sensor_log.battery', state='SUPPORTED', reason=None))
        if self.operator_poll is not None:
            actions.append(dict(key='operator_confirm', state='SUPPORTED', reason=None))
        if self.log_uploader is not None and self.lidar_sample is not None:
            actions.append(dict(key='sensor_log.lidar', state='SUPPORTED', reason=None))
        if self.log_uploader is not None and self.rgb_ready():
            actions.append(dict(key='sensor_log.rgb', state='SUPPORTED', reason=None))
        if self.gait is not None:
            available = self.gait.available()
            actions.extend(dict(key='gait.' + g, state='SUPPORTED' if g in available else 'UNAVAILABLE',
                                reason=None if g in available else 'Gait not ready on this robot')
                           for g in ('classic', 'sport', 'start', 'ame2'))
        if self.gas_virtual:
            actions.append(dict(key='gas.virtual', state='SUPPORTED', reason=None))
        if self.advertised is None or self.advertised['actions'] != actions:
            self.revision += 1
        self.advertised = dict(contract='scenario/2', revision=self.revision, actions=actions)
        return deepcopy(self.advertised)

    def require(self, required, revision):
        caps = self.advertised
        if (caps is None or type(revision) is not int or revision != caps['revision']
                or not set(required) <= {a['key'] for a in caps['actions'] if a['state'] == 'SUPPORTED'}):
            raise ValueError('EXECUTION_UNAVAILABLE')

    def frame_after(self, requested):
        oversized = False
        if self.media is not None and self.media.available('rgb'):
            item = self.media.latest.get('rgb')
            if item is not None and requested < item[0] <= self.now() and self.now() - item[0] <= 1:
                encoded = item[1]['jpeg']
                # Media video may exceed the photo API limit. Bound decoding and
                # prefer an existing eligible camera frame instead of uploading it.
                if len(encoded) <= 4 * ((MAX_BYTES + 2) // 3):
                    payload = base64.b64decode(encoded, validate=True)
                    if len(payload) <= MAX_BYTES:
                        return payload, item[1]['captured_at']
                oversized = True
        camera = self.camera
        if (camera is not None and not camera.closed and camera.latest is not None
                and camera.received is not None and requested < camera.received <= self.now()
                and self.now() - camera.received <= 1):
            # Timestamp is the source reception time, never the later upload time.
            captured = datetime.now(timezone.utc).timestamp() - (self.now() - camera.received)
            return base64.b64decode(camera.latest['jpeg'], validate=True), datetime.fromtimestamp(captured, timezone.utc).isoformat()
        if oversized:
            raise PhotoFrameTooLarge('RGB media frame exceeds 65536-byte photo limit; fresh camera frame unavailable')
        return None


class StepRunner:
    def __init__(self, support, *, org, robot, run, waypoint, steps, now,
                 capture_timeout_s=3, upload_timeout_s=4, max_attempts=3, operator_request=None, gas_alert=None,
                 gait_timeout_s=45, unattended=False):
        self.operator_request = operator_request
        self.unattended = unattended        # 일정 칸 (근무조) 실행: 무응답 확인은 「확인 없음」 으로 넘어간다
        self.gas_alert = gas_alert          # (step_idx, RunGasAlert data without run/waypoint) -> None
        self.gait_timeout = gait_timeout_s
        self.gait_retry_at = None
        self.support, self.now = support, now
        self.org, self.robot, self.run, self.waypoint = org, robot, run, waypoint
        self.steps = deepcopy(steps)
        self.capture_timeout, self.upload_timeout, self.max_attempts = capture_timeout_s, upload_timeout_s, max_attempts
        self.results = []
        self.state = 'READY'
        self.generation = 0
        self.future = None
        self.capture = None
        self.confirm_future = self.confirm_settle = None
        self.packet = None
        self.remaining = None
        self.attempts = 0
        self.retry_at = 0
        self.deadline = None

    @property
    def done(self):
        return self.state in ('DONE', 'FAILED')

    def interrupt(self):
        self.generation += 1
        if self.state == 'WAITING':
            self.remaining = max(0, self.deadline - self.now())
        if self.state == 'GAIT' and self.support.gait is not None:
            self.support.gait.cancel()   # a switch never finishes across a pause: it is asked again on resume
        # GAS: an interrupted measure starts its window again from zero (never one window over two stops).
        if not self.done:
            self.state = 'SUSPENDED'
        # Keep a bounded in-flight request and the immutable packet. Never cancel
        # a worker synchronously or consume its result after a generation change.

    def resume(self):
        if self.state == 'SUSPENDED':
            self.state = 'READY'

    def _result(self, code=None, reason=None, receipt=None, *, sensor_log=None, confirmation_id=None, sensor_log_id=None,
                gas=None, gait=None, go_on=False):
        step = self.steps[len(self.results)]
        photo = None if receipt is None else {k: receipt[k] for k in ('photo_id', 'source', 'captured_at', 'sha256')}
        source = step['params'].get('camera', step['params'].get('device'))
        result = dict(step_idx=len(self.results), action=step['action'], source=source,
                      status='FAILED' if code else 'SUCCEEDED', failure_code=code,
                      failure_reason=reason, photo=photo)
        if sensor_log is not None:
            result['sensor_log'] = sensor_log
        if confirmation_id is not None:
            result['confirmation_id'] = confirmation_id
        if sensor_log_id is not None:
            result['sensor_log_id'] = sensor_log_id
        if gas is not None:
            result['gas'] = gas
        if gait is not None:
            result['gait'] = gait
        self.results.append(result)
        self.state = 'FAILED' if code and not go_on else 'DONE' if len(self.results) == len(self.steps) else 'READY'
        self.remaining = None
        self.packet = None
        self.future = None
        self.capture = None
        self.confirm_future = None
        self.attempts = 0

    def fail(self, code, reason, *, gas=None):
        if len(self.results) < len(self.steps) and not self.done:
            self._result(code, reason, gas=gas)
        else:
            self.state = 'FAILED'

    def tick(self):
        if self.done or self.state == 'SUSPENDED':
            return
        if not self.steps:
            self.state = 'DONE'
            return
        step = self.steps[len(self.results)]
        now = self.now()
        if self.state == 'READY':
            if step['action'] == 'WAIT':
                self.deadline = now + (step['params']['seconds'] if self.remaining is None else self.remaining)
                self.state = 'WAITING'
            elif (step['action'] == 'SENSOR_LOG' and step['params']['device'] == 'battery'
                  and self.support.battery_sample is not None):
                self.sensor_start = self.sensor_next = now
                seconds = step['params']['seconds']
                self.sensor_period = max(1., seconds / 60)
                self.deadline = now + seconds
                self.sensor_log = []
                self.state = 'SAMPLING'
            elif (step['action'] == 'OPERATOR_CONFIRM' and self.operator_request is not None
                  and self.support.operator_poll is not None):
                self.confirm_id = self.operator_request(len(self.results), step['params']['prompt'])
                if self.confirm_id is None:
                    self.fail('STORAGE_UNAVAILABLE', 'Confirmation request could not be recorded')
                    return
                self.confirm_future, self.confirm_next, self.confirm_settle = None, now, None
                self.deadline = now + 120.
                self.state = 'CONFIRMING'
            elif (step['action'] == 'SENSOR_LOG' and step['params']['device'] in ('lidar', 'rgb')
                  and self.support.log_uploader is not None):
                device = step['params']['device']
                if self.packet is not None:
                    self.state = 'RETRY'
                elif device == 'lidar' and self.support.lidar_sample is None or device == 'rgb' and not self.support.rgb_ready():
                    self.fail('DEVICE_UNAVAILABLE', f'Fresh {device} source unavailable')
                else:
                    # An interrupted recording starts again from zero: a file never mixes two stops.
                    seconds = step['params']['seconds']
                    self.sensor_start, self.sensor_next = now, now
                    self.sensor_started_at = datetime.now(timezone.utc)
                    self.sensor_period = max(.5 if device == 'lidar' else 1., seconds / 60)
                    self.deadline = now + seconds
                    self.sensor_frames, self.sensor_seq, self.capture = [], None, None
                    self.state = 'RECORDING'
            elif step['action'] == 'GAIT_SWITCH' and self.support.gait is not None:
                self.gait_target = step['params']['gait']
                try:
                    self.gait_request = self.support.gait.request(self.gait_target)
                except (OSError, ValueError, KeyError, TypeError):
                    self.fail('ACTION_FAILED', 'Gait switch could not start')
                    return
                self.deadline = now + self.gait_timeout
                self.gait_retry_at = None
                self.state = 'GAIT'
            elif step['action'] == 'GAS_MEASURE' and self.support.gas_virtual:
                params = step['params']
                self.gas = gas_virtual.GasSource(f'{self.run}:{self.waypoint}:{len(self.results)}',
                                                 params['spot'], params['alert_rate'])
                self.gas_start, self.gas_window, self.gas_len = now, [], params['seconds']
                self.gas_first, self.gas_remeasured = None, False
                self.state = 'GAS'
            elif step['action'] == 'PHOTO' and step['params']['camera'] == 'rgb':
                if self.packet is not None:
                    self.state = 'RETRY'
                elif not self.support.rgb_ready() or self.support.uploader is None:
                    self.fail('DEVICE_UNAVAILABLE', 'Fresh RGB source unavailable')
                else:
                    self.requested = now
                    self.deadline = now + self.capture_timeout
                    self.state = 'CAPTURING'
                    if self.support.sim_camera is not None:
                        try:
                            self.capture = self.support.sim_camera.request()
                        except (OSError, ValueError):
                            self.fail('DEVICE_UNAVAILABLE', 'MuJoCo RGB capture could not start')
            else:
                self.fail('UNSUPPORTED', 'Action is not implemented')
        if self.state == 'WAITING' and now >= self.deadline:
            self._result()
        elif self.state == 'GAIT':
            self._gait_tick(now)
        elif self.state == 'GAS':
            self._gas_tick(step, now)
        elif self.state == 'CONFIRMING':
            # 이미 끝난 조회 (승인 · 거절) 가 마감보다 먼저다: 마감 틱에 도착한 거절도 그대로 실패.
            if self.confirm_future is not None and self.confirm_future.done():
                try:
                    approved = self.confirm_future.result()
                except (OSError, ValueError):
                    approved = None
                self.confirm_future = None
                if approved is True:
                    self._result(confirmation_id=self.confirm_id)
                    return
                if approved is False:
                    self.fail('ACTION_FAILED', 'Operator declined confirmation')
                    return
            if now >= self.deadline:
                # 마감 전에 서버에 들어온 답을 놓치지 않는다: 진행 중인 조회가 있으면 그 답을, 없으면 마지막 조회 한 번의 답을
                # 짧은 상한 (CONFIRM_SETTLE_S) 안에서 기다린 뒤 판정한다. 그 답이 거절이면 위에서 실패로 끝난다.
                if self.confirm_settle is None:
                    self.confirm_settle = now + CONFIRM_SETTLE_S
                    if self.confirm_future is None:
                        self.confirm_future = self.support.operator_poll(self.run, self.confirm_id)
                if self.confirm_future is not None and now < self.confirm_settle:
                    return
                if self.unattended:
                    # 근무조 순찰 칸 (팀장 원칙: 끝까지 돈다): 아무도 답하지 않은 확인은 승인이 아니다. 「확인 없음」 으로
                    # 남기고 다음 할 일로 간다. 서버가 근무조 칸 실행 · 120 초 · 무응답을 다시 확인한다 (runs.py).
                    self._result('CONFIRM_UNANSWERED', '운영자 확인 없음 (2분 안에 응답 없음)', go_on=True)
                else:
                    self.fail('ACTION_FAILED', 'Operator confirmation timed out')
                return
            if self.confirm_future is None and now >= self.confirm_next:
                self.confirm_future = self.support.operator_poll(self.run, self.confirm_id)
                self.confirm_next = now + .5
        elif self.state == 'SAMPLING':
            if now >= self.deadline:
                if self.sensor_log:
                    self._result(sensor_log=self.sensor_log)
                else:
                    self.fail('DEVICE_UNAVAILABLE', 'No fresh battery samples')
            elif now >= self.sensor_next and len(self.sensor_log) < 60:
                soc = self.support.battery_sample()
                if type(soc) in (float, int) and math.isfinite(soc) and 0 <= soc <= 100:
                    self.sensor_log.append(dict(elapsed_s=round(now - self.sensor_start, 3), soc=soc))
                    self.sensor_next = now + self.sensor_period
        elif self.state == 'RECORDING':
            self._record_tick(step, now)
        elif self.state == 'CAPTURING':
            if now >= self.deadline:
                self.fail('CAPTURE_TIMEOUT', 'No new RGB frame before capture deadline')
                return
            try:
                if self.capture is not None:
                    frame = self.capture.result() if self.capture.done() else None
                else:
                    frame = self.support.frame_after(self.requested)
                if frame is None:
                    return
                payload, captured = frame
                jpeg_size(payload)
                metadata = dict(org_id=self.org, robot_id=self.robot, run_id=self.run,
                    waypoint_idx=self.waypoint, step_idx=len(self.results), source='rgb',
                    captured_at=captured, mime='image/jpeg', byte_length=len(payload),
                    sha256=hashlib.sha256(payload).hexdigest(),
                    idempotency_key=f'{self.run}:{self.waypoint}:{len(self.results)}')
                self.packet = metadata, payload
                self.sink = self.support.uploader, validate_receipt
                self.state = 'RETRY'
            except PhotoFrameTooLarge as error:
                self.fail('NO_FRESH_FRAME', str(error))
            except (ValueError, KeyError, TypeError):
                self.fail('NO_FRESH_FRAME', 'RGB frame is invalid')
        if self.state == 'RETRY':
            # A timed-out/interrupted HTTP request may still be running. Do not
            # queue unbounded work or let its late completion advance this step.
            if self.future is not None and not self.future.done():
                if self.deadline is not None and now >= self.deadline + self.upload_timeout:
                    self.fail('UPLOAD_FAILED', 'Photo upload worker did not finish before deadline')
                return
            if now < self.retry_at:
                return
            if self.attempts >= self.max_attempts:
                self.fail('UPLOAD_FAILED', 'Photo upload attempts exhausted')
                return
            self.attempts += 1
            self.job_generation = self.generation
            try:
                self.future = self.sink[0].upload(*self.packet)
            except Exception:
                self.fail('UPLOAD_FAILED', 'Photo upload could not start')
                return
            self.deadline = now + self.upload_timeout
            self.state = 'UPLOADING'
        if self.state == 'UPLOADING':
            if self.job_generation != self.generation:
                return
            if now >= self.deadline:
                self.retry_at = now + .2
                if self.attempts >= self.max_attempts:
                    self.fail('UPLOAD_FAILED', 'Photo receipt deadline exceeded')
                else:
                    self.state = 'RETRY'
                return
            if not self.future.done():
                return
            try:
                receipt = self.sink[1](self.future.result(), self.packet[0])
            except Exception as error:
                retryable = (isinstance(error, HTTPError) and error.code in (503, 507)
                             or isinstance(error, (OSError, URLError, TimeoutError)) and not isinstance(error, HTTPError))
                if retryable and self.attempts < self.max_attempts:
                    self.state, self.retry_at = 'RETRY', now + .2
                else:
                    self.fail('STORAGE_UNAVAILABLE' if isinstance(error, HTTPError) and error.code in (503, 507) else 'UPLOAD_FAILED',
                              'Photo storage did not return a valid commit receipt')
            else:
                if 'log_id' in receipt:
                    self._result(sensor_log_id=receipt['log_id'])
                else:
                    self._result(receipt=receipt)

    def _record_tick(self, step, now):
        """SENSOR_LOG lidar/rgb: up to 60 frames inside the fixed seconds, then one file upload (RETRY)."""
        device = step['params']['device']
        frames = self.sensor_frames
        if device == 'rgb' and self.capture is not None and self.capture.done():
            try:
                payload, captured = self.capture.result()
                jpeg_size(payload)
                if datetime.fromisoformat(captured.replace('Z', '+00:00')) >= self.sensor_started_at:
                    frames.append(dict(elapsed_s=round(now - self.sensor_start, 3), captured_at=captured,
                                       mime='image/jpeg', jpeg=base64.b64encode(payload).decode('ascii')))
            except Exception:
                pass  # one lost still is not a recording failure; an empty recording is
            self.capture = None
        if now >= self.deadline:
            if self.capture is not None:
                return  # a still requested inside the window may still land; its elapsed time is bounded below
            if not frames:
                self.fail('DEVICE_UNAVAILABLE', f'No fresh {device} frames')
                return
            for frame in frames:
                frame['elapsed_s'] = min(frame['elapsed_s'], step['params']['seconds'])
            body = json.dumps(dict(format='foothold-sensor-log/1', device=device, frames=frames),
                              separators=(',', ':')).encode()
            metadata = dict(org_id=self.org, robot_id=self.robot, run_id=self.run, waypoint_idx=self.waypoint,
                step_idx=len(self.results), device=device, started_at=self.sensor_started_at.isoformat(),
                mime='application/json', frame_count=len(frames), byte_length=len(body),
                sha256=hashlib.sha256(body).hexdigest(),
                idempotency_key=f'{self.run}:{self.waypoint}:{len(self.results)}:log')
            self.packet, self.sink = (metadata, body), (self.support.log_uploader, validate_log_receipt)
            self.state, self.deadline, self.attempts = 'RETRY', now, 0
            return
        if now < self.sensor_next or len(frames) >= 60:
            return
        if device == 'lidar':
            item = self.support.lidar_sample()
            if item is None:
                return
            received, header, payload = item
            if (header.get('seq') == self.sensor_seq or received < self.sensor_start
                    or datetime.fromisoformat(header['captured_at'].replace('Z', '+00:00')) < self.sensor_started_at):
                return
            self.sensor_seq = header.get('seq')
            frames.append(dict(elapsed_s=round(now - self.sensor_start, 3), captured_at=header['captured_at'],
                               frame='lidar_link', encoding='xyz_f32le', count=len(payload) // 12,
                               points=base64.b64encode(payload).decode('ascii')))
            self.sensor_next = now + self.sensor_period
        elif self.capture is None:
            try:
                if self.support.sim_camera is not None:
                    self.capture = self.support.sim_camera.request()
                else:
                    frame = self.support.frame_after(self.sensor_start if not frames else self.sensor_next - self.sensor_period)
                    if frame is None:
                        return
                    from concurrent.futures import Future
                    self.capture = Future()
                    self.capture.set_result(frame)
            except (OSError, ValueError):
                return
            self.sensor_next = now + self.sensor_period

    def _gait_tick(self, now):
        if self.gait_retry_at is not None:
            if now < self.gait_retry_at:
                return
            self.gait_retry_at = None
            try:
                self.gait_request = self.support.gait.request(self.gait_target)
            except (OSError, ValueError, KeyError, TypeError):
                self.fail('ACTION_FAILED', 'Gait switch could not start')
            return
        result = self.support.gait.result(self.gait_request)
        status = (result or {}).get('status')
        if status == 'SUCCEEDED':
            self._result(gait=self.gait_target)
        elif status == 'REJECTED' and result.get('code') in GAIT_SETTLING and now + GAIT_RETRY_S < self.deadline:
            # 지점에 막 서서 몸이 아직 흔들림 (실기 넘김도 1 초 가만히 기다림): 시한 안에서 0.5 초 뒤 다시 청함
            self.gait_retry_at = now + GAIT_RETRY_S
        elif status in ('REJECTED', 'FAILED'):
            self.fail('ACTION_FAILED', f"Gait switch to {self.gait_target} {status.lower()}: {result.get('code')}")
        elif now >= self.deadline:
            self.support.gait.cancel()
            self.fail('ACTION_FAILED', f'Gait switch to {self.gait_target} did not finish in time')

    def _gas_tick(self, step, now):
        """1 Hz virtual samples; judge each full window by its average after 30 s (gas_virtual)."""
        due = min(self.gas_len, int(now - self.gas_start) + 1)
        while len(self.gas_window) < due:
            self.gas_window.append(self.gas.sample(len(self.gas_window) + (self.gas_len // 2 if self.gas_remeasured else 0)))
        if len(self.gas_window) < self.gas_len:
            return
        level, trigger, avg = gas_virtual.judge(self.gas_window)
        params = step['params']
        if self.gas_first is None:
            self.gas_first = level
        if level == 'WARN' and not self.gas_remeasured:
            self._gas_alert(params, level, trigger, avg, remeasure=True)
            # 주의: 같은 자리에서 두 배 길이로 다시 잰다 (설계 · 2 분)
            self.gas_start, self.gas_window, self.gas_len, self.gas_remeasured = now, [], self.gas_len * 2, True
            return
        gas = gas_virtual.reading(params['spot'], params['seconds'], self.gas_first, level, trigger, avg,
                                  self.gas_window, self.gas_remeasured)
        if level != 'NORMAL':
            self._gas_alert(params, level, trigger, avg, remeasure=False)
        if level == 'DANGER':
            self.fail('ACTION_FAILED', 'Gas danger (virtual): ' + gas_virtual.alert_reason(params['spot'], level, trigger, avg, False),
                      gas=gas)
        else:
            self._result(gas=gas)

    def _gas_alert(self, params, level, trigger, avg, *, remeasure):
        if self.gas_alert is None:
            return
        self.gas_alert(len(self.results), dict(virtual=True, spot=params['spot'], level=level, gas=trigger,
                       avg=round(float(avg[trigger]), 3), unit=gas_virtual.UNIT[trigger], remeasure=remeasure,
                       reason=gas_virtual.alert_reason(params['spot'], level, trigger, avg, remeasure)))
