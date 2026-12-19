"""Local fake process/service tests; no ROS, systemctl or robot connection."""
import asyncio
from pathlib import Path
import signal
import subprocess
import threading
import time
from types import SimpleNamespace as NS
from uuid import uuid4

import pytest

from foothold_agent.mapping.raw_recording import MAX_BYTES, MIN_FREE_BYTES, RUN_MIN_FREE_BYTES, RawRecorder
from test_slam_mapping import CLOUD, FRONTEND, cloud, command, pose, runtime, wait_for


class FakeProcess:
    def __init__(self, pid):
        self.pid = pid
        self.returncode = None
        self.reaped = False
        self.release = threading.Event()

    def poll(self):
        return self.returncode

    def wait(self, timeout=None):
        if self.returncode is None:
            if not self.release.wait(.01):
                raise subprocess.TimeoutExpired('fake recorder', timeout)
            self.returncode = 0
        self.reaped = True
        return self.returncode


class ProcessLane:
    def __init__(self):
        self.processes, self.calls, self.signals = [], [], []
        self.hold_flush = False

    def popen(self, args, **kwargs):
        self.calls.append((args, kwargs))
        path = Path(args[args.index('--output')+1])
        path.mkdir()
        (path / 'sample.db3').write_bytes(b'synthetic bag')
        process = FakeProcess(10000 + len(self.processes))
        self.processes.append(process)
        return process

    def killpg(self, pid, sig):
        self.signals.append((pid, sig))
        process = next(p for p in self.processes if p.pid == pid)
        if not self.hold_flush:
            process.release.set()


@pytest.fixture
def recorder(tmp_path):
    lane = ProcessLane()
    services = NS(status='STARTED', names=('foothold-pointlio', 'foothold-glim'),
                  owned={'foothold-glim'}, pointlio_ok=True)
    services.receiving_ready=lambda:services.status=='STARTED' and 'foothold-glim' in services.owned and services.pointlio_ok
    allowed = NS(value=True)
    rec = RawRecorder({'FH_MAPPING_RAW_RECORD_ENABLED':'true',
                       'FH_MAPPING_RAW_RECORD_DIR':str(tmp_path)}, lambda:allowed.value,
                      services, popen=lane.popen, killpg=lane.killpg,
                      disk_usage=lambda _:NS(free=MIN_FREE_BYTES), poll_interval=.005)
    yield rec, lane, allowed
    rec.close()
    for process in lane.processes:
        process.release.set()
    if rec.thread is not None:
        rec.thread.join(2)
        assert not rec.thread.is_alive()


def test_start_and_sigint_reap_keep_files_and_log_identity(recorder, caplog):
    rec, lane, _ = recorder
    sid = str(uuid4())
    rec.start(sid)
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    args, kwargs = lane.calls[0]
    assert args[:8] == ['taskset','--cpu-list','0-3','nice','-n','10','ros2','bag']
    # LiDAR, IMU, odom (server stand-up cut) and the front camera the server 3DGS stage reads.
    # 그 시각 로봇 Point-LIO 자세도 (조정 12/06 18:55 · 3DGS 재료)
    assert args[-6:] == ['/utlidar/cloud', '/utlidar/imu', '/utlidar/robot_odom',
                         '/camera/camera/color/image_raw/compressed', '/camera/camera/color/camera_info', '/aft_mapped_to_init']
    assert kwargs['start_new_session'] is True and kwargs['stdin'] == subprocess.DEVNULL
    assert kwargs['stderr'] == subprocess.STDOUT
    rec.stop('save_requested')
    wait_for(lambda:rec.snapshot()['status']=='STOPPED')
    state = rec.snapshot()
    assert lane.signals == [(lane.processes[0].pid, signal.SIGINT)]
    assert lane.processes[0].reaped and state['bytes'] > 0
    assert (Path(state['path'])/'raw/sample.db3').read_bytes() == b'synthetic bag'
    assert sid in caplog.text and state['path'] in caplog.text and 'bytes=' in caplog.text


def test_default_off_no_files_or_processes(recorder):
    rec, lane, _ = recorder
    rec.env.pop('FH_MAPPING_RAW_RECORD_ENABLED')
    rec.start(str(uuid4()))
    assert rec.snapshot()['status']=='DISABLED' and not lane.calls and rec.thread is None
    assert not list(Path(rec.env['FH_MAPPING_RAW_RECORD_DIR']).iterdir())


def test_thread_creation_failure_is_contained(recorder, monkeypatch):
    rec, lane, _ = recorder
    def fail(_):raise RuntimeError('thread unavailable')
    monkeypatch.setattr(threading.Thread, 'start', fail)
    rec.start(str(uuid4()))
    assert rec.snapshot()['status']=='FAILED' and rec.thread is None and not lane.calls


def test_low_free_space_skips_before_session_directory(recorder):
    rec, lane, _ = recorder
    rec.disk_usage = lambda _:NS(free=MIN_FREE_BYTES-1)
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='SKIPPED')
    assert rec.snapshot()['cause']=='free_space_below_10GB' and not lane.calls
    assert not list(Path(rec.env['FH_MAPPING_RAW_RECORD_DIR']).iterdir())


def test_2gb_rolls_over_to_next_part_and_keeps_recording(recorder):
    """팀장 11/30 13:22: 2 GB 에서 멈추지 않고 다음 조각 파일로 이어 쓴다 (ros2 bag --max-bag-size)."""
    rec, lane, _ = recorder
    count = NS(value=0)
    rec.size = lambda _:count.value
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    args = lane.calls[-1][0]
    assert args[args.index('--max-bag-size')+1] == str(MAX_BYTES)  # 기본 조각 = 2 GB
    count.value = MAX_BYTES * 3  # 조각 셋을 넘긴 세션 전체 크기
    wait_for(lambda:rec.snapshot()['bytes']==MAX_BYTES * 3)
    time.sleep(.03)
    assert rec.snapshot()['status']=='RECORDING' and not lane.signals and len(lane.calls)==1
    assert rec.services.status=='STARTED' and len(rec.services.owned)==1


def test_part_size_is_injectable_by_parameter_and_env(tmp_path):
    services = NS(status='STARTED', receiving_ready=lambda:True)
    env = {'FH_MAPPING_RAW_RECORD_ENABLED':'true', 'FH_MAPPING_RAW_RECORD_DIR':str(tmp_path)}
    assert RawRecorder(env, lambda:True, services).part_bytes == MAX_BYTES
    assert RawRecorder({**env, 'FH_MAPPING_RAW_PART_BYTES':'4096'}, lambda:True, services).part_bytes == 4096
    assert RawRecorder(env, lambda:True, services, part_bytes=1234).part_bytes == 1234
    for bad in ('0', '-5', 'two'):  # 잘못된 값은 에이전트를 멈추지 않고 2 GB 로
        assert RawRecorder({**env, 'FH_MAPPING_RAW_PART_BYTES':bad}, lambda:True, services).part_bytes == MAX_BYTES


def test_small_part_threshold_splits_real_files_into_one_session_folder(tmp_path):
    """작은 문턱 (64 bytes) 으로 실제 파일이 raw_0 · raw_1 · raw_2 로 나뉘고 한 폴더에 남는지."""
    class SplittingRecorder:
        """ros2 bag record 의 --max-bag-size 동작을 흉내 내는 가짜 (조각이 차면 다음 번호)."""
        def __init__(self):
            self.calls, self.processes = [], []
        def popen(self, args, **kwargs):
            self.calls.append(args)
            out = Path(args[args.index('--output')+1]); out.mkdir()
            limit = int(args[args.index('--max-bag-size')+1])
            process = FakeProcess(20000)
            def write():
                index, written = 0, 0
                for _ in range(10):  # 10 x 20 bytes = 200 bytes
                    if written >= limit:
                        index, written = index+1, 0
                    with (out/f'raw_{index}.db3').open('ab') as handle:
                        handle.write(b'x'*20)
                    written += 20
                (out/'metadata.yaml').write_text('rosbag2_bagfile_information: {}\n')
            write()
            self.processes.append(process)
            return process
        def killpg(self, pid, sig):
            self.processes[0].release.set()
    lane = SplittingRecorder()
    services = NS(status='STARTED', receiving_ready=lambda:True)
    env = {'FH_MAPPING_RAW_RECORD_ENABLED':'true', 'FH_MAPPING_RAW_RECORD_DIR':str(tmp_path),
           'FH_MAPPING_RAW_PART_BYTES':'64'}
    rec = RawRecorder(env, lambda:True, services, popen=lane.popen, killpg=lane.killpg,
                      disk_usage=lambda _:NS(free=MIN_FREE_BYTES), poll_interval=.005)
    sid = str(uuid4())
    try:
        rec.start(sid)
        wait_for(lambda:rec.snapshot()['status']=='RECORDING' and rec.snapshot()['bytes']>=200)
        time.sleep(.03)
        assert rec.snapshot()['status']=='RECORDING'
        rec.stop('save_requested')
        wait_for(lambda:rec.snapshot()['status']=='STOPPED')
    finally:
        rec.close()
        lane.processes[0].release.set()
        rec.thread.join(2)
    raw = tmp_path/('map-'+sid)/'raw'
    assert sorted(p.name for p in raw.iterdir()) == ['metadata.yaml', 'raw_0.db3', 'raw_1.db3', 'raw_2.db3']
    assert len(lane.calls) == 1  # 한 녹화 프로세스 · 한 세션


def test_low_free_space_while_recording_stops_only_recorder(recorder):
    rec, lane, _ = recorder
    free = NS(value=MIN_FREE_BYTES)
    rec.disk_usage = lambda _:NS(free=free.value)
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    free.value = RUN_MIN_FREE_BYTES - 1
    wait_for(lambda:rec.snapshot()['status']=='LIMIT')
    assert rec.snapshot()['cause']=='free_space_low' and len(lane.signals)==1
    assert rec.services.status=='STARTED' and len(rec.services.owned)==1
    time.sleep(.03)
    assert len(lane.calls)==1


@pytest.mark.parametrize('cause', ['cancelled','save_requested','session_ended'])
def test_session_end_paths_use_only_owned_group(recorder, cause):
    rec, lane, _ = recorder
    unrelated = FakeProcess(99999)
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    rec.stop(cause)
    wait_for(lambda:rec.snapshot()['status']=='STOPPED')
    assert rec.snapshot()['cause']==cause
    assert lane.signals==[(lane.processes[0].pid, signal.SIGINT)]
    assert unrelated.poll() is None and not unrelated.reaped


def test_connection_condition_loss_stops_without_mapping_worker(recorder):
    rec, lane, allowed = recorder
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    allowed.value = False
    wait_for(lambda:rec.snapshot()['status']=='STOPPED')
    assert rec.snapshot()['cause']=='observation_unavailable' and len(lane.signals)==1


@pytest.mark.parametrize('owned', [set(), {'foothold-pointlio'}])
def test_existing_services_are_never_enough_to_start_a_bag(recorder, owned):
    rec, lane, _ = recorder
    rec.services.owned = owned
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='SKIPPED')
    assert rec.snapshot()['cause']=='services_not_owned' and not lane.calls and not lane.signals


def real_services(onboard_glim):
    from foothold_agent.mapping.services import Services
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true',
                       'FH_MAPPING_ONBOARD_GLIM':'true' if onboard_glim else 'false'},lambda:True,fresh=lambda:True)
    services.status,services.pointlio_active='STARTED',True
    if onboard_glim:services.owned={services.glim}
    return services


@pytest.mark.parametrize('onboard_glim',[True,False],ids=['onboard-glim','server-glim'])
@pytest.mark.parametrize('when',['before-start','recording'])
def test_pointlio_health_is_required_for_raw_recording(recorder,when,onboard_glim):
    # Onboard GLIM needs Point-LIO; server GLIM rebuilds from the raw bag, so a
    # Point-LIO crash or stale output never skips or ends the raw recording.
    rec,lane,_=recorder
    rec.services=services=real_services(onboard_glim)
    def pointlio_down():
        services.pointlio_active,services.fresh=False,lambda:False
    if when=='before-start':pointlio_down()
    rec.start(str(uuid4()))
    if when=='recording':
        wait_for(lambda:rec.snapshot()['status']=='RECORDING')
        pointlio_down()
        if onboard_glim:
            wait_for(lambda:rec.snapshot()['status']=='STOPPED')
            assert len(lane.signals)==1 and rec.snapshot()['cause']=='services_ended'
        else:
            time.sleep(.1)
            assert rec.snapshot()['status']=='RECORDING' and not lane.signals
    elif onboard_glim:
        wait_for(lambda:rec.snapshot()['status']=='SKIPPED')
        assert rec.snapshot()['cause']=='services_not_owned' and not lane.calls
    else:
        wait_for(lambda:rec.snapshot()['status']=='RECORDING')
        assert len(lane.calls)==1


def pointlio_lane():
    from test_slam_mapping import service_fake
    calls=[]
    return calls,service_fake(lambda action,name:calls.append((action,name)) or (3 if action=='is-active' else 0))


@pytest.mark.parametrize('outcome',['fresh-later','never-fresh','cancelled'])
def test_service_start_waits_bounded_for_pointlio_freshness(outcome):
    from foothold_agent.mapping.services import Services
    fresh=NS(value=False)
    calls,run=pointlio_lane()
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true','FH_MAPPING_ONBOARD_GLIM':'false'},
                      lambda:True,run=run,fresh=lambda:fresh.value)
    services.start_wait=.4
    try:
        started=time.monotonic()
        assert services.start() and services.status=='STARTING'
        if outcome=='fresh-later':
            time.sleep(.15);fresh.value=True
            wait_for(lambda:services.status=='STARTED')
        elif outcome=='never-fresh':
            wait_for(lambda:not services.starting and services.status in ('UNKNOWN','STOPPED'))
            assert time.monotonic()-started>=.4
            assert services.start_error=='실시간 위치와 점 자료가 끊겼습니다. 센서 상태를 확인해 주세요.'
        else:
            time.sleep(.1);services.stop()
            wait_for(lambda:not services.starting and services.status!='STARTING')
            assert services.status!='STARTED' and time.monotonic()-started<.4
    finally:
        services.close()
        if services.thread:services.thread.join(2)


def test_pointlio_start_wait_defaults_to_ten_seconds_and_is_bounded():
    from foothold_agent.mapping.services import Services
    assert Services({},lambda:True).start_wait==10
    assert Services({'FH_MAPPING_POINTLIO_START_WAIT_S':'2.5'},lambda:True).start_wait==2.5
    for bad in ('-1','nan','999','x'):
        assert Services({'FH_MAPPING_POINTLIO_START_WAIT_S':bad},lambda:True).start_wait==10


@pytest.mark.parametrize('failure',['restarted','down','stale'])
def test_server_glim_session_keeps_raw_recording_and_reports_pointlio_restarting(tmp_path,failure):
    lane = ProcessLane()
    rt = runtime(tmp_path, service_run=lambda action, name:3 if action=='is-active' else 0)
    rt.env.update(FH_MAPPING_SERVICE_CONTROL_ENABLED='true', FH_MAPPING_RAW_RECORD_ENABLED='true',
                  FH_MAPPING_ONBOARD_GLIM='false', FH_MAPPING_RAW_RECORD_DIR=str(tmp_path/'sessions'))
    rt.raw.popen, rt.raw.killpg = lane.popen, lane.killpg
    rt.raw.disk_usage = lambda _:NS(free=MIN_FREE_BYTES)
    rt.raw.poll_interval = .005
    try:
        rt.online = True
        rt.command(command());rt.step()
        wait_for(lambda:rt.raw.snapshot()['status']=='RECORDING')
        if failure=='restarted':rt.services.pointlio_restarted=True
        elif failure=='down':
            rt.services.run=lambda action,name:3 if action=='is-active' else 'InvocationID='+'1'*32
            rt.services.pointlio_active=False
        else:rt.services.fresh=lambda:False
        rt.input_wait_since=None
        rt.now=lambda:time.monotonic()+60  # far past the 30 s input wait
        for _ in range(3):rt.step()
        time.sleep(.05)
        assert rt.raw.snapshot()['status']=='RECORDING' and not lane.signals
        assert rt.services_fault is None and rt.services.status=='STARTED'
        # A crash/restart is named; plain stale output keeps the existing waiting code.
        code='MAPPING_INPUT_WAITING' if failure=='stale' else 'POINTLIO_RESTARTING'
        assert rt.core.error_code==code and not rt.core.cells
        body=rt.report_body()[0]
        assert body['error_code']==code and '원본 녹화 켜짐' in body['reason']
    finally:
        rt.close()
        if rt.raw.thread:rt.raw.thread.join(2)
        if rt.services.thread:rt.services.thread.join(2)
        rt.io.shutdown(wait=True)


def test_cancel_during_service_start_never_launches(recorder):
    rec, lane, _ = recorder
    rec.services.status = 'STARTING'
    rec.start(str(uuid4()))
    rec.stop('cancelled')
    rec.services.status = 'STARTED'
    time.sleep(.03)
    assert not lane.calls and rec.snapshot()['status']=='STOPPED'


def test_rejected_service_start_never_inherits_an_older_owned_graph(recorder):
    rec, lane, _ = recorder
    rec.start(str(uuid4()), services_requested=False)
    assert rec.snapshot()['status']=='SKIPPED' and rec.snapshot()['cause']=='services_unavailable'
    assert rec.thread is None and not lane.calls


@pytest.mark.parametrize('stage', ['launch','exit','size','disk'])
def test_failures_are_contained(recorder, stage):
    rec, lane, _ = recorder
    def fail(*args, **kwargs):
        raise OSError('synthetic failure')
    if stage=='launch':rec.popen = fail
    if stage=='size':rec.size = fail
    if stage=='disk':rec.disk_usage = fail
    rec.start(str(uuid4()))
    if stage=='exit':
        wait_for(lambda:bool(lane.processes))
        lane.processes[0].returncode = 1
    wait_for(lambda:rec.snapshot()['status']=='FAILED')
    assert rec.services.status=='STARTED' and len(rec.services.owned)==1
    if stage=='size':assert lane.signals


def test_old_files_preserved_and_configured_topics(recorder):
    rec, lane, _ = recorder
    sid = str(uuid4())
    folder = Path(rec.env['FH_MAPPING_RAW_RECORD_DIR'])/('map-'+sid)
    folder.mkdir()
    (folder/'prior.db3').write_bytes(b'keep')
    rec.start(sid)
    wait_for(lambda:rec.snapshot()['status']=='SKIPPED')
    assert (folder/'prior.db3').read_bytes()==b'keep' and not lane.calls
    rec.env.update(FH_MAPPING_RAW_CLOUD_TOPIC='/custom/cloud', FH_MAPPING_RAW_IMU_TOPIC='/custom/imu')
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    assert lane.calls[-1][0][-6:-3]==['/custom/cloud','/custom/imu','/utlidar/robot_odom']
    rec.env.update(FH_MAPPING_RAW_EXTRA_TOPICS='')
    rec.start(str(uuid4()))
    wait_for(lambda:lane.calls[-1][0][-1]=='/utlidar/robot_odom')
    args = lane.calls[-1][0]  # empty value: no camera topics after the three robot topics
    assert args[args.index('--max-bag-size')+2:]==['/custom/cloud','/custom/imu','/utlidar/robot_odom']
    rec.env.update(FH_MAPPING_RAW_EXTRA_TOPICS=' /cam/image/compressed, /cam/info ,')
    rec.start(str(uuid4()))
    wait_for(lambda:lane.calls[-1][0][-1]=='/cam/info')
    assert lane.calls[-1][0][-5:]==['/custom/cloud','/custom/imu','/utlidar/robot_odom','/cam/image/compressed','/cam/info']
    rec.env.update(FH_MAPPING_RAW_EXTRA_TOPICS='/bad topic')
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='SKIPPED')


def test_replacement_waits_for_sigint_flush_and_stop_loop_remains_responsive(recorder):
    from foothold_agent.go2_direct.server import DriveSession
    rec, lane, _ = recorder
    lane.hold_flush = True
    rec.start(str(uuid4()))
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    second = str(uuid4())
    rec.start(second)
    wait_for(lambda:bool(lane.signals))
    feedback=NS(telemetry=lambda:{},sample=lambda:None,posture_snapshot=lambda:dict(state='UNKNOWN',mode=None))
    session=DriveSession(feedback);session.connect()
    async def check():
        before = time.monotonic()
        effects = session.receive({'t':'stop','stop_ref':1})
        rec.stop('cancelled')
        await asyncio.sleep(.01)
        assert time.monotonic()-before < .1
        assert session.core.latch and any(c.kind=='stop' for c in effects.motion)
    asyncio.run(check())
    assert len(lane.calls)==1
    lane.processes[0].release.set()
    wait_for(lambda:lane.processes[0].reaped)
    time.sleep(.03)
    assert len(lane.calls)==1


def test_new_session_starts_after_old_group_reaped_and_keeps_both_bags(recorder):
    rec, lane, _ = recorder
    first, second = str(uuid4()), str(uuid4())
    rec.start(first)
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    first_path = rec.snapshot()['path']
    rec.stop('session_replaced')
    rec.start(second)
    wait_for(lambda:len(lane.processes)==2 and rec.snapshot()['status']=='RECORDING')
    assert lane.processes[0].reaped and lane.signals==[(lane.processes[0].pid, signal.SIGINT)]
    assert rec.snapshot()['session_id']==second and first_path!=rec.snapshot()['path']
    assert (Path(first_path)/'raw/sample.db3').exists()
    assert (Path(rec.snapshot()['path'])/'raw/sample.db3').exists()


@pytest.mark.parametrize('stage', ['disk','launch'])
def test_slow_startup_never_blocks_cancellation_or_control_loop(recorder, stage):
    from foothold_agent.go2_direct.server import DriveSession
    rec, lane, _ = recorder
    entered, release = threading.Event(), threading.Event()
    original = rec.disk_usage if stage=='disk' else rec.popen
    def slow(*args, **kwargs):
        entered.set()
        release.wait(2)
        return original(*args, **kwargs)
    if stage=='disk':rec.disk_usage = slow
    else:rec.popen = slow
    try:
        rec.start(str(uuid4()))
        assert entered.wait(1)
        feedback=NS(telemetry=lambda:{},sample=lambda:None,posture_snapshot=lambda:dict(state='UNKNOWN',mode=None))
        session=DriveSession(feedback);session.connect()
        before = time.monotonic()
        rec.stop('cancelled')
        effects = session.receive({'t':'stop','stop_ref':1})
        assert time.monotonic()-before < .1 and session.core.latch
        assert any(c.kind=='stop' for c in effects.motion)
    finally:
        release.set()
    if stage=='launch':
        wait_for(lambda:bool(lane.signals))
        wait_for(lambda:lane.processes[0].reaped)
    else:
        time.sleep(.03)
        assert not lane.calls


@pytest.mark.parametrize('operation', ['save','cancel','disconnect','close'])
def test_onboard_integration_stops_raw_and_mapping_remains_independent(tmp_path, operation):
    lane = ProcessLane()
    def service_run(action, name):
        return 3 if action=='is-active' else 0
    rt = runtime(tmp_path, service_run=service_run)
    rt.env.update(FH_MAPPING_SERVICE_CONTROL_ENABLED='true', FH_MAPPING_RAW_RECORD_ENABLED='true',
                  FH_MAPPING_RAW_RECORD_DIR=str(tmp_path/'sessions'))
    rt.raw.popen, rt.raw.killpg = lane.popen, lane.killpg
    rt.raw.disk_usage = lambda _:NS(free=MIN_FREE_BYTES)
    rt.raw.poll_interval = .005
    try:
        rt.online = True
        start = command();rt.command(start);rt.step()
        wait_for(lambda:rt.raw.snapshot()['status']=='RECORDING')
        rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud());rt.step()
        assert rt.core.status=='RUNNING' and rt.core.cells
        body = rt.report_body()[0]
        assert '원본 녹화 켜짐' in body['reason'] and 'bytes' in body['reason']
        assert not any('raw' in k for k in body)
        if operation in ('save','cancel'):
            rt.command(command(operation,start))
        elif operation=='disconnect':
            rt.suspend()
            rt.disconnected_since=rt.now()-301
            rt.cleanup_disconnected()
        else:rt.close()
        wait_for(lambda:rt.raw.snapshot()['status']=='STOPPED')
        assert len(lane.signals)==1 and rt.core.cells
        if operation=='save':assert rt.services.status=='STARTED'
    finally:
        rt.close()
        if rt.raw.thread:rt.raw.thread.join(2)
        if rt.services.thread:rt.services.thread.join(2)
        rt.io.shutdown(wait=True)


def test_agent_run_shutdown_awaits_raw_flush_without_blocking_loop(tmp_path):
    lane = ProcessLane()
    lane.hold_flush = True
    rt = runtime(tmp_path, service_run=lambda action, name:3 if action=='is-active' else 0)
    rt.env.update(FH_MAPPING_SERVICE_CONTROL_ENABLED='true', FH_MAPPING_RAW_RECORD_ENABLED='true',
                  FH_MAPPING_RAW_RECORD_DIR=str(tmp_path/'sessions'))
    rt.raw.popen, rt.raw.killpg = lane.popen, lane.killpg
    rt.raw.disk_usage = lambda _:NS(free=MIN_FREE_BYTES)
    rt.raw.poll_interval = .005
    rt.channel = NS(cloud_bus=NS(subscribe=lambda *args, **kwargs:NS(Close=lambda:None)))
    async def check():
        task = asyncio.create_task(rt.run())
        try:
            await asyncio.sleep(.03)
            rt.command(command())
            deadline = time.monotonic()+2
            while not lane.processes and time.monotonic()<deadline:
                await asyncio.sleep(.005)
            assert lane.processes
            task.cancel()
            while not lane.signals and time.monotonic()<deadline:
                await asyncio.sleep(.005)
            assert lane.signals and not task.done()
            lane.processes[0].release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert lane.processes[0].reaped and not rt.raw.thread.is_alive()
        finally:
            for process in lane.processes:process.release.set()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
    try:
        asyncio.run(check())
    finally:
        rt.close()
        if rt.raw.thread:rt.raw.thread.join(2)
        if rt.thread:rt.thread.join(2)
        if rt.services.thread:rt.services.thread.join(2)
        rt.io.shutdown(wait=True)


def test_raw_switch_cannot_bypass_disabled_service_control(tmp_path):
    rt = runtime(tmp_path)
    lane = ProcessLane()
    rt.env['FH_MAPPING_RAW_RECORD_ENABLED'] = 'true'
    rt.raw.popen = lane.popen
    try:
        rt.online = True
        rt.command(command());rt.step()
        wait_for(lambda:rt.raw.snapshot()['status']=='SKIPPED')
        assert rt.services.status=='DISABLED' and rt.raw.snapshot()['cause']=='services_unavailable'
        assert not lane.calls
    finally:
        rt.close()
        if rt.raw.thread:rt.raw.thread.join(2)
        rt.io.shutdown(wait=True)


@pytest.mark.parametrize('scenario', ['launch_failure','limit','low_space'])
def test_recording_outcomes_do_not_prevent_live_mapping_and_reason_fits_contract(tmp_path, scenario):
    from apps.contracts.models import MappingProgress
    rt = runtime(tmp_path, service_run=lambda action, name:3 if action=='is-active' else 0)
    rt.env.update(FH_MAPPING_SERVICE_CONTROL_ENABLED='true', FH_MAPPING_RAW_RECORD_ENABLED='true',
                  FH_MAPPING_RAW_RECORD_DIR=str(tmp_path/'sessions'))
    rt.raw.disk_usage = lambda _:NS(free=MIN_FREE_BYTES)
    def fail(*args, **kwargs):raise OSError('missing ros2')
    lane = ProcessLane()
    rt.raw.popen, rt.raw.killpg = lane.popen, lane.killpg
    rt.raw.poll_interval = .005
    if scenario=='launch_failure':
        rt.raw.popen = fail
        expected_status, expected_reason = 'FAILED', '원본 녹화 실패'
    elif scenario=='limit':
        free = NS(value=MIN_FREE_BYTES)
        rt.raw.disk_usage = lambda _:NS(free=free.value)
        rt.raw.size = lambda _:free.__setattr__('value', RUN_MIN_FREE_BYTES-1) or MAX_BYTES
        expected_status, expected_reason = 'LIMIT', '원본 녹화 남은 공간 부족으로 멈춤'
    else:
        rt.raw.disk_usage = lambda _:NS(free=MIN_FREE_BYTES-1)
        expected_status, expected_reason = 'SKIPPED', '원본 녹화 건너뜀'
    try:
        rt.online = True
        rt.command(command());rt.step()
        wait_for(lambda:rt.raw.snapshot()['status']==expected_status)
        rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud());rt.step()
        assert rt.core.status=='RUNNING' and rt.core.cells
        rt.core.reason = '가'*200
        body = rt.report_body()[0]
        assert len(body['reason'])<=200 and expected_reason in body['reason']
        MappingProgress.model_validate({k:v for k,v in body.items() if k!='t'})
    finally:
        rt.close()
        rt.raw.thread.join(2)
        rt.services.thread.join(2)
        rt.io.shutdown(wait=True)


def test_save_uploads_after_flush_and_cancel_does_not(recorder):
    rec, lane, _ = recorder
    seen, gate = [], threading.Event()
    rec.uploader = lambda session, folder: (seen.append((session, folder, rec.snapshot()['status'])),
                                            gate.set(), {'state': 'QUEUED'})[2]
    lane.hold_flush = True
    sid = str(uuid4())
    rec.start(sid)
    wait_for(lambda: rec.snapshot()['status'] == 'RECORDING')
    rec.stop('save_requested')
    time.sleep(.05)
    assert not seen  # never while the bag is still flushing
    lane.processes[-1].release.set()
    assert gate.wait(2)
    session, folder, status = seen[0]
    assert session == sid and folder.name == 'raw' and (folder / 'sample.db3').exists()
    assert status not in ('RECORDING', 'STOPPING') and rec.uploads[sid] == 'UPLOADED'
    rec.stop('save_requested')  # repeated save: one upload only
    time.sleep(.05)
    assert len(seen) == 1

    lane.hold_flush = False
    other = str(uuid4())
    rec.start(other)
    wait_for(lambda: rec.snapshot()['session_id'] == other and rec.snapshot()['status'] == 'RECORDING')
    rec.stop('cancelled')
    wait_for(lambda: rec.snapshot()['status'] == 'STOPPED')
    time.sleep(.05)
    assert len(seen) == 1 and other not in rec.uploads


def test_upload_failure_retries_and_keeps_the_bag(recorder):
    rec, lane, _ = recorder
    calls = []
    def broken(session, folder):
        calls.append(session)
        raise OSError('link down')
    rec.uploader, rec.upload_backoff_s = broken, 0
    sid = str(uuid4())
    rec.start(sid)
    wait_for(lambda: rec.snapshot()['status'] == 'RECORDING')
    rec.stop('save_requested')
    wait_for(lambda: rec.uploads.get(sid) == 'FAILED')
    assert calls == [sid] * 3
    assert (Path(rec.env['FH_MAPPING_RAW_RECORD_DIR']) / f'map-{sid}' / 'raw' / 'sample.db3').exists()


def test_upload_waits_for_the_saved_bag_even_when_a_new_session_starts(recorder):
    """Codex P2: a new session replacing the shared state is not proof that the old bag is closed."""
    rec, lane, _ = recorder
    seen = []
    rec.uploader = lambda session, folder: seen.append(session) or {'state': 'QUEUED'}
    lane.hold_flush = True
    first = str(uuid4())
    rec.start(first)
    wait_for(lambda: rec.snapshot()['status'] == 'RECORDING')
    rec.stop('save_requested')
    rec.start(str(uuid4()))                 # operator starts the next map while the bag flushes
    time.sleep(.1)
    assert not seen and rec.uploads[first] == 'WAITING'
    lane.processes[0].release.set()          # SIGINT flush completes, child reaped
    wait_for(lambda: seen == [first])
    assert rec.uploads[first] == 'UPLOADED'


def test_save_before_the_recorder_picked_the_session_resolves_at_once(recorder):
    """Codex P3: nothing was recording, so do not wait 15 minutes for a flush."""
    rec, lane, _ = recorder
    seen = []
    rec.uploader = lambda session, folder: seen.append(session)
    lane.hold_flush = True
    first = str(uuid4())
    rec.start(first)
    wait_for(lambda: rec.snapshot()['status'] == 'RECORDING')
    rec.stop('session_ended')                # first bag is still flushing: the worker is busy
    second = str(uuid4())
    rec.start(second)
    rec.stop('save_requested')               # saved before the worker could pick it up
    assert rec.uploads[second] == 'NO_RECORDING' and not seen
    lane.processes[0].release.set()


# ---------- 검토 REVIEW-decide1322-1130 조건 1 · 전체 상한은 서버와 같게 ----------

def test_total_cap_matches_server_and_is_injectable(tmp_path):
    from apps.server.fh_server.slam_post_job import MAX_RAW_BYTES
    from foothold_agent.mapping.raw_recording import RAW_SESSION_MAX_BYTES
    assert RAW_SESSION_MAX_BYTES == MAX_RAW_BYTES  # 녹화를 다 해 놓고 올리기에서 잃지 않게
    services = NS(status='STARTED', receiving_ready=lambda:True)
    env = {'FH_MAPPING_RAW_RECORD_ENABLED':'true', 'FH_MAPPING_RAW_RECORD_DIR':str(tmp_path)}
    assert RawRecorder(env, lambda:True, services).max_bytes == MAX_RAW_BYTES
    assert RawRecorder({**env, 'FH_MAPPING_RAW_MAX_BYTES':'5000'}, lambda:True, services).max_bytes == 5000
    assert RawRecorder(env, lambda:True, services, max_bytes=777).max_bytes == 777
    for bad in ('0', '-1', 'big'):
        assert RawRecorder({**env, 'FH_MAPPING_RAW_MAX_BYTES':bad}, lambda:True, services).max_bytes == MAX_RAW_BYTES


def test_total_cap_stops_only_recorder_before_server_limit_with_reason(recorder):
    from foothold_agent.mapping.raw_recording import RAW_STOP_HEADROOM_BYTES
    rec, lane, _ = recorder
    rec.max_bytes = RAW_STOP_HEADROOM_BYTES + 1000  # 작은 상한
    count = NS(value=0)
    rec.size = lambda _:count.value
    sid = str(uuid4())
    rec.start(sid)
    wait_for(lambda:rec.snapshot()['status']=='RECORDING')
    count.value = 999  # 상한 - 여유 밑: 계속
    time.sleep(.03)
    assert rec.snapshot()['status']=='RECORDING' and not lane.signals
    count.value = 1000  # 상한 - 여유에 닿음: 녹화만 멈춤 (SIGINT 정리 뒤에도 서버 상한 안)
    wait_for(lambda:rec.snapshot()['status']=='LIMIT')
    assert rec.snapshot()['cause']=='total_limit' and len(lane.signals)==1
    assert rec.services.status=='STARTED' and len(rec.services.owned)==1
    assert '전체 상한' in rec.reason(sid) and 'total_limit' in rec.reason(sid)
    time.sleep(.03)
    assert len(lane.calls)==1


# ---------- 팀장 12/04 17:54 · 저장 없이 끝난 스캔도 원본을 서버 GLIM 으로 ----------

@pytest.mark.parametrize('how', ['observation_lost', 'stop_observation', 'session_ended', 'free_space_low'])
def test_scan_ended_without_save_still_uploads_once(recorder, how):
    rec, lane, allowed = recorder
    seen = []
    rec.uploader = lambda session, folder: seen.append((session, folder)) or {'state': 'QUEUED'}
    free = NS(value=MIN_FREE_BYTES)
    rec.disk_usage = lambda _: NS(free=free.value)
    sid = str(uuid4())
    rec.start(sid)
    wait_for(lambda: rec.snapshot()['status'] == 'RECORDING')
    if how == 'observation_lost':
        allowed.value = False            # recorder stops on its own, nobody calls stop()
    elif how == 'free_space_low':
        free.value = RUN_MIN_FREE_BYTES - 1
    else:
        rec.stop('observation_unavailable' if how == 'stop_observation' else 'session_ended')
    wait_for(lambda: rec.uploads.get(sid) == 'UPLOADED')
    assert seen[0][0] == sid and seen[0][1].name == 'raw' and (seen[0][1] / 'sample.db3').exists()
    rec.stop('save_requested')           # a later save or end never uploads twice
    rec.stop('observation_unavailable')
    time.sleep(.05)
    assert len(seen) == 1


def test_cancel_after_recorder_stopped_itself_does_not_upload_twice(recorder):
    rec, lane, allowed = recorder
    seen = []
    rec.uploader = lambda session, folder: seen.append(session) or {'state': 'QUEUED'}
    sid = str(uuid4())
    rec.start(sid)
    wait_for(lambda: rec.snapshot()['status'] == 'RECORDING')
    rec.stop('agent_closed')
    wait_for(lambda: rec.snapshot()['status'] == 'STOPPED')
    time.sleep(.05)
    assert not seen and sid not in rec.uploads


# ---------- 팀장 12/04 17:54 · 스캔하는 동안만 배경 기록 쉼 ----------

def test_background_pauses_only_active_units_while_scanning_and_restarts_them(tmp_path):
    from foothold_agent.mapping.background import Background
    calls = []
    active = {'foothold-factory-record.service'}
    def run(action, unit):
        calls.append((action, unit))
        return 0 if action != 'is-active' or unit in active else 3
    flag = tmp_path / 'scan-active'
    bg = Background({'FH_SCAN_ACTIVE_FLAG': str(flag),
                     'FH_SCAN_PAUSE_UNITS': 'foothold-factory-record,foothold-off,foothold-depth,foothold-robot'}, run=run)
    assert bg.units == ('foothold-factory-record', 'foothold-off')   # 카메라 · 에이전트 단위는 멈추지 않는다
    assert bg.update(False) is None
    bg.update(True).result(2)
    assert flag.exists() and ('stop', 'foothold-factory-record.service') in calls
    assert ('stop', 'foothold-off.service') not in calls             # 꺼져 있던 단위는 건드리지 않음
    assert bg.update(True) is None                                     # 5 초 안 되풀이: 일 없음
    bg.update(False).result(2)
    assert not flag.exists() and calls[-1] == ('start', 'foothold-factory-record.service')
    assert [c for c in calls if c[0] == 'start'] == [('start', 'foothold-factory-record.service')]
    bg.update(True).result(2)
    bg.close()                                                         # 에이전트가 끝나도 다시 켠다
    assert not flag.exists() and calls[-1] == ('start', 'foothold-factory-record.service')


def test_depth_health_pause_reads_only_a_fresh_flag(tmp_path):
    import os
    from foothold_agent.policy.depth_health import scan_paused
    flag = tmp_path / 'scan-active'
    assert not scan_paused(flag)
    flag.write_text('1')
    assert scan_paused(flag)
    old = time.time() - 60
    os.utime(flag, (old, old))
    assert not scan_paused(flag)                                       # 에이전트가 죽어 남은 파일은 무시


def test_recording_starts_at_press_while_pointlio_restarts(recorder):
    """팀장 12/05: 스캔 시작이 Point-LIO 다시 켜기 · IMU 초기화 (최대 30 초) 를 기다리지 않고 원본은 누른 순간부터."""
    rec, lane, _ = recorder
    rec.services.status = 'STARTING'
    rec.start(str(uuid4()))
    wait_for(lambda: rec.snapshot()['status'] == 'RECORDING')
    assert len(lane.calls) == 1
    rec.services.status = 'STARTED'
    time.sleep(.03)
    assert rec.snapshot()['status'] == 'RECORDING'
    rec.services.status = 'FAILED'   # the start failed after all: the recording ends with it
    wait_for(lambda: rec.snapshot()['status'] == 'STOPPED')
    assert rec.snapshot()['cause'] == 'services_ended'
