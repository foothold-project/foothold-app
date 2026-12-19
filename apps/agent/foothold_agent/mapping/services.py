"""Bounded local service lane; never runs systemctl on the control loop."""
import logging
import math
import re
import subprocess
import threading
import time
from datetime import datetime,timezone

LOG=logging.getLogger(__name__)
POINTLIO_START_WAIT_SECONDS=10.  # a start pressed during a Point-LIO restart waits, bounded
# Point-LIO 는 늘 켜져 있다 (팀장 12/03 23:37). 스캔 시작에 다시 켜고 IMU 초기화를 기다리면 최대 30 초 걸려
# 「스캔 시작 하나로 20 초 안 기다리게」 (팀장 12/06 05:59 · 16:13) 와 어긋난다. 그래서 기본은 다시 켜지 않고, 원점은
# 쌓기 (core.Accumulator.anchor) 가 스캔 첫 위치로 다시 잡는다. FH_MAPPING_POINTLIO_RESTART=true 일 때만 옛 다시 켜기.
STILL_WAIT_S=10.   # 다시 켜기 전 몸이 멈추기를 기다리는 한도
INIT_WAIT_S=20.    # 다시 켠 뒤 첫 새 위치 · 점 (IMU 초기화 끝) 을 기다리는 한도
SETTLE_S=1.        # 다시 켠 뒤 새 표본이 이만큼 이어서 정지여야 시작 (한 건 · 공백으로는 시작하지 않음)
POLL_S=.1


class Services:
    def __init__(self,env,allowed,*,run=None,now=time.monotonic,fresh=lambda:False,fresh_since=None,still=lambda:True,settled_for=None,sleep=time.sleep):
        self.env,self.allowed=env,allowed
        self.now,self.ready_at=now,None
        self.names=tuple(env.get(key,default).removesuffix('.service') for key,default in (
            ('FH_MAPPING_POINT_LIO_SERVICE','foothold-pointlio'),('FH_MAPPING_GLIM_SERVICE','foothold-glim')))
        forbidden = {'foothold-robot', 'foothold-policy-cpp', 'foothold-depth'}
        if len(set(self.names))!=2 or any(n in forbidden or not re.fullmatch(r'foothold-[A-Za-z0-9_-]{1,64}',n) for n in self.names):
            LOG.error('SLAM_SERVICE event=invalid_configuration reason=invalid_mapping_service_allowlist')
            raise ValueError('invalid mapping service allowlist')
        self.run=run or self.systemctl
        self.pointlio,self.glim=self.names
        self.fresh=fresh
        self.start_wait=POINTLIO_START_WAIT_SECONDS
        try:
            wait=float(env.get('FH_MAPPING_POINTLIO_START_WAIT_S',POINTLIO_START_WAIT_SECONDS))
            if math.isfinite(wait) and 0<=wait<=30:
                self.start_wait=wait
        except (ValueError,TypeError,OverflowError):
            pass
        self.fresh_since=fresh_since
        self.still,self.sleep=still,sleep
        # 실제 표본 시각으로 잰 「끊김 없이 이어진 정지 표본 구간의 길이」 (since 뒤 표본만 · 첫 ~ 마지막 표본). 없으면 검사
        # 때마다 본 still() 로 센다 (검사 사이 공백 · 마지막 표본 뒤 시간을 못 가름 · Codex 00:21 · 00:42 재검증)
        self.settled_for=settled_for
        self.pointlio_active=False
        self.pointlio_checked=False
        self.pointlio_was_down=False
        self.pointlio_restarted=False
        self.pointlio_identity=None
        self.owned=set()
        self.status='IDLE'
        self.pending=False
        self.stop_requested=False
        self.closed=False
        self.wake=threading.Event()
        self.thread=None
        self.stop_failures={}
        self.lock=threading.RLock()
        self.version=0
        self.starting=False
        self.start_error=None
        self.restart_at=None   # Point-LIO 를 다시 켠 시각 (초기화를 기다리는 동안만) · 몸 멈춤 판정이 그 뒤 표본만 보게

    @staticmethod
    def systemctl(action,name):
        if action=='show':
            result=subprocess.run(['systemctl','--user','show','-p','InvocationID','-p','NRestarts','-p','MainPID',name],
                stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                timeout=5,check=False,text=True)
            if result.returncode!=0:
                raise OSError(f'mapping service identity query failed: {result.returncode}')
            return result.stdout
        result=subprocess.run(['systemctl','--user',action,'--quiet',name],stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5,check=False)
        return result.returncode

    def control_enabled(self):
        return self.env.get('FH_MAPPING_SERVICE_CONTROL_ENABLED','').lower()=='true'

    def restart_on_start(self):
        return self.fresh_since is not None and self.env.get('FH_MAPPING_POINTLIO_RESTART','false').strip().lower()=='true'

    def start_budget(self):
        """시작 확인 한도 (onboard 의 시작 시간 초과): 다시 켜기 · IMU 초기화 기다림만큼 늘린다."""
        return 10.+(STILL_WAIT_S+INIT_WAIT_S if self.restart_on_start() else 0.)

    def wait(self,test,limit,job):
        end=self.now()+limit
        while not test():
            if not self.wanted(job):
                raise PermissionError('mapping service start canceled')
            if self.now()>=end:
                return False
            self.sleep(POLL_S)
        return True

    def restart_pointlio(self,job):
        """멈춘 몸에서 Point-LIO 를 다시 켜고, 그 뒤 받은 위치 · 점이 맞을 때 (IMU 초기화 끝) 까지 기다린다."""
        if not self.wait(self.still,STILL_WAIT_S,job):
            self.start_error='로봇이 멈춘 것을 확인하지 못해 위치 기준을 다시 잡지 않았습니다. 멈춘 뒤 다시 시작해 주세요.'
            raise OSError('robot moving before Point-LIO restart')
        # 취소 확인과 restart 띄우기를 한 lock 안에서 (Codex 22:37 · 22:59 08 경합): stop() 이 끝난 뒤에는 restart 가 없다.
        # 끝을 기다리는 것은 lock 밖이라 조종 길의 stop() 은 fork · exec 동안만 기다린다.
        with self.lock:
            if not self.wanted(job):
                raise PermissionError('mapping service start canceled')
            LOG.warning('SLAM_SERVICE event=pointlio_restart monotonic=%.6f utc=%s',time.monotonic(),datetime.now(timezone.utc).isoformat())
            finish=self.begin_restart()
        if finish()!=0:
            self.start_error='위치 계산을 다시 켜지 못했습니다. 실행 상태를 확인해 주세요.'
            self.run('start',self.pointlio)   # 상시 위치가 꺼진 채 남지 않게 (이미 켜져 있으면 그대로)
            raise OSError('Point-LIO restart failed')
        at=self.now()   # restart 가 돌아온 뒤: 옛 실행이 늦게 보낸 표본을 새 실행 것으로 세지 않음
        moved,settled=[],[None]
        def ready():
            # 다시 켜는 동안 표본 공백 (still() None) 은 예상된 것: 움직임이 실제로 보일 때 (False) 만 움직임 (Codex 23:34 재검증).
            # 시작은 새 위치 · 점이 오고 새 표본이 SETTLE_S 동안 끊김 없이 정지일 때만 (Codex 23:56 재검증: 새 위치 한 건으로 시작함)
            still=self.still()
            if still is False:
                moved.append(True)
            if self.settled_for is not None:
                span=self.settled_for(at) if still is True else None
                return bool(moved) or (self.fresh_since(at) and span is not None and span>=SETTLE_S)
            settled[0]=(settled[0] or self.now()) if still is True else None
            return bool(moved) or (self.fresh_since(at) and settled[0] is not None and self.now()-settled[0]>=SETTLE_S)
        self.restart_at=at
        try:
            waited=self.wait(ready,INIT_WAIT_S,job)
        finally:
            self.restart_at=None
        if not waited and self.fresh_since(at):
            self.start_error='위치 계산이 다시 켜진 뒤 로봇이 멈춘 것을 확인하지 못했습니다. 멈춘 뒤 다시 시작해 주세요.'
            raise OSError('Point-LIO still not confirmed after restart')
        if not waited:
            self.start_error='위치 계산이 다시 켜진 뒤 위치와 점 자료가 오지 않습니다. 센서 상태를 확인해 주세요.'
            raise OSError('Point-LIO init timeout')
        if moved:
            self.start_error='위치를 맞추는 동안 로봇이 움직였습니다. 멈춘 뒤 다시 시작해 주세요.'
            raise OSError('robot moved during Point-LIO init')
        LOG.warning('SLAM_SERVICE event=pointlio_ready wait_s=%.2f',self.now()-at)

    def begin_restart(self):
        """lock 안에서 부른다. systemctl 은 띄우기만 하고 끝은 돌려준 함수로 lock 밖에서 기다린다 (시험 run 은 그 자리에서)."""
        if self.run is not self.systemctl:
            code=self.run('restart',self.pointlio)
            return lambda:code
        process=subprocess.Popen(['systemctl','--user','restart','--quiet',self.pointlio],stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        def finish():
            try:
                return process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                raise
        return finish

    def pointlio_ready(self):
        return self.pointlio_active and not self.pointlio_restarted and self.fresh()

    def pointlio_run_identity(self):
        try:
            output=self.run('show',self.pointlio)
            properties=dict(line.split('=',1) for line in output.splitlines() if '=' in line)
            invocation=properties.get('InvocationID','')
            if invocation:
                if not re.fullmatch(r'[0-9a-fA-F]{32}',invocation) or int(invocation,16)==0:
                    raise ValueError('invalid InvocationID')
                return ('InvocationID',invocation.lower())
            restarts,pid=properties.get('NRestarts',''),properties.get('MainPID','')
            if not restarts.isdecimal() or not pid.isdecimal() or int(pid)<=0:
                raise ValueError('missing Point-LIO run identity')
            return ('NRestarts+MainPID',int(restarts),int(pid))
        except Exception:
            self.start_error='위치 계산의 실행 기준을 확인하지 못했습니다. 받은 자료를 저장하거나 새로 시작해 주세요.'
            raise

    @property
    def onboard_glim(self):
        # false: GLIM runs on the server as post-processing of the raw recording, not on the robot.
        # The session then needs only Point-LIO; the GLIM unit is never queried, started or stopped.
        return self.env.get('FH_MAPPING_ONBOARD_GLIM','true').strip().lower()!='false'

    def glim_ready(self):
        return self.glim in self.owned or not self.onboard_glim

    def receiving_ready(self):
        return self.status=='STARTED' and self.glim_ready() and self.pointlio_ready()

    def recording_ready(self):
        # Raw sensor recording can span a short Point-LIO output gap. New
        # accumulation still requires receiving_ready(), including freshness.
        # Server GLIM rebuilds from the raw bag alone, so Point-LIO (live view
        # only) may crash and restart without ending the recording.
        return self.status=='STARTED' and self.glim_ready() and (self.pointlio_active or not self.onboard_glim)

    def raw_start_ready(self):
        # Service start itself still required fresh Point-LIO (bounded wait).
        return self.receiving_ready() if self.onboard_glim else self.recording_ready()

    def wait_fresh(self,job):
        # Service worker lane only; never the control loop. Cancellable.
        deadline=time.monotonic()+self.start_wait
        while not self.fresh():
            if job is not None and not self.wanted(job):
                raise PermissionError('mapping service start canceled')
            if time.monotonic()>=deadline:
                return False
            time.sleep(.05)
        return True

    def check_pointlio(self,job=None):
        active=self.run('is-active',self.pointlio)
        self.pointlio_active=active==0
        self.pointlio_checked=True
        if active!=0:
            self.start_error='실시간 위치가 꺼져 있습니다. 실행 상태를 확인해 주세요.'
            raise OSError(f'mapping service state query failed: {active}')
        if not self.wait_fresh(job):
            self.start_error='실시간 위치와 점 자료가 끊겼습니다. 센서 상태를 확인해 주세요.'
            raise OSError('Point-LIO data unavailable')
        identity=self.pointlio_run_identity()
        if self.pointlio_identity is not None and identity!=self.pointlio_identity:
            self.pointlio_restarted=True
            raise OSError('Point-LIO restarted during mapping start')
        self.pointlio_identity=identity

    def monitor(self):
        """Blocking queries belong exclusively to the service worker."""
        with self.lock:
            job=self.version
        try:
            # Fresh data is mandatory at start, but a running session may wait
            # for it without invalidating ownership of its GLIM process.
            active=self.run('is-active',self.pointlio)==0
            identity=self.pointlio_run_identity() if active else None
            with self.lock:
                if self.version!=job or self.status!='STARTED':
                    return
                self.pointlio_active=active
                self.pointlio_checked=True
                if not active:
                    self.pointlio_was_down=True
                elif self.pointlio_was_down or identity!=self.pointlio_identity:
                    self.pointlio_restarted=True
            if self.onboard_glim and self.run('is-active',self.glim)!=0:
                self.start_error='지도 기록이 꺼졌습니다. 받은 자료를 저장하거나 새로 시작해 주세요.'
                raise OSError('owned GLIM service unavailable')
        except Exception:
            with self.lock:
                if self.version==job and self.status=='STARTED':
                    self.status='UNKNOWN'
                    self.start_error=self.start_error or '지도 서비스 상태를 확인하지 못했습니다.'

    def start(self):
        with self.lock:
            self.start_error=None
            if not self.control_enabled() or not self.allowed() or self.closed:
                self.ready_at=None
                self.stop()  # retain cleanup of the preceding session, even offline
                self.status='UNKNOWN' if self.control_enabled() else 'DISABLED'
                return False
            if self.pending or self.starting or self.status=='STARTING':
                self.stop()  # the replacement must not leave the older job running
                return False
            self.version+=1
            self.pointlio_was_down=self.pointlio_restarted=False
            self.pointlio_identity=None
            self.pending=True
            self.ready_at=None
            self.stop_requested=False
            self.status='STARTING'
            LOG.warning('SLAM_SERVICE event=start_requested monotonic=%.6f utc=%s',time.monotonic(),datetime.now(timezone.utc).isoformat())
            self.launch()
            self.wake.set()
            return True

    def launch(self):
        if self.thread is None:
            self.thread=threading.Thread(target=self.worker,name='slam-services',daemon=True)
            self.thread.start()

    def stop(self):
        with self.lock:
            self.version+=1
            self.pending=False
            self.stop_requested=True
            if self.thread is not None:
                self.wake.set()

    def close(self):
        self.closed=True
        self.stop()

    def cleanup(self):
        report=False
        for name in tuple(self.owned):
            try:
                result=self.run('stop',name)
                if result==0:
                    self.owned.discard(name)
                    self.stop_failures.pop(name,None)
                    report=True
                else:
                    report=self.stop_failed(name,('returncode',result)) or report
            except Exception as error:
                report=self.stop_failed(name,('exception',type(error).__name__)) or report
        with self.lock:
            self.status=('STARTING' if self.pending or self.starting else 'STOPPED') if not self.owned else 'UNKNOWN'
            if not self.owned:
                self.stop_requested=False
        if report or not self.owned:
            LOG.warning('SLAM_SERVICE event=cleanup remaining=%d monotonic=%.6f utc=%s',len(self.owned),time.monotonic(),datetime.now(timezone.utc).isoformat())

    def stop_failed(self,name,failure):
        previous=self.stop_failures.get(name)
        at=self.now()
        if previous is not None and previous[0]==failure and at-previous[1]<30:
            return False
        self.stop_failures[name]=failure,at
        LOG.warning('SLAM_SERVICE event=stop_failed service=%s %s=%s',name,*failure)
        return True

    def worker(self):
        while True:
            self.wake.wait(1)
            self.wake.clear()
            with self.lock:
                job=self.version if self.pending else None
                if job is not None:
                    self.pending=False
                    self.starting=True
            if job is not None:
                try:
                    if self.owned:
                        self.cleanup()  # never inherit the preceding SLAM graph
                        if self.owned:
                            raise OSError('previous mapping services still owned')
                    if self.restart_on_start():
                        self.restart_pointlio(job)
                    self.check_pointlio(job)
                    for name in ((self.glim,) if self.onboard_glim else ()):
                        if not self.wanted(job):
                            raise PermissionError('mapping observation unavailable')
                        active=self.run('is-active',name)
                        if active==0:
                            self.start_error='기존 지도 서비스가 이미 실행 중입니다. 실행 상태를 확인한 뒤 새로 시작해 주세요.'
                            raise PermissionError('pre-existing mapping service')
                        if active!=3:
                            raise OSError(f'mapping service state query failed: {active}')
                        if not self.wanted(job):
                            raise PermissionError('mapping service start canceled')
                        self.owned.add(name)  # cleanup even if start times out after taking effect
                        if self.run('start',name)!=0:
                            raise OSError('mapping service start failed')
                    # stop/save/replacement during the last blocking call must
                    # not publish readiness. stop() shares this commit lock.
                    self.check_pointlio(job)
                    with self.lock:
                        if not self.wanted(job):
                            raise PermissionError('mapping service start canceled')
                        self.ready_at=self.now()
                        self.status='STARTED'
                    LOG.warning('SLAM_SERVICE event=started owned=%d monotonic=%.6f utc=%s',len(self.owned),time.monotonic(),datetime.now(timezone.utc).isoformat())
                except Exception as error:
                    LOG.warning('SLAM_SERVICE event=start_failed reason=%s',error)
                    self.status='UNKNOWN'
                    self.stop_requested=True
                finally:
                    with self.lock:
                        self.starting=False
            if self.stop_requested:
                self.cleanup()
            elif self.status=='STARTED':
                self.monitor()
            if self.closed:
                return

    def wanted(self,job):
        return self.version==job and not self.closed and self.allowed()
