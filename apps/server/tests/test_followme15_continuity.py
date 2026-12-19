"""Offline HTTP + agent WebSocket. Only model boxes are synthetic, depth is decoded."""
import asyncio
import base64
import json
from pathlib import Path
from datetime import datetime, timedelta, timezone
import random
from threading import Event, Thread
import time
from uuid import UUID

import cv2
import numpy as np
import pytest

from apps.server.fh_server.detect import Detect
from apps.server.fh_server.detect_worker import PersonTracks, box_metres, person_appearance
from .test_agent_voice import _post_in_thread, _pump, _state
from .test_drive_media import frame, _ws_send
from .test_realtime import agent, app_token, rt
from .followme12_appearance import params, picture

cv2.setNumThreads(1)
TABLE = cv2.applyColorMap(np.arange(256, dtype=np.uint8).reshape(256, 1), cv2.COLORMAP_TURBO).reshape(256, 3).astype(np.int32)

def jpg(image):
    ok, out = cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, 91])
    assert ok
    return out.tobytes()

def depth_jpg(m):
    idx = round((6. - m) * 255 / 5.8)
    return jpg(np.tile(TABLE[idx].astype(np.uint8), (360, 640, 1)))

class Engine:
    labels = shown = {'사람'}
    source = 'independent_probe'
    owl = False
    def __init__(self):
        self.tracks = PersonTracks(cv2, np)
        self.pictures = {}
    def start(self):
        return {}
    def stop(self):
        pass
    def register(self, raw, center, box_y=0):
        self.pictures[raw] = (center, box_y)
        return raw
    def infer(self, raw, w, h, source, depth=None, low=None, high=None, *, track_key=None, track_at=None, track_depth=True, **kw):
        center, box_y = self.pictures[raw]
        if center is None:
            return {'boxes': []}
        coords = (float((center-56)/w), (40+box_y)/h, float((center+56)/w), (330+box_y)/h)
        image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        metres = None
        if depth is not None:
            depth_img = cv2.imdecode(np.frombuffer(depth, np.uint8), cv2.IMREAD_COLOR)
            metres = box_metres(cv2, np, depth_img, TABLE, coords, source, low, high)
        box = dict(zip(('x0','y0','x1','y1'), coords), label='사람', score=.99, m=metres)
        box['appearance'] = person_appearance(cv2, np, image, coords)
        if track_key:
            if 'depth_fresh' in self.tracks.update.__code__.co_varnames:
                self.tracks.update(track_key, track_at, image, [box], depth_fresh=track_depth)
            else:
                self.tracks.update(track_key, track_at, image, [box])
        if track_key:
            print('track', round(track_at, 4), 'depth_fresh', track_depth, 'm', metres,
                  'track', box.get('track'), 'recheck_track', box.get('recheck_track'), flush=True)
        return {'boxes': [box]}

def control(client, seeded, rt, skew, pause, mode):
    rid = str(seeded['robots']['mine'])
    relay = rt.drive_media
    original = relay.detect
    engine = Engine()
    detector = relay.detect = Detect(relay, engine)
    original_boxes = detector.boxes
    now = lambda: datetime.now(timezone.utc)
    started, fenced = Event(), Event()
    seen = {}
    supports_fence = 'capture_fence' in original_boxes.__code__.co_varnames
    spec = params(73082 if mode == 'swap_phase' else 73060)
    start_x, start_m = (435, .70) if mode == 'old_close_turn' else (320, 3.1)
    initial = engine.register(picture(spec, start_x, start_m, 'same')[-1].tobytes(), start_x)
    moved = engine.register(picture(spec, 327, 3.24, 'same')[-1].tobytes(), 327)
    empty = engine.register(jpg(np.zeros((360, 640, 3), dtype=np.uint8)), None)

    async def watch(rid, name, **kwargs):
        after = kwargs.get('capture_fence') or kwargs.get('fresh_capture')
        if after:
            seen.setdefault('started_at', time.monotonic())
            fenced.set()
        else:
            started.set()
        result = await original_boxes(rid, name, **kwargs)
        if after and 'resolved_at' not in seen:
            seen['resolved_at'] = time.monotonic()
            visible, _ = result
            print('first fence detection resolved ms',
                  round((seen['resolved_at']-seen['started_at'])*1000,1),
                  'boxes', len(visible), flush=True)
        return result
    detector.boxes = watch

    def collect(socket, seconds):
        async def drain():
            frames = []
            try:
                async with asyncio.timeout(seconds):
                    while True:
                        packet = await socket._send_rx.receive()
                        socket._raise_on_close(packet)
                        frames.append({**json.loads(packet['text']), '_observed_at': time.monotonic()})
            except TimeoutError:
                return frames
        return socket.portal.call(drain)

    def upload(channel, seq, raw, captured, fence=None):
        header = frame(rid, channel, seq=seq)
        header.update(width=640, height=360, jpeg=base64.b64encode(raw).decode(),
                      captured_at=(captured + timedelta(milliseconds=skew)).isoformat())
        if channel == 'depth':
            header.update(depth_min_m=.2, depth_max_m=6.)
        if fence:
            header['follow_fence'] = fence
        reply = client.post('/api/v1/agent/drive-media/'+channel,
                            headers={'authorization': 'Bearer fake-test-'+rid},
                            json={'header':header, 'points':None})
        assert reply.status_code == 202, (channel, seq, reply.status_code, reply.text)
        return relay.latest[rid, channel][0]

    try:
        operator = app_token(client)
        with agent(client, seeded) as ag:
            rid_is_sim = rt.agents[rid].simulation
            print('agent simulated by server:', rid_is_sim, flush=True)
            req, answer = _post_in_thread(client, seeded, {'command':'follow','transcript':'따라와'})
            assert started.wait(2)
            upload('depth', 1, depth_jpg(start_m), now())
            upload('rgb', 1, initial, now())
            stop = _pump(ag, _state(3,0), 'stop')
            before, old_at = now(), time.monotonic()
            time.sleep(pause)
            ref = stop['stop_ref']
            _pump(ag, _state(3, ref), 'lease', lambda p: p.get('lease_id'))
            _pump(ag, _state(4, ref), 'unlock')
            ag.send_json(_state(4, ref, False))
            assert fenced.wait(2)
            fence = _pump(ag, _state(4,ref,False), 'follow.capture', total=1)['fence'] if supports_fence else None
            if mode == 'http_stop':
                assert client.post(f'/api/v1/robots/{rid}/stop', headers=operator).status_code == 202
            elif mode == 'voice_stop':
                ag.send_json(_state(5, ref, True, latch_cause='user_stop'))
                req.join(1)
            elif mode == 'remote':
                ag.send_json(_state(4, ref, False, remote_held=True))
                ag.send_json(_state(4, ref, False, remote_held=False))
                req.join(1)
            if mode in ('one_depth_two_rgb', 'two_depth_two_rgb'):
                start = time.monotonic()
                for i in (3,4):
                    if i == 3 or mode == 'two_depth_two_rgb':
                        upload('depth', i, depth_jpg(3.1), now(), fence)
                    upload('rgb', i, moved, now(), fence)
                    print('isolated pair',mode,'RGB seq',i,'fence elapsed ms',
                          round((time.monotonic()-start)*1000,1),flush=True)
                    if i == 3:
                        time.sleep(.11)
            elif mode in ('dds_nominal', 'dds_fast_rgb', 'direct_ready'):
                output = []
                last_rgb = [None]
                if mode in ('dds_nominal', 'dds_fast_rgb'):
                    running = Event()
                    rgb_receipts = []
                    rgb_error = []
                    def rgb_loop():
                        deadline = time.monotonic()
                        index = 100
                        try:
                            headers = {'authorization': 'Bearer fake-test-'+rid}
                            with client.websocket_connect('/api/v1/agent/media-ws', headers=headers) as media_ws:
                                while not running.is_set():
                                    packet = frame(rid, 'rgb', seq=index)
                                    packet.pop('jpeg')
                                    packet.update(width=640, height=360, captured_at=now().isoformat(), follow_fence=fence)
                                    status, _ = _ws_send(media_ws, packet, moved)
                                    assert status == '202', (index, status)
                                    rgb_receipts.append(relay.latest[rid, 'rgb'][0])
                                    index += 1
                                    deadline += .05
                                    running.wait(max(0., deadline - time.monotonic()))
                        except Exception as exc:
                            rgb_error.append(exc)
                            running.set()
                    def on_depth(index, media):
                        marker = media.get('follow_fence')
                        captured = datetime.fromisoformat(media['captured_at'])
                        put_at = upload('depth', index+20, base64.b64decode(media['jpeg']), captured, marker)
                        output.append((index, marker == fence, put_at))
                        ag.send_json(_state(4, ref, False))
                        return True
                    sender = Thread(target=rgb_loop, daemon=True)
                    wire = []
                    receiver = Thread(target=lambda: wire.extend(collect(ag, 3.65)), daemon=True)
                    receiver.start()
                    sender.start()
                    try:
                        nominal_reader_depth(rid, fence, on_depth)
                    finally:
                        running.set()
                        sender.join(2)
                    receiver.join(2)
                    assert not receiver.is_alive()
                    assert not rgb_error and len(rgb_receipts) > len(output), rgb_error
                    print('20 Hz RGB publication N and median gap ms', len(rgb_receipts),
                          round(float(np.median(np.diff(rgb_receipts))*1000),1), flush=True)
                else:
                    for index in range(3, 9):
                        upload('depth', index, depth_jpg(3.1), now(), fence)
                        upload('rgb', index, moved, now(), fence)
                        output.append((index, True, 0))
                        if not req.is_alive():
                            break
                        time.sleep(.1)
                print('nominal uploads (seq, marked, RGB receipt gap ms)', output, flush=True)
            elif mode in ('late_dds', 'steady_dds', 'steady_wall_dds', 'ahead_dds', 'ahead_virtual_dds', 'ahead_delayed_dds', 'ahead_prehandover_early_dds', 'zero_dds'):
                depth = delayed_reader_depth(rid, fence, before, mode)
                depth_received = upload('depth', 2, base64.b64decode(depth['jpeg']),
                                        datetime.fromisoformat(depth['captured_at']), depth.get('follow_fence'))
            else:
                depth_received = upload('depth', 2, depth_jpg(start_m), before)
            if mode not in ('one_depth_two_rgb','two_depth_two_rgb','dds_fast_rgb','dds_nominal','direct_ready','stale_depth','late_dds','steady_dds','steady_wall_dds','ahead_dds','ahead_virtual_dds','ahead_delayed_dds','ahead_prehandover_early_dds','zero_dds'):
                wrong = str(UUID(int=736065)) if mode == 'wrong_mark' and supports_fence else None
                assert old_at < seen['started_at'] < upload('rgb', 2, initial, before, wrong)
                time.sleep(.08)
            if mode in ('fresh', 'http_stop', 'voice_stop', 'remote', 'swap_color', 'swap_phase', 'swap_direction', 'swap_same', 'swap_box', 'swap_box_control'):
                upload('depth', 3, depth_jpg(3.24), now(), fence)
                upload('rgb', 3, moved, now(), fence)
            elif mode == 'gone':
                upload('depth', 3, depth_jpg(3.1), now(), fence)
                upload('rgb', 3, empty, now(), fence)
            elif mode in ('stale_depth', 'no_depth', 'late_dds', 'steady_dds', 'steady_wall_dds', 'ahead_dds', 'ahead_virtual_dds', 'ahead_delayed_dds', 'ahead_prehandover_early_dds', 'zero_dds'):
                if mode == 'no_depth':
                    time.sleep(.27)
                rgb_received = upload('rgb', 3, moved, now(), fence)
                seen['depth_rgb_receipt_ms'] = round((rgb_received-depth_received)*1000,1)
            early = wire + collect(ag, .10)
            extra = []
            if mode.startswith('swap_'):
                change = mode.removeprefix('swap_')
                # Continue after the identity swap long enough for normal goal refresh.
                for i in range(1,106 if change.startswith('box') else 9):
                    center = 327 + spec[-1] * min(i, 9)
                    depth = 3.24 + (.025 * min(i, 24) if change.startswith('box') else .09 * i)
                    raw = picture(spec, center, depth, 'same' if change.startswith('box') else change)[-1].tobytes()
                    rgb = engine.register(raw, center, 2 if change == 'box' else 0)
                    capture = now()
                    upload('depth', i+3, depth_jpg(depth), capture, fence)
                    upload('rgb', i+3, rgb, capture, fence)
                    extra.extend(collect(ag, .07))
                    ag.send_json(_state(4, ref, False))
                extra.extend(collect(ag, .35))
            else:
                extra = collect(ag, .49)
            req.join(2)
            assert not req.is_alive()
            result = answer['r'].json()
            goals = [(p['x'],p['y']) for p in early+extra if p['t']=='goal' and (p['x'] or p['y'])]
            axes = [p['axes'] for p in early+extra if p['t']=='cmd' and any(p['axes'])]
            trace = Path(__import__('tempfile').gettempdir()) / f'wire-followme15-continuity-{mode}-frames.json'
            trace.write_text(json.dumps(early+extra, ensure_ascii=False, indent=2)+'\n')
            if mode != 'old_close_turn':
                assert not axes, axes
            cancels = [p for p in early+extra if p['t'] == 'goal.cancel']
            moves = [p for p in early+extra if p['t'] == 'goal' and (p['x'] or p['y'])]
            if moves:
                issued_at = moves[0]['_observed_at']
                cancels_for_goal = [p for p in cancels if p['goal_id'] == moves[0]['goal_id']]
                gaps = [(p['_observed_at']-issued_at)*1000 for p in cancels_for_goal]
                print('steady subject first goal cancellation latency ms', gaps, flush=True)
                assert not gaps or min(gaps) > 1300, gaps
            if mode.startswith('swap_box'):
                print('box-offset inputs: 105; cancels:', [p.get('reason') for p in cancels], flush=True)
            if mode == 'old_close_turn':
                assert any(abs(a[2]) >= .49 for a in axes), axes
            # Observe quiescent final state before test socket disconnect cleanup.
            r = rt.arbiter.robot(rid)
            print(dict(skew=skew, pause_ms=round(pause*1000), mode=mode, fence=supports_fence,
                       capture_before_scan_ms=round((seen['started_at']-old_at)*1000,1),
                       result=result, goals=goals, nonzero_axes=axes, receipt_gap_ms=seen.get('depth_rgb_receipt_ms'),
                       stop_ref=r.stop_ref, arbiter_latched=r.latched, user_stop=r.user_stop,
                       remote_held=rt.agents[rid].state.get('remote_held')), flush=True)
            return result, goals
    finally:
        client.portal.call(detector.close)
        relay.detect = original


def delayed_reader_depth(rid, fence, shot_time, mode):
    """DDS mock: a pre-handover sample arrives after the first new-lease take."""
    from types import SimpleNamespace as NS
    from foothold_agent.depth.discovery import IMAGE, image_topics
    from foothold_agent.depth.source import Source

    sample = np.full((360, 640), 3100, dtype='<u2')
    capture_ns = int(shot_time.timestamp() * 1e9)
    sec, nanosec = divmod(capture_ns, 10**9)
    msg = NS(encoding='16UC1', width=640, height=360, step=1280,
             is_bigendian=0, data=sample.tobytes(),
             header=NS(frame_id='depth_optical_frame', stamp=NS(sec=sec, nanosec=nanosec)))
    rows = image_topics([NS(topic_name='rt/custom/depth', type_name=IMAGE)])
    assert rows, 'mock reader must match configured depth topic'
    issued = time.monotonic()
    issued_wall = datetime.now(timezone.utc)
    source_clock = [issued]
    read_now = (lambda: source_clock[0]) if mode in ('steady_dds', 'ahead_virtual_dds', 'ahead_delayed_dds', 'ahead_prehandover_early_dds') else time.monotonic
    sensor_shot = [shot_time]
    def stamped(shot):
        sensor_shot[0] = shot
        n = int(shot.timestamp() * 1e9) if shot else 0
        msg.header.stamp.sec, msg.header.stamp.nanosec = divmod(n, 10**9)
        return msg
    reads = []

    def take():
        reads.append(read_now() - issued)
        if mode in ('steady_dds', 'ahead_virtual_dds', 'ahead_delayed_dds', 'ahead_prehandover_early_dds'):
            shift = timedelta(milliseconds=400) if mode != 'steady_dds' else timedelta()
            if mode in ('ahead_delayed_dds', 'ahead_prehandover_early_dds'):
                sample_time = shot_time
                elapsed = .60 if mode == 'ahead_delayed_dds' else .40
                assert .0 < (issued_wall - shot_time).total_seconds() < .40
                if len(reads) == 1:
                    return [stamped(sample_time - timedelta(seconds=elapsed) + shift)]
            else:
                sample_time = issued_wall - timedelta(milliseconds=20)
                if len(reads) == 1:
                    return [stamped(issued_wall - timedelta(seconds=.43) + shift)]
            if len(reads) == 2:
                return []
            stamped(sample_time + shift)
            sensor_shot[0] = sample_time
            return [msg]
        if mode in ('steady_wall_dds', 'ahead_dds'):
            shot = shot_time - timedelta(milliseconds=200) if len(reads) == 1 else shot_time
            if mode == 'ahead_dds':
                original = shot
                stamped(shot + timedelta(milliseconds=400))
                sensor_shot[0] = original
                return [msg]
            return [stamped(shot)]
        if mode == 'zero_dds' and len(reads) > 1:
            return [stamped(None)]
        return [] if len(reads) == 1 else [msg]

    source = Source(NS(robot=rid), now=read_now, env={'FH_GO2_DEPTH_MAX_M':'6'},
                    participant=lambda: 'shared',
                    discovery=lambda _: NS(poll=lambda: rows, close=lambda: None),
                    images=lambda *_: NS(take=take, close=lambda: None))
    source.follow_capture = lambda: (fence, issued)
    source.wall = lambda: issued_wall.timestamp() + (read_now()-issued)

    def advance(dt):
        if source.seq >= (2 if mode in ('steady_dds', 'steady_wall_dds', 'ahead_dds', 'ahead_virtual_dds', 'ahead_delayed_dds', 'ahead_prehandover_early_dds') else 1):
            captured.append(source.sample('depth')[1])
            source.close()
        elif mode in ('steady_dds', 'ahead_virtual_dds', 'ahead_delayed_dds', 'ahead_prehandover_early_dds'):
            source_clock[0] += .3 if mode == 'ahead_delayed_dds' else dt
        else:
            time.sleep(dt)
        assert time.monotonic() - issued < 2

    captured = []
    source.closing.wait = advance
    source.run()
    depth, = captured
    print('DDS simulated takes:', reads, 'real sensor shot relative to fence:', None if sensor_shot[0] is None else (sensor_shot[0] - issued_wall).total_seconds(), 'sensor capture:', sensor_shot[0].isoformat() if sensor_shot[0] is not None else '0/0',
          'agent media timestamp:', depth['captured_at'], 'old sample marked:', bool(depth.get('follow_fence')), flush=True)
    return depth



FIRST_MARK = []   # 정상 장비 첫 표식 깊이까지 걸린 시간 (따라와 13 차: 서버 대기 GOAL_WAIT_S 1.5 s 안)


def nominal_reader_depth(rid, fence, on_depth):
    from types import SimpleNamespace as NS
    from foothold_agent.depth.discovery import IMAGE, image_topics
    from foothold_agent.depth.source import Source

    print('DDS source', __import__(Source.__module__, fromlist=['Source']).__file__, flush=True)
    image = np.full((360, 640), 3100, dtype='<u2').tobytes()
    rows = image_topics([NS(topic_name='rt/custom/depth', type_name=IMAGE)])
    def take():
        stamp = time.time_ns() - 10_000_000
        sec, nanosec = divmod(stamp, 10**9)
        return [NS(encoding='16UC1', width=640, height=360, step=1280, is_bigendian=0, data=image,
                   header=NS(frame_id='depth_optical_frame', stamp=NS(sec=sec, nanosec=nanosec)))]

    source = Source(NS(robot=rid), env={'FH_GO2_DEPTH_MAX_M':'6'},
                    participant=lambda: 'shared',
                    discovery=lambda _: NS(poll=lambda: rows, close=lambda: None),
                    images=lambda *_: NS(take=take, close=lambda: None))
    issued = time.monotonic()
    source.follow_capture = lambda: (fence, issued)
    seen = []
    def advance(dt):
        if source.seq and (not seen or seen[-1] != source.seq):
            seen.append(source.seq)
            media = source.sample('depth')[1]
            if media.get('follow_fence') and not FIRST_MARK:
                FIRST_MARK.append(time.monotonic() - issued)
            print('real DDS elapsed after capture ms', round((time.monotonic()-issued)*1000,1),
                  'seq', source.seq, 'marked', bool(media.get('follow_fence')), flush=True)
            if not on_depth(source.seq, media):
                source.close()
        if time.monotonic() - issued > 3.25:
            source.close()
        elif not source.closing.is_set():
            time.sleep(dt)
    source.closing.wait = advance
    source.run()


from .test_server_drive import trial



def test_unchanged_subject_is_not_cancelled_by_the_next_rgb(trial, seeded):
    result, goals = control(trial, seeded, trial.app.state.realtime, 0, 0, 'dds_nominal')
    assert result == {'delivered': True, 'reason': 'voice'} and goals
