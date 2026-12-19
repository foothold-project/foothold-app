"""Synthetic only: no participant, ROS process, SDK, robot or simulator."""
import asyncio
import base64
from datetime import datetime, timezone
from http.client import HTTPConnection
import json
import os
import re
import subprocess
import struct
import sys
import threading
import time
from types import SimpleNamespace as NS
from uuid import uuid4

# opencv-python's Qt bootstrap mutates LD_LIBRARY_PATH on import. Preserve the
# test runner's loader environment so unrelated SDK gate tests remain isolated.
_loader_path = os.environ.get('LD_LIBRARY_PATH')
import cv2
if _loader_path is None:
    os.environ.pop('LD_LIBRARY_PATH', None)
else:
    os.environ['LD_LIBRARY_PATH'] = _loader_path
import numpy as np
import pytest

from apps.contracts.models import MediaVideoFrame
from foothold_agent.depth.convert import raw_depth, compressed_depth, colour, MAX_BYTES
from foothold_agent.depth.discovery import image_topics, choose, notice, IMAGE, COMPRESSED, EMPTY
from foothold_agent.depth.source import Source, Publisher
from foothold_agent.setup.view import Status, make_server, PAGE


def raw(values=None, *, encoding='16UC1', big=False, padding=0):
    values = np.array([[0, 200, 1000], [2000, 5000, 8000]], dtype=np.uint16) if values is None else np.asarray(values)
    dtype = ('>' if big else '<')+('u2' if encoding == '16UC1' else 'f4')
    values = values.astype(dtype)
    h, w = values.shape
    return NS(width=w, height=h, encoding=encoding, step=w*values.itemsize+padding,
        is_bigendian=int(big), data=b''.join(row.tobytes()+b'\0'*padding for row in values),
        header=NS(frame_id='depth_optical_frame', stamp=NS(sec=1, nanosec=1)))


def compressed(values=None, *, encoding='16UC1', transport=True):
    values = np.array([[0, 200, 1000], [2000, 5000, 8000]], dtype=np.uint16) if values is None else np.asarray(values, dtype=np.uint16)
    ok, png = cv2.imencode('.png', values)
    assert ok
    return NS(format=encoding+('; compressedDepth png' if transport else '; png compressed'),
              data=(struct.pack('<iff', 0, 100., 0.) if transport else b'')+png.tobytes(),
              header=raw().header)


@pytest.mark.parametrize('encoding,big,padding', [('16UC1', False, 0), ('16UC1', True, 6),
    ('32FC1', False, 8), ('32FC1', True, 0)])
def test_raw_metric_endian_and_stride(encoding, big, padding):
    metres = np.array([[0., .2, 1.], [2., 5., 8.]])
    message = raw(metres*1000 if encoding == '16UC1' else metres, encoding=encoding, big=big, padding=padding)
    assert np.allclose(raw_depth(message), metres)
    header, payload = colour(message, .2, 5.)
    assert payload is None and header['depth_min_m'] == .2 and header['depth_max_m'] == 5.
    header.update(channel='depth', version='media/1', robot=str(uuid4()), epoch=1, episode_id=None,
                  seq=1, captured_at=datetime.now(timezone.utc).isoformat())
    MediaVideoFrame.model_validate(header)


def test_jpeg_bounds_colours_and_invalid_pixels():
    rng = np.random.default_rng(123)
    header, _ = colour(raw(rng.uniform(0, 15, (1080, 1920)), encoding='32FC1'))
    jpeg = base64.b64decode(header['jpeg'])
    assert len(jpeg) <= 65536 and (header['width'], header['height']) == (640, 360)
    decoded = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    assert decoded.shape == (360, 640, 3)
    # Wide blocks make JPEG bleed irrelevant; invalid values stay black.
    image = np.repeat(np.array([[.2, 5., 0., -1., np.nan, np.inf]], np.float32), 32, axis=0)
    image = np.repeat(image, 32, axis=1)
    header, _ = colour(raw(image, encoding='32FC1'))
    decoded = cv2.imdecode(np.frombuffer(base64.b64decode(header['jpeg']), np.uint8), cv2.IMREAD_COLOR)
    near, far = decoded[16, 16], decoded[16, 48]
    assert near[2] > near[0] and far[0] > far[2]
    assert np.max(decoded[16, [80, 112, 144, 176]]) < 10


@pytest.mark.parametrize('transport', [False, True, 'legacy'])
def test_compressed_16_bit_depth_png(transport):
    message = compressed(transport=transport)
    if transport=='legacy':message.format=message.format.replace(' png','')
    assert np.allclose(compressed_depth(message), raw_depth(raw()))
    header, _ = colour(message)
    assert header['source'] == 'go2_depth'


@pytest.mark.parametrize('legacy',[False,True])
def test_compressed_float_inverse_depth(legacy):
    message = compressed([[0, 100, 50]], encoding='32FC1')
    if legacy:message.format=message.format.replace(' png','')
    result = compressed_depth(message)
    assert np.isnan(result[0, 0]) and result[0, 1] == 1 and result[0, 2] == 2
    assert colour(message)[0]['depth_max_m'] == 5


@pytest.mark.parametrize('case', ['rgb', 'step', 'length', 'big', 'raster', 'maxbytes', 'range', 'reversed'])
def test_invalid_raw_or_range_rejected(case):
    message = raw()
    if case == 'rgb': message.encoding = 'rgb8'
    elif case == 'step': message.step = 1
    elif case == 'length': message.data = b'x'
    elif case == 'big': message.is_bigendian = True
    elif case == 'raster': message.width = 20000
    elif case == 'maxbytes': message.data = b'\0'*(MAX_BYTES+1)
    with pytest.raises(ValueError):
        colour(message, float('nan') if case == 'range' else 5. if case == 'reversed' else .2, 5.)


@pytest.mark.parametrize('case', ['rgb', 'rvl', 'empty', 'huge-raster', 'colour-png', 'float-no-header', 'parameters', 'truncated'])
def test_compressed_cannot_claim_colour_or_unbounded_raster(case, monkeypatch):
    message = compressed()
    if case == 'rgb': message.format = 'rgb8; jpeg compressed bgr8'
    elif case == 'rvl': message.format = '16UC1; compressedDepth rvl'
    elif case == 'empty': message.format = ''
    elif case == 'huge-raster':
        message.data = message.data[:28]+struct.pack('>II', 999999, 999999)+message.data[36:]
        monkeypatch.setattr(cv2, 'imdecode', lambda *_: pytest.fail('must check IHDR before native decode'))
    elif case == 'colour-png':
        message.data = message.data[:12]+cv2.imencode('.png', np.zeros((8, 8, 3), np.uint8))[1].tobytes()
    elif case == 'float-no-header': message = compressed(encoding='32FC1', transport=False)
    elif case == 'parameters': message = compressed(encoding='32FC1'); message.data = struct.pack('<iff', 0, float('inf'), 0)+message.data[12:]
    elif case == 'truncated': message.data = b'bad'
    with pytest.raises(ValueError): colour(message)


def endpoints(*names):
    return [NS(topic_name=name, type_name=kind) for name, kind in names]


@pytest.mark.parametrize('topic', [
    'rt/d435i/depth/image_rect_raw', 'rt/d435i/aligned_depth_to_color/image_raw',
    'rt/d455/depth/image_rect_raw', 'rt/d455/aligned_depth_to_color/image_raw',
])
def test_discovery_auto_selects_named_realsense_before_legacy_or_custom_depth(topic):
    rows = image_topics(endpoints((topic, IMAGE), ('rt/camera/depth/image_rect_raw', IMAGE),
        ('rt/custom/depth/image_raw', IMAGE), ('rt/d435i/color/image_raw', IMAGE)))
    assert choose(rows)['name'] == topic


@pytest.mark.parametrize('camera', ['d435i', 'd455'])
def test_discovery_prefers_realsense_rectified_depth_when_both_are_discovered(camera):
    rows = image_topics(endpoints((f'rt/{camera}/aligned_depth_to_color/image_raw', IMAGE),
        (f'rt/{camera}/depth/image_rect_raw', IMAGE), ('rt/camera/depth/image_rect_raw', IMAGE)))
    assert choose(rows)['name'] == f'rt/{camera}/depth/image_rect_raw'
    assert choose(list(reversed(rows)))['name'] == f'rt/{camera}/depth/image_rect_raw'
    assert choose(rows, f'/{camera}/aligned_depth_to_color/image_raw')['name'] == f'rt/{camera}/aligned_depth_to_color/image_raw'


@pytest.mark.parametrize('names', [
    ('rt/d455/depth/image_rect_raw',),
    ('rt/d455/aligned_depth_to_color/image_raw',),
    ('rt/d455/depth/image_rect_raw', 'rt/d455/aligned_depth_to_color/image_raw'),
])
def test_discovery_auto_selects_when_only_d455_is_discovered(names):
    rows = image_topics(endpoints(*((name, IMAGE) for name in names)))
    assert choose(rows)['name'] == names[0]


@pytest.mark.parametrize('d435i', [
    'rt/d435i/depth/image_rect_raw', 'rt/d435i/aligned_depth_to_color/image_raw',
])
@pytest.mark.parametrize('d455', [
    'rt/d455/depth/image_rect_raw', 'rt/d455/aligned_depth_to_color/image_raw',
])
def test_discovery_prefers_d435i_before_d455(d435i, d455):
    rows = image_topics(endpoints((d455, IMAGE), (d435i, IMAGE)))
    assert choose(rows)['name'] == d435i
    assert choose(list(reversed(rows)))['name'] == d435i


@pytest.mark.parametrize('preferred,other', [
    ('rt/camera/depth/image_rect_raw', 'rt/camera/depth/image_raw'),
    ('rt/camera/depth/image_raw', 'rt/camera/camera/depth/image_rect_raw'),
    ('rt/camera/camera/depth/image_rect_raw', 'rt/camera/aligned_depth_to_color/image_raw'),
    ('rt/camera/aligned_depth_to_color/image_raw', 'rt/depth/image_raw'),
    ('rt/depth/image_raw', 'rt/custom/depth/image_raw'),
])
def test_discovery_preserves_legacy_candidate_priority(preferred, other):
    rows = image_topics(endpoints((other, IMAGE), (preferred, IMAGE)))
    assert choose(rows)['name'] == preferred


@pytest.mark.parametrize('camera', ['d435i', 'd455'])
def test_discovery_does_not_auto_select_realsense_colour_or_unsupported_depth(camera):
    rows = image_topics(endpoints((f'rt/{camera}/color/image_raw', IMAGE),
        (f'rt/{camera}/depth/image_rect_raw', 'unsupported')))
    assert choose(rows) is None


def test_discovery_only_filter_default_candidates_and_explicit_choice():
    rows = image_topics(endpoints(('rt/lowstate', 'unitree_go::msg::dds_::LowState_'),
        ('rt/camera/depth/image_rect_raw', IMAGE), ('rt/camera/rgb/image_raw', IMAGE),
        ('rt/other/depth/compressedDepth', COMPRESSED), ('rt/camera/info', 'sensor_msgs::msg::dds_::CameraInfo_')))
    assert len(rows) == 4 and all(row['name'] != 'rt/lowstate' for row in rows)
    assert choose(rows)['name'] == 'rt/camera/depth/image_rect_raw'
    assert choose(rows, '/other/depth/compressedDepth')['type'] == COMPRESSED
    assert choose(rows, 'rt/camera/info') is None
    assert choose(rows, '/not/discovered') is None
    assert image_topics([NS(topic_name='x'*257, type_name=IMAGE)]) == []
    assert notice([], None) == EMPTY and '확장 장치' in EMPTY
    assert '고르세요' in notice(rows, None)
    ambiguous = image_topics(endpoints(('rt/a/depth/image', IMAGE), ('rt/b/depth/image', IMAGE)))
    assert choose(ambiguous) is None
    assert choose(image_topics(endpoints(('rt/custom/depth', IMAGE))))['name'] == 'rt/custom/depth'


def test_native_discovery_boundary_reads_only_publication_metadata(monkeypatch):
    from foothold_agent.depth.discovery import Discovery, shared_participant
    made=[]; publication=object()
    camera=endpoints(('rt/custom/depth',IMAGE))[0]
    camera.key='fake-camera'; camera.sample_info=NS(valid_data=True,instance_state=1)
    # Unrelated robot publishers cannot consume the bounded camera inventory.
    values=[NS(topic_name=f'rt/state{i}',type_name='State',key=str(i),
        sample_info=NS(valid_data=True,instance_state=1)) for i in range(64)]
    class Builtin:
        def __init__(self, participant, topic): made.append((participant,topic))
        def take(self, count): assert count==64; return values
    monkeypatch.setitem(sys.modules,'cyclonedds.builtin',NS(BuiltinDataReader=Builtin,BuiltinTopicDcpsPublication=publication))
    monkeypatch.setitem(sys.modules,'cyclonedds.core',NS(InstanceState=NS(Alive=1)))
    factory=NS(_ChannelFactory__initialized=True,_ChannelFactory__participant='existing-domain-zero-nic-participant')
    monkeypatch.setitem(sys.modules,'unitree_sdk2py.core.channel',NS(ChannelFactory=lambda:factory))
    assert shared_participant()=='existing-domain-zero-nic-participant'
    discovery=Discovery(shared_participant())
    assert discovery.poll()==[] and discovery.endpoints=={}
    values=[camera]
    assert len(discovery.poll())==1
    assert made==[('existing-domain-zero-nic-participant',publication)]
    camera.sample_info=NS(valid_data=False,instance_state=2)
    assert discovery.poll()==[]  # disposed publisher must disappear
    discovery.close()
    factory._ChannelFactory__initialized=False
    with pytest.raises(RuntimeError):shared_participant()


@pytest.mark.parametrize('desktop_controls',[False,True])
def test_laptop_projection_selection_and_request_boundaries(desktop_controls):
    status = Status()
    rows = image_topics(endpoints(('rt/custom/depth', IMAGE), ('rt/camera/info', 'CameraInfo')))
    status.update(depth_topics=rows, depth_notice=EMPTY, depth_selected=None)
    assert '보이는 영상 목록' in PAGE and 'textContent=row.name' in PAGE
    actions=[]
    controls=NS(action=actions.append, snapshot=lambda:{}) if desktop_controls else None
    server = make_server(status, 0, controls=controls)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    port = server.server_port
    def post(value, origin=None, host=None, path='/depth-topic'):
        conn = HTTPConnection('127.0.0.1', port, timeout=1)
        conn.request('POST', path, json.dumps(value), headers={
            'Host': host or f'127.0.0.1:{port}', 'Origin': origin or f'http://127.0.0.1:{port}',
            'Content-Type': 'application/json'})
        response = conn.getresponse(); code = response.status; response.read(); conn.close(); return code
    try:
        assert post({'topic':'rt/custom/depth'}) == 204
        assert status.depth_choice() == 'rt/custom/depth'
        assert post({'topic':'rt/unknown'}) == 400
        assert post({'topic':'rt/camera/info'}) == 400
        assert post({'topic':'x'*2000}) == 400
        assert post({'topic':None}, origin='https://untrusted.invalid') == 403
        assert post({'topic':None}, host='attacker.invalid') == 403
        assert post({'topic':None}) == 204 and status.depth_choice() is None
        action={'action':'autostart','enabled':False}
        assert post(action, path='/action') == (204 if desktop_controls else 403)
        assert actions == ([action] if desktop_controls else [])
        assert post(action, path='/action', origin='https://untrusted.invalid') == 403
    finally:
        server.shutdown(); server.server_close(); thread.join(timeout=1)


def test_laptop_script_compiles_without_network_or_dds():
    for script in re.findall(r'<script>(.*?)</script>',PAGE,re.S):
        result=subprocess.run(['node','--check'],input=script,capture_output=True,text=True)
        assert result.returncode==0,result.stderr


@pytest.mark.parametrize('sensor_stamp',['increasing','zero'])
def test_selected_source_freshness_switch_and_shutdown_without_native_dds(sensor_stamp):
    rows = image_topics(endpoints(('rt/custom/depth', IMAGE), ('rt/second/depth', IMAGE)))
    status = Status(); status.update(depth_topics=rows); status.select_depth('rt/custom/depth')
    created = []; closed = []
    class Discovery:
        def __init__(self, participant): assert participant == 'fake'
        def poll(self): return rows
        def close(self): closed.append('discovery')
    class Images:
        def __init__(self, participant, selected): self.count=0; self.selected=selected['name']; created.append(self.selected)
        def take(self):
            self.count += 1
            message=raw(); message.header.stamp.sec=self.count
            if sensor_stamp=='zero':message.header.stamp=NS(sec=0,nanosec=0)
            return [message]
        def close(self): closed.append(self.selected)
    source=Source(NS(robot=str(uuid4())), status=status, participant=lambda:'fake', discovery=Discovery, images=Images)
    source.start()
    try:
        deadline=time.monotonic()+2
        while source.sample('depth') is None and time.monotonic()<deadline: time.sleep(.005)
        item=source.sample('depth'); assert item is not None
        MediaVideoFrame.model_validate(item[1])
        assert item[1]['channel']=='depth' and source.sample('rgb') is None
        status.select_depth('rt/second/depth')
        deadline=time.monotonic()+2
        while len(created)<2 and time.monotonic()<deadline: time.sleep(.005)
        assert created==['rt/custom/depth','rt/second/depth']
        assert 'rt/custom/depth' in closed
        source.now=lambda:item[0]+2
        assert source.sample('depth') is None
    finally:
        source.close(); source.thread.join(timeout=1)
    assert 'discovery' in closed


def test_depth_codec_stall_never_waits_on_input_watchdog_or_stop(monkeypatch):
    from test_go2_server_drive import rig
    import foothold_agent.depth.source as module
    gate=threading.Event(); entered=threading.Event()
    def blocked(*args): entered.set(); gate.wait(2); return colour(*args)
    monkeypatch.setattr(module, 'colour', blocked)
    class Discovery:
        def __init__(self, *_): pass
        def poll(self): return image_topics(endpoints(('rt/custom/depth',IMAGE)))
        def close(self): pass
    class Images:
        def __init__(self,*_): pass
        def take(self): return [raw()]
        def close(self): pass
    source=Source(NS(robot=str(uuid4())),participant=lambda:'fake',discovery=Discovery,images=Images)
    now,sink,normal,emergency,session,client,measured,frame=rig()
    async def scenario():
        source.start()
        try:
            async with asyncio.timeout(.5):
                while not entered.is_set(): await asyncio.sleep(.001)
            for seq in range(1,21):
                now.value+=.05; measured(); frame('cmd',lease_id='fake-lease',seq=seq,axes=[0,0,0]);sink.drain()
                assert not sink.check_watchdog() and not sink.latched
                await asyncio.sleep(.002)
            frame('stop',stop_ref=42); sink.check_watchdog()   # 12/06 08:10 켜짐 잠금이 없어 비상 길은 이 틱에 처음 나감
            assert sink.latched and emergency.calls[-1]==('StopMove',())
            before=time.monotonic(); source.close(); assert time.monotonic()-before<.05
        finally: gate.set();source.close()
    asyncio.run(scenario()); source.thread.join(timeout=1)


@pytest.mark.parametrize('first_read', ['empty', 'error'])
def test_depth_reports_stalled_reader_and_recovers_on_same_topic(first_read):
    from foothold_agent.depth.source import NO_IMAGE, READ_ERROR

    topic = 'rt/custom/depth'
    expected = NO_IMAGE if first_read == 'empty' else READ_ERROR
    notices, opened, closed = [], [], []
    clock = [0.]
    rows = image_topics(endpoints((topic, IMAGE)))

    class Discovery:
        def poll(self): return rows
        def close(self): pass

    class Images:
        def __init__(self, participant, selected):
            assert participant == 'shared' and selected['name'] == topic
            opened.append(clock[0])

        def take(self):
            if first_read == 'error' and len(opened) == 1:
                raise OSError('synthetic read failure')
            return [raw()] if expected in notices else []

        def close(self): closed.append(clock[0])

    def update(**state):
        assert state['depth_selected'] == topic
        notices.append(state['depth_notice'])
        if '최근 뎁스 영상을 받았습니다' in notices[-1]:
            source.close()

    source = Source(NS(robot=str(uuid4())), now=lambda: clock[0],
                    status=NS(update=update, depth_choice=lambda: None),
                    participant=lambda: 'shared', discovery=lambda _: Discovery(), images=Images)
    def advance(seconds):
        clock[0] += seconds
        assert clock[0] < 6
    source.closing.wait = advance
    source.run()
    assert expected in notices and '최근 뎁스 영상을 받았습니다' in notices[-1]
    assert source.seq == 1 and len(closed) == len(opened)
    if first_read == 'error':
        assert len(opened) == 2 and opened[1] - opened[0] >= 1
    else:
        assert len(opened) == 1


def test_intermittent_depth_status_and_bounded_reopen_without_stale_frames(caplog):
    from foothold_agent.depth.source import NO_IMAGE, STALL_SECONDS, RETRY_SECONDS

    clock = [0.]
    topic = 'rt/custom/depth'
    rows = image_topics(endpoints((topic, IMAGE)))
    events, notices = [], []
    sent = set()

    class Images:
        def __init__(self, participant, selected):
            assert selected == rows[0]
            assert not events or events[-1][0] == 'close'
            events.append(('open', clock[0]))

        def take(self):
            # Two good frames four seconds apart, a sustained outage across two
            # reader lifetimes, and then a fresh sample on the third reader.
            for index, available in enumerate((0, 4, 34)):
                if clock[0] >= available and index not in sent:
                    sent.add(index)
                    message = raw()
                    message.header.stamp.sec = index + 1
                    return [message]
            return []

        def close(self):
            events.append(('close', clock[0]))

    def update(**state):
        notices.append((clock[0], state['depth_notice']))
        if 1.5 < clock[0] < 4:
            assert source.sample('depth') is None
        if source.seq == 3:
            source.close()

    source = Source(NS(robot=str(uuid4())), now=lambda: clock[0],
                    status=NS(update=update, depth_choice=lambda: None),
                    participant=lambda: 'shared',
                    discovery=lambda _: NS(poll=lambda: rows, close=lambda: None), images=Images)

    def advance(seconds):
        clock[0] += seconds
        assert clock[0] < 36

    source.closing.wait = advance
    source.run()
    assert [action for action, _ in events] == ['open', 'close'] * 3
    reports = [record.getMessage() for record in caplog.records if 'Depth receiver' in record.getMessage()]
    assert len(reports) == 1 and 'topic=custom' in reports[0]
    assert 'samples=2 frames=2' in reports[0] and "'stalls': 2" in reports[0]
    assert events[1][1] >= 4 + STALL_SECONDS
    for closed, opened in ((events[1][1], events[2][1]), (events[3][1], events[4][1])):
        assert opened - closed >= RETRY_SECONDS
    assert events[3][1] - events[2][1] >= STALL_SECONDS
    assert all('최근 뎁스 영상을 받았습니다' in message for at, message in notices if 1.5 < at < 14)
    assert any(message == NO_IMAGE for at, message in notices if at > 17)
    assert '최근 뎁스 영상을 받았습니다' in notices[-1][1]


def test_temporary_discovery_gap_keeps_reader_and_persistent_loss_clears_selection():
    from foothold_agent.depth.source import STALL_SECONDS

    clock = [0.]
    rows = image_topics(endpoints(('rt/custom/depth', IMAGE), ('rt/camera/info', 'CameraInfo')))
    info_only = [row for row in rows if not row['supported']]
    topic = choose(rows)['name']
    lifetime, states = [], []

    def poll():
        t = clock[0]
        return info_only if 1 <= t < 3 or t >= 5 else rows

    class Images:
        def __init__(self, participant, selected):
            lifetime.append('opened')

        def take(self):
            if clock[0] >= 5:
                return []
            message = raw()
            message.header.stamp.sec = 0
            message.header.stamp.nanosec = 0
            return [message]

        def close(self):
            lifetime.append('closed')

    def update(**state):
        states.append((clock[0], state))
        if clock[0] >= 5 + STALL_SECONDS + 1:
            source.close()

    source = Source(NS(robot=str(uuid4())), now=lambda: clock[0],
                    status=NS(update=update, depth_choice=lambda: None), participant=lambda: 'shared',
                    discovery=lambda _: NS(poll=poll, close=lambda: None), images=Images)

    def advance(seconds):
        clock[0] += seconds
        assert clock[0] < 20

    source.closing.wait = advance
    source.run()
    assert lifetime == ['opened', 'closed']
    gap = [state for t, state in states if 1 <= t < 3]
    assert gap and all(state['depth_selected'] == topic and choose(state['depth_topics']) for state in gap)
    assert all('최근 뎁스 영상을 받았습니다' in state['depth_notice'] for state in gap)
    assert states[-1][1]['depth_selected'] is None
    assert states[-1][1]['depth_topics'] == info_only
    assert '선택할 영상이 아직 없습니다' in states[-1][1]['depth_notice']


WALL = time.time() - 1.   # 시험의 가짜 단조 시계 0 이 벽시계로 이때


def stamp(message, at, wall=WALL):
    shot = wall + at
    message.header.stamp.sec, message.header.stamp.nanosec = int(shot), int(shot % 1 * 1e9)


def late_dds(plan):
    """표식 9 차: plan 의 (종류, 센서 시각 함수) 대로 읽힌다. 표식 뒤 표본들의 follow_fence 를 돌려준다."""
    clock = [10.]
    token = [None]
    rows = image_topics(endpoints(('rt/custom/depth', IMAGE)))
    seen = []
    plan = iter(plan)

    def take():
        kind, shot = next(plan, ('end', None))
        if kind == 'fence':
            token[0] = (str(uuid4()), clock[0])
        if kind != 'sample':
            return []
        message = raw()
        if shot is None:
            message.header.stamp.sec = message.header.stamp.nanosec = 0
        else:
            stamp(message, shot(clock[0], token[0]))
        return [message]

    source = Source(NS(robot=str(uuid4())), now=lambda: clock[0], participant=lambda: 'shared',
                    discovery=lambda _: NS(poll=lambda: rows, close=lambda: None),
                    images=lambda *_: NS(take=take, close=lambda: None))
    source.follow_capture = lambda: token[0]
    source.wall = lambda: WALL + clock[0]

    def advance(seconds):
        if source.seq > len(seen):
            seen.append(source.sample('depth')[1].get('follow_fence'))
        if clock[0] > 13:
            source.close()
        clock[0] += seconds

    source.closing.wait = advance
    source.run()
    return token[0][0], seen


def test_dds_depth_with_zero_sensor_time_never_gets_the_fence():
    # 9 차: ROS Header 시각 0 표본이 두 번째 읽기에 오면 표식을 받아 앞 2.41 m 목표가 났다
    fence, seen = late_dds([('sample', None), ('sample', None), ('fence', None), ('empty', None),
                            ('sample', None), ('sample', None)])
    assert fence not in seen


def test_dds_depth_with_steady_delay_is_judged_by_capture_time():
    # 9 차: 전달 지연이 늘 0.42 초면 최소 지연과의 차가 0 이라 표식 20 ms 전 표본이 표식을 받았다
    steady = lambda now, token: now - .42
    before = lambda now, token: token[1] - .02
    fence, seen = late_dds([('sample', steady), ('sample', steady), ('fence', None), ('empty', None),
                            ('sample', before)])
    assert fence not in seen
    fence, seen = late_dds([('sample', steady), ('sample', steady), ('fence', None), ('empty', None)]
                           + [('sample', steady)] * 6)
    assert seen[-1] == fence   # 표식 뒤에 찍힌 표본은 같은 지연이어도 표식을 받는다 (11 차: 센서 시각 0.5 s 여유 뒤)


def test_dds_depth_with_fast_sensor_clock_does_not_fence_a_sample_from_before():
    # 10 차 막음 3: 센서 시계가 +400 ms 빠르고 전달이 늘 0.42 s 면, 표식 100 ms 전 촬영 표본이 센서 시각으로는
    # 표식 뒤라 표식을 받아 앞 2.41 m 목표가 났다
    skew = lambda now, token: now - .42 + .4
    earlier = lambda now, token: token[1] - .1 + .4
    fence, seen = late_dds([('sample', skew), ('sample', skew), ('fence', None), ('empty', None),
                            ('sample', earlier)])
    assert fence not in seen
    fence, seen = late_dds([('sample', skew), ('sample', skew), ('fence', None), ('empty', None),
                            ('sample', skew), ('sample', skew), ('sample', skew), ('sample', skew)])
    assert seen[-1] == fence   # 표식 뒤에 찍혀 충분히 지나 받은 표본은 표식을 받는다


def codex11_dds(before_ms, elapsed, skew_ms=400):
    """VERIFY-FOLLOWME11-CODEX delayed_reader_depth (ahead_delayed_dds · ahead_prehandover_early_dds) 그대로:
    센서 시계 +400 ms, 표식 before_ms 전 촬영 표본이 표식 뒤 elapsed 초에 도착. 표식이 붙었으면 True."""
    from datetime import timedelta

    issued = 100.
    issued_wall = datetime.now(timezone.utc)
    shot_time = issued_wall - timedelta(milliseconds=before_ms)
    source_clock = [issued]
    msg = raw()
    rows = image_topics(endpoints(('rt/custom/depth', IMAGE)))
    reads = []
    shift = timedelta(milliseconds=skew_ms)

    def stamped(shot):
        n = int(shot.timestamp() * 1e9)
        msg.header.stamp.sec, msg.header.stamp.nanosec = divmod(n, 10**9)
        return msg

    def take():
        reads.append(source_clock[0] - issued)
        if len(reads) == 1:
            return [stamped(shot_time - timedelta(seconds=elapsed) + shift)]
        if len(reads) == 2:
            return []
        return [stamped(shot_time + shift)]

    source = Source(NS(robot=str(uuid4())), now=lambda: source_clock[0], participant=lambda: 'shared',
                    discovery=lambda _: NS(poll=lambda: rows, close=lambda: None),
                    images=lambda *_: NS(take=take, close=lambda: None))
    fence = str(uuid4())
    source.follow_capture = lambda: (fence, issued)
    source.wall = lambda: issued_wall.timestamp() + (source_clock[0] - issued)
    captured = []

    def advance(dt):
        if source.seq >= 2:
            captured.append(source.sample('depth')[1])
            source.close()
        source_clock[0] += .3 if elapsed > .5 else dt

    source.closing.wait = advance
    source.run()
    depth, = captured
    return depth.get('follow_fence') == fence


@pytest.mark.parametrize('before_ms, elapsed', [(112.7, .60), (161.3, .40)])
def test_codex11_prehandover_depth_past_the_half_second_gets_no_fence(before_ms, elapsed):
    # 11 차 막음 2: 표식 112.7 ms 전 촬영 · 표식 600 ms 뒤 수신 (센서 +400 ms) 표본이 표식을 받아 앞 2.41 m 목표가 났다
    assert not codex11_dds(before_ms, elapsed)


def test_codex12_fast_sensor_clock_beyond_the_half_second_gets_no_fence():
    # 12 차: 센서 시계 +800 ms · 전달 약 700 ms 에서 표식 82.1 ms 전 촬영 표본을 약 600 ms 뒤 읽어 표식이 붙었다
    assert not codex11_dds(82.1, .7, skew_ms=800)


def test_dds_depth_proof_excludes_cached_sample_and_read_being_replaced():
    clock = [1.]
    token = [(str(uuid4()), 0.)]   # 10 · 13 차: 표식은 FENCE_SETTLE_S (1.0 s) 넘게 지나 받은 표본만 받으므로 표식 때를 앞당김
    initial = token[0][0]
    replacement = str(uuid4())
    rows = image_topics(endpoints(('rt/custom/depth', IMAGE)))
    reads, seen = [], []

    def take():
        reads.append(clock[0])
        if len(reads) == 3:
            token[0] = (replacement, clock[0] - .7)
        message = raw()
        stamp(message, clock[0])   # 센서 시각은 촬영 때의 벽시계 (표식 비교는 벽시계로 한다)
        return [message]

    source = Source(NS(robot=str(uuid4())), now=lambda: clock[0], participant=lambda: 'shared',
                    discovery=lambda _: NS(poll=lambda: rows, close=lambda: None),
                    images=lambda *_: NS(take=take, close=lambda: None))
    source.follow_capture = lambda: token[0]
    source.wall = lambda: WALL + clock[0]

    def advance(seconds):
        if source.seq > len(seen):
            seen.append(source.sample('depth')[1].get('follow_fence'))
        if len(seen) == 5:
            token[0] = None
            assert 'follow_fence' not in source.sample('depth')[1]
            source.close()
        clock[0] += seconds
        assert clock[0] < 3

    source.closing.wait = advance
    source.run()
    assert seen == [None, initial, None, None, replacement]


@pytest.mark.parametrize('case',['missing-range','equal','nan','source','rgb-with-depth','episode'])
def test_contract_rejects_fake_or_unlabelled_depth(case):
    header=colour(raw())[0]
    header.update(channel='depth',version='media/1',robot=str(uuid4()),epoch=1,episode_id=None,
                  seq=1,captured_at=datetime.now(timezone.utc).isoformat())
    if case=='missing-range': del header['depth_min_m']
    elif case=='equal': header['depth_min_m']=header['depth_max_m']
    elif case=='nan': header['depth_max_m']=float('nan')
    elif case=='source': header['source']='go2_front'
    elif case=='rgb-with-depth': header.update(channel='rgb',source='go2_front')
    elif case=='episode': header['episode_id']=str(uuid4())
    with pytest.raises(ValueError): MediaVideoFrame.model_validate(header)


def test_dds_depth_delivered_late_after_the_fence_is_not_marked():
    """따라와 8 차 막음 1: 표식 뒤 첫 읽기는 비고, 그 다음 읽기에 표식 전 센서 표본이 늦게 왔다."""
    clock = [10.]
    token = [None]
    rows = image_topics(endpoints(('rt/custom/depth', IMAGE)))
    seen = []
    # 받은 시각 (clock) − 센서 시각: 앞 셋은 30 ms 만에 왔다. 표식 뒤 하나는 비고,
    # 다음 것은 표식 100 ms 전에 찍혀 200 ms 늦게 왔다. 마지막은 표식 뒤에 찍혀 제때 왔다.
    plan = iter([('sample', -.03), ('sample', -.03), ('sample', -.03), ('fence', None), ('empty', None),
                 ('sample', 'stale'), ('empty', None), ('empty', None), ('empty', None), ('sample', -.03)])
    # 13 차: 마지막 표본은 표식 1.2 s 뒤 (FENCE_SETTLE_S 1.0 s 넘음)

    def take():
        kind, offset = next(plan)
        if kind == 'fence':
            token[0] = (str(uuid4()), clock[0])
            return []
        if kind == 'empty':
            return []
        shot = token[0][1] - .1 if offset == 'stale' else clock[0] + offset
        message = raw()
        stamp(message, shot)
        return [message]

    source = Source(NS(robot=str(uuid4())), now=lambda: clock[0], participant=lambda: 'shared',
                    discovery=lambda _: NS(poll=lambda: rows, close=lambda: None),
                    images=lambda *_: NS(take=take, close=lambda: None))
    source.follow_capture = lambda: token[0]
    source.wall = lambda: WALL + clock[0]

    def advance(seconds):
        if source.seq > len(seen):
            header = source.sample('depth')[1]
            seen.append((header.get('follow_fence'), header['captured_at']))
        if len(seen) == 5:
            source.close()
        clock[0] += seconds
        assert clock[0] < 20

    source.closing.wait = advance
    source.run()
    fence = token[0][0]
    marks = [mark for mark, _ in seen]
    assert marks[:3] == [None, None, None]
    assert marks[3] is None          # 늦게 온 표식 전 표본: 표식 없음
    assert marks[4] == fence         # 표식 뒤에 찍힌 표본만 표식을 받는다
