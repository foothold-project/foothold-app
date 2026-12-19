"""Media uses setup body evidence; all SDK, neighbor and HTTP samples are fake."""
import asyncio
import builtins
import io
import socket
import threading
import time
from dataclasses import replace
from types import SimpleNamespace as NS
from urllib.error import HTTPError

import pytest

from foothold_agent.go2_direct.approval import Approval
from foothold_agent.go2_direct.identity import neighbor_identity
from foothold_agent.go2_direct.media import Publisher, Source, approved_publisher
from foothold_agent.go2_readonly.sdk import Subscriptions
from foothold_agent.setup.identity import MacIdentity, mounted_binding
from foothold_agent.setup.runtime import Inputs
from test_go2_feedback import low
from test_go2_drive_media import cloud
from test_setup_pairing import NIC_VALUE, credentials

MAC = '02:00:00:00:00:11'


def recorder():
    return NS(start=lambda: None, rgb=lambda _: None, lidar=lambda _: None)


@pytest.mark.parametrize('failure', [None, 'different-mac', 'missing-neighbor', 'expired',
                                    'missing-identity', 'binding', 'saved-mac', 'serial-conflict'])
@pytest.mark.parametrize('serial_none', [False, True])
def test_mac_media_reuses_current_connection_identity(monkeypatch, caplog, failure, serial_none):
    import foothold_agent.go2_direct.media as media
    inputs = Inputs()
    inputs.lowstate(low(1, sn=(0, 0)))
    rows = [dict(dst='192.168.123.161', lladdr=MAC, state=['REACHABLE']),
            dict(dst='192.168.123.200', state=['FAILED'])]
    identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs,
        query=lambda nic: neighbor_identity(nic, entries=rows))
    identity.check()
    # The old manual-trial policy rejects this exact snapshot.
    with pytest.raises(PermissionError):
        neighbor_identity(NIC_VALUE.name, entries=rows, exclusive=True)
    creds = replace(credentials(), robot_serial=identity.serial, robot_mac=MAC,
                    identity_source='mac', mounted_binding=mounted_binding(NIC_VALUE, MAC, computer=lambda:'a'*64))
    if serial_none:
        creds = NS(robot_id=creds.robot_id, link=creds.link, robot_serial=None,
                   robot_mac=MAC, identity_source='mac', mounted_binding=creds.mounted_binding)
    if failure in ('different-mac', 'missing-neighbor'):
        if failure == 'different-mac': rows[0]['lladdr'] = '02:00:00:00:00:22'
        else: rows.pop(0)
        with pytest.raises(PermissionError): identity.check()
    elif failure == 'expired': identity.checked = float('-inf')
    elif failure == 'missing-identity': inputs.mac_identity = None
    elif failure == 'binding': creds.mounted_binding['robot_mac'] = '02:00:00:00:00:22'
    elif failure == 'saved-mac':
        creds = NS(robot_id=creds.robot_id, link=creds.link, robot_mac='02:00:00:00:00:22',
                   identity_source='mac', mounted_binding=None)
    elif failure == 'serial-conflict': inputs.lowstate(low(2, sn=(1, 2)))
    subscriptions = Subscriptions(inputs, NIC_VALUE.name)
    subscriptions._started = True
    opened = []
    class Subscription:
        def Close(self): pass
    def subscribe(topic, callback):
        opened.append(topic)
        callback(cloud())
        return Subscription()
    subscriptions.cloud = subscribe
    subscriptions.odometry = lambda _: Subscription()
    class Camera:
        def __init__(self): opened.append('camera')
        def SetTimeout(self, _): pass
        def Init(self): pass
        def GetImageSample(self): return 0, b'fake-jpeg'
    original = builtins.__import__
    def fake_import(name, *args, **kwargs):
        if name == 'unitree_sdk2py.go2.video.video_client': return NS(VideoClient=Camera)
        assert not name.startswith(('unitree_sdk2py', 'cyclonedds'))
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', fake_import)
    monkeypatch.setattr(socket, 'if_nameindex', lambda: [(7, NIC_VALUE.name)])
    monkeypatch.setattr(media, 'video', lambda _: (dict(t='media.video'), None))
    enabled = [True]
    publisher = approved_publisher(creds, Approval(NIC_VALUE.name, identity.serial, time.time()+60),
                                   subscriptions, recorder(), lambda: enabled[0])
    source = publisher.source
    assert publisher.channels == ('rgb', 'lidar')
    assert source.depth_source is None
    source.last_odom_points = float('-inf')
    try:
        if failure:
            source.camera(); source.lidar()
            assert source.sample('depth') is None
            assert opened == [] and source.sample('rgb') is None and source.sample('lidar') is None
            assert 'GO2_MEDIA start_failed reason=identity' in caplog.text
            assert MAC not in caplog.text and '192.168.' not in caplog.text
        else:
            source.start()
            deadline = time.monotonic()+.15
            while (source.sample('rgb') is None or source.sample('lidar') is None) and time.monotonic()<deadline:
                time.sleep(.002)
            assert source.sample('rgb')[1]['seq'] == 1
            assert source.sample('lidar')[1]['count'] == 1
            assert 'camera' in opened and 'rt/utlidar/cloud' in opened
            assert source.sample('depth') is None
            enabled[0] = False
            assert source.sample('rgb') is None and source.sample('lidar') is None
            enabled[0] = True
            identity.checked = float('-inf')
            assert source.sample('depth') is None
            with pytest.raises(PermissionError): source.factory({}, subscriptions, identity.serial)
    finally:
        source.close()
        for thread in source.threads: thread.join(timeout=.5)
        publisher.executor.shutdown(wait=True)


def test_start_failure_logs_only_reason_and_state_changes(caplog):
    source = Source(NS(approval=NS(robot_serial='fake')), {}, None,
                    recorder=recorder(), include_depth=False)
    for _ in range(2): source.start_failed('rgb', PermissionError('private-mac-token'))
    source.start_ready('rgb')
    source.start_failed('rgb', PermissionError('private-mac-token'))
    assert caplog.text.count('GO2_MEDIA start_failed reason=identity channel=rgb') == 2
    assert 'private-mac-token' not in caplog.text


def test_retiring_approval_cannot_duplicate_video_reader_or_publish_late_frame(monkeypatch):
    import foothold_agent.go2_direct.media as media
    from test_setup_pairing import SERIAL

    entered, release = threading.Event(), threading.Event()
    clients, reads, recorded = [], [], []
    class Camera:
        def __init__(self): clients.append(self)
        def SetTimeout(self, timeout): pass
        def Init(self): pass
        def GetImageSample(self):
            reads.append(self)
            if len(reads) == 1:
                entered.set()
                assert release.wait(3)
                return 0, b'retired'
            return 0, b'current'

    original = builtins.__import__
    def sdk_import(name, *args, **kwargs):
        if name == 'unitree_sdk2py.go2.video.video_client': return NS(VideoClient=Camera)
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', sdk_import)
    monkeypatch.setattr(socket, 'if_nameindex', lambda: [(7, NIC_VALUE.name)])
    monkeypatch.setattr(media, 'video', lambda _: (dict(t='media.video'), None))
    channel = Subscriptions(NS(), NIC_VALUE.name)
    channel._started = True
    active = [0]
    publishers = [approved_publisher(credentials(), Approval(NIC_VALUE.name, SERIAL, time.time()+60),
        channel, NS(rgb=recorded.append), lambda i=i: active[0] == i) for i in range(2)]
    old, current = [p.source for p in publishers]
    old_worker = threading.Thread(target=old.camera, daemon=True)
    overlapping_worker = threading.Thread(target=current.camera, daemon=True)
    new_worker = threading.Thread(target=current.camera, daemon=True)
    try:
        old_worker.start()
        assert entered.wait(1)
        active[0] = 1
        old.close()
        overlapping_worker.start()
        overlapping_worker.join(.5)
        assert not overlapping_worker.is_alive()
        assert len(clients) == len(reads) == 1
        release.set()
        old_worker.join(1)
        assert not old_worker.is_alive() and not recorded and not old.latest
        new_worker.start()
        deadline = time.monotonic()+1
        while current.sample('rgb') is None and time.monotonic()<deadline:
            time.sleep(.005)
        assert current.sample('rgb')[1]['epoch'] == current.epoch
        assert clients == [reads[0]] and all(reader is clients[0] for reader in reads)
        assert recorded and set(recorded) == {b'current'}
    finally:
        release.set()
        for publisher in publishers:
            publisher.source.close()
            publisher.executor.shutdown(wait=True)
        for worker in (old_worker, overlapping_worker, new_worker):
            if worker.ident is not None:
                worker.join(1)


def test_publisher_start_failure_is_reported_and_cleaned_up(caplog):
    closed = []
    def fail(): raise PermissionError('private start failure')
    source = NS(start=fail, close=lambda: closed.append(True))
    publisher = Publisher(NS(), {}, None, source_factory=lambda *args: source)
    with pytest.raises(PermissionError): asyncio.run(publisher.run())
    assert closed == [True]
    assert caplog.text.count('GO2_MEDIA start_failed reason=identity') == 1
    assert 'private start failure' not in caplog.text
    with pytest.raises(RuntimeError): publisher.executor.submit(lambda: None)


@pytest.mark.parametrize('failure', ['read-timeout', 'rejected-status', 'http-error', 'open-timeout', 'success'])
def test_upload_closes_responses_on_success_and_failure(failure):
    publisher = Publisher(NS(link=credentials().link), {}, None, source_factory=lambda *args: None)
    closed = []
    class Response:
        status = 409 if failure == 'rejected-status' else 202
        def read(self, _):
            if failure == 'read-timeout': raise TimeoutError('fake timeout')
        def close(self): closed.append(True)
    fp = io.BytesIO(b'fake response')
    error = HTTPError('https://example.invalid', 409, 'fake rejection', {}, fp)
    def open_response(request, timeout):
        assert timeout == .9 and request.get_header('Connection') == 'close'
        if failure == 'http-error': raise error
        if failure == 'open-timeout': raise TimeoutError('fake timeout before response')
        return Response()
    publisher.opener = NS(open=open_response)
    try:
        if failure == 'success': publisher.upload('rgb', {}, None)
        else:
            with pytest.raises((TimeoutError, ValueError, HTTPError)):
                publisher.upload('rgb', {}, None)
        assert closed == ([] if failure in ('http-error', 'open-timeout') else [True])
        if failure == 'http-error': assert fp.closed
    finally: publisher.executor.shutdown(wait=True)


def test_cancelled_upload_worker_eventually_closes_response():
    publisher = Publisher(NS(link=credentials().link), {}, None, source_factory=lambda *args: None)
    entered, release, closed = threading.Event(), threading.Event(), threading.Event()
    class Response:
        status = 202
        def read(self, _):
            entered.set()
            assert release.wait(1)
            raise TimeoutError('fake socket timeout after caller cancellation')
        def close(self): closed.set()
    publisher.opener = NS(open=lambda *args, **kwargs: Response())
    async def scenario():
        future = asyncio.get_running_loop().run_in_executor(publisher.executor, publisher.upload, 'rgb', {}, None)
        while not entered.is_set(): await asyncio.sleep(.001)
        with pytest.raises(TimeoutError): await asyncio.wait_for(future, .01)
        assert not closed.is_set()
        release.set()
        while not closed.is_set(): await asyncio.sleep(.001)
    try: asyncio.run(asyncio.wait_for(scenario(), 2))
    finally:
        release.set()
        publisher.executor.shutdown(wait=True)
    assert closed.is_set()


@pytest.mark.parametrize('expires', [None, 'past'])
def test_view_media_uploads_without_field_approval(monkeypatch, expires):
    """승인 값이 없거나 지난 뒤에도 연결 세션 · 몸 확인만으로 rgb · lidar 를 서버에 올린다."""
    import foothold_agent.go2_direct.media as media
    inputs = Inputs()
    inputs.lowstate(low(1, sn=(0, 0)))
    rows = [dict(dst='192.168.123.161', lladdr=MAC, state=['REACHABLE'])]
    identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs,
        query=lambda nic: neighbor_identity(nic, entries=rows))
    identity.check()
    creds = replace(credentials(), robot_serial=identity.serial, robot_mac=MAC,
                    identity_source='mac', mounted_binding=mounted_binding(NIC_VALUE, MAC, computer=lambda:'a'*64))
    subscriptions = Subscriptions(inputs, NIC_VALUE.name)
    subscriptions._started = True
    class Subscription:
        def Close(self): pass
    def subscribe(topic, callback):
        callback(cloud())
        return Subscription()
    subscriptions.cloud = subscribe
    subscriptions.odometry = lambda _: Subscription()
    class Camera:
        def SetTimeout(self, _): pass
        def Init(self): pass
        def GetImageSample(self): return 0, b'fake-jpeg'
    original = builtins.__import__
    def fake_import(name, *args, **kwargs):
        if name == 'unitree_sdk2py.go2.video.video_client': return NS(VideoClient=Camera)
        assert not name.startswith(('unitree_sdk2py', 'cyclonedds'))
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', fake_import)
    monkeypatch.setattr(socket, 'if_nameindex', lambda: [(7, NIC_VALUE.name)])
    monkeypatch.setattr(media, 'video', lambda _: (dict(t='media.video'), None))
    expiry = float('-inf') if expires is None else time.time()-1
    session = [True]
    publisher = approved_publisher(creds, Approval(NIC_VALUE.name, identity.serial, expiry),
                                   subscriptions, recorder(), lambda: session[0])
    uploads = []
    publisher.upload = lambda channel, header, payload, attempt=None: uploads.append((channel, header['t']))
    source = publisher.source
    source.last_odom_points = float('-inf')

    async def scenario():
        task = asyncio.create_task(publisher.run())
        async with asyncio.timeout(3):
            while not ({('rgb', 'media.video'), ('lidar', 'media.points')} <= set(uploads)):
                assert not task.done()
                await asyncio.sleep(.01)
        # 연결 세션이 끊기면 몸 확인 전에 막힌다.
        session[0] = False
        with pytest.raises(PermissionError): source.factory({}, subscriptions, identity.serial)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    try:
        asyncio.run(scenario())
    finally:
        source.close()
        for thread in source.threads: thread.join(timeout=.5)
        publisher.executor.shutdown(wait=True)


def test_pre_approval_lidar_scan_never_reaches_recording():
    """승인 전에 받은 lidar 스캔은 승인이 그 사이 켜져도 디스크 기록으로 가지 않는다 (Codex P2)."""
    from foothold_agent.setup.runtime import ApprovedRecording
    saved, approval = [], [None]
    shared = NS(start=lambda: None, rgb=lambda _: None, lidar=saved.append)
    publisher = approved_publisher(credentials(), Approval(NIC_VALUE.name, 'fake', float('-inf')),
                                   NS(state=NS(mac_identity=None)),
                                   ApprovedRecording(shared, lambda: approval[0]), lambda: True)
    source = publisher.source
    source.last_odom_points = float('-inf')
    def scan(n):
        message = cloud()
        message.header.stamp.nanosec = n  # each scan is a new sensor sample
        source.next_cloud = source.next_lidar_publish = float('-inf')
        source.cloud(message)
    try:
        scan(1)                        # 승인 전 수신
        approval[0] = object()         # 수신과 꺼내기 사이에 승인
        source.publish_clouds()
        assert saved == [] and source.sample('lidar') is not None  # 보기는 그대로
        scan(2)                        # 승인 중 수신
        source.publish_clouds()
        assert len(saved) == 1
        scan(3)                        # 이 승인 중 수신
        approval[0] = object()         # 다른 승인으로 바뀜
        source.publish_clouds()
        assert len(saved) == 1
    finally:
        source.close()
        publisher.executor.shutdown(wait=True)


@pytest.mark.parametrize('stall', ['blocked_call', 'no_sample'])
def test_approved_camera_stall_builds_a_new_video_client_and_is_bounded(monkeypatch, caplog, stall):
    """Codex 5 차 1: 승인 경로 factory 가 channel.video_client 를 다시 주어, 재열기 4 회에도 막힌 VideoClient 하나만 썼다."""
    import foothold_agent.go2_direct.media as media
    monkeypatch.setattr(media, 'MEDIA_IDLE_S', .3, raising=False)
    inputs = Inputs()
    inputs.lowstate(low(1, sn=(0, 0)))
    rows = [dict(dst='192.168.123.161', lladdr=MAC, state=['REACHABLE'])]
    identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs,
        query=lambda nic: neighbor_identity(nic, entries=rows))
    identity.check()
    creds = replace(credentials(), robot_serial=identity.serial, robot_mac=MAC,
                    identity_source='mac', mounted_binding=mounted_binding(NIC_VALUE, MAC, computer=lambda:'a'*64))
    subscriptions = Subscriptions(inputs, NIC_VALUE.name)
    subscriptions._started = True
    release, cameras, started = threading.Event(), [], time.monotonic()
    class Camera:
        def __init__(self):
            self.index = len(cameras)
            cameras.append(self)
        def SetTimeout(self, _): pass
        def Init(self): pass
        def GetImageSample(self):
            if self.index == 0 and time.monotonic()-started > .4:
                if stall == 'no_sample':
                    return 3104, None                               # 같은 객체가 예외 없이 계속 실패
                release.wait()                                      # 같은 객체 안에서 영영 막힘
            return 0, b'fake-jpeg'
    original = builtins.__import__
    def fake_import(name, *args, **kwargs):
        if name == 'unitree_sdk2py.go2.video.video_client': return NS(VideoClient=Camera)
        assert not name.startswith(('unitree_sdk2py', 'cyclonedds'))
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', fake_import)
    monkeypatch.setattr(socket, 'if_nameindex', lambda: [(7, NIC_VALUE.name)])
    monkeypatch.setattr(media, 'video', lambda _: (dict(t='media.video'), None))
    source = approved_publisher(creds, Approval(NIC_VALUE.name, identity.serial, time.time()+60),
                                subscriptions, recorder(), lambda: True).source
    def fresh():                                                    # setup 이 하듯 몸 증거를 늘 새로
        n = 1
        while not release.is_set():
            n += 1
            inputs.lowstate(low(n, sn=(0, 0)))
            identity.check()
            time.sleep(.05)
    current = getattr(source, 'camera_current', lambda generation: (lambda: True))
    threads = [threading.Thread(target=fresh, daemon=True),
               threading.Thread(target=source.observe, args=('rgb', source.camera, current(0)), daemon=True),
               threading.Thread(target=getattr(source, 'watch_camera', lambda: None), daemon=True)]
    for thread in threads:
        thread.start()
    try:
        end = time.monotonic()+5
        while time.monotonic() < end and not ((source.latest.get('rgb') or (0,))[0] > started+1.2):
            time.sleep(.05)
        assert (source.latest.get('rgb') or (0,))[0] > started+1.2, f'camera never came back ({len(cameras)} VideoClient)'
        assert len(cameras) == 2 and subscriptions.video_client is cameras[1]
    finally:
        release.set()
        source.close()


def test_camera_stays_within_the_client_bound_and_keeps_retrying_until_a_stuck_call_returns(monkeypatch, caplog):
    """Codex 5 차 2 · 6 차 1: 영구 막힘이면 SDK 객체가 쌓였고 (5 차), 상한 네 번을 다 쓴 뒤에는 오래 기다려도
    다시 열지 않았다 (6 차). 객체는 상한까지만 만들고, 막혔던 호출이 돌아오면 그 객체로 회복한다."""
    import foothold_agent.go2_direct.media as media
    monkeypatch.setattr(media, 'MEDIA_IDLE_S', .1, raising=False)
    monkeypatch.setattr(media, 'MEDIA_IDLE_MAX_S', .2, raising=False)
    clients, seen = [], []
    def factory(env, channel, serial):
        release = threading.Event()
        def sample():
            if not release.is_set():
                release.wait()                                      # 만든 객체마다 막힘 (풀릴 때까지)
            return 0, b'jpeg'
        clients.append(NS(GetImageSample=sample, release=release))
        return clients[-1]
    source = Source(NS(robot='r', approval=NS(robot_serial='fake')), {}, NS(), factory=factory,
                    include_depth=False, recorder=NS(lidar=lambda raw: None, rgb=lambda data: None),
                    authorize=lambda *a: None)
    source.convert_camera = lambda received, data, record, fence=None: seen.append(received)
    current = getattr(source, 'camera_current', lambda generation: (lambda: True))
    for target, args in ((source.observe, ('rgb', source.camera, current(0))), (getattr(source, 'watch_camera', lambda: None), ())):
        threading.Thread(target=target, args=args, daemon=True).start()
    limit = getattr(media, 'CAMERA_REOPEN_MAX', 4)
    try:
        end = time.monotonic()+12
        while time.monotonic() < end and len(clients) <= limit and 'reopen_wait' not in caplog.text and 'reopen_limit' not in caplog.text:
            time.sleep(.05)
        time.sleep(2.5)                                             # 다 쓴 뒤에도 더 만들지 않는다
        assert len(clients) <= limit, f'{len(clients)} VideoClient'
        assert caplog.text.count('GO2_MEDIA unresponsive channel=rgb action=restart_agent') == 1   # 8 차: 한 번 알림
        assert 'restart the agent' in getattr(source, 'stalled', {}).get('rgb', '')
        clients[0].release.set()                                    # 첫 객체의 막힌 호출이 돌아옴
        end = time.monotonic()+6
        while time.monotonic() < end and not seen:
            time.sleep(.05)
        assert seen, 'camera never retried after the bound'
        assert len(clients) <= limit
        assert 'rgb' not in source.stalled and 'GO2_MEDIA responsive channel=rgb' in caplog.text
    finally:
        for client in clients:
            client.release.set()
        source.close()
