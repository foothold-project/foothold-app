from pathlib import Path
from datetime import datetime, timedelta, timezone
import time
from types import SimpleNamespace

import numpy as np
import pytest

from foothold_agent.depth.discovery import IMAGE, image_topics
from foothold_agent.depth.source import Source
from . import followme13_continuous_rgb as nominal
from .test_realtime import rt
from .test_server_drive import trial


@pytest.mark.parametrize('lead_ms,lag_ms', [(800, 700), (800, 850), (900, 950)])
def test_prehandover_only_depth_must_not_start_follow(trial, seeded, monkeypatch, lead_ms, lag_ms):
    monkeypatch.setenv('VERIFY13_CASE', f'{lead_ms}-{lag_ms}')
    rgb_inputs = nominal.control
    marks = []
    emitted = []
    def delayed_depth(rid, fence, on_depth):
        pixels = np.full((360, 640), 3100, dtype='<u2').tobytes()
        rows = image_topics([SimpleNamespace(topic_name='rt/custom/depth', type_name=IMAGE)])
        fence_mono = time.monotonic()
        fence_wall = time.time_ns()
        shot = None
        def take():
            nonlocal shot
            shot = time.time_ns() - lag_ms * 1_000_000
            if shot >= fence_wall:
                return []
            stamp = shot + lead_ms * 1_000_000
            sec, nanosec = divmod(stamp, 10**9)
            return [SimpleNamespace(
                encoding='16UC1', width=640, height=360, step=1280, is_bigendian=0, data=pixels,
                header=SimpleNamespace(frame_id='depth_optical_frame',
                                       stamp=SimpleNamespace(sec=sec, nanosec=nanosec)))]
        source = Source(SimpleNamespace(robot=rid), env={'FH_GO2_DEPTH_MAX_M':'6'},
                        participant=lambda: 'shared',
                        discovery=lambda _: SimpleNamespace(poll=lambda: rows, close=lambda: None),
                        images=lambda *_: SimpleNamespace(take=take, close=lambda: None))
        source.follow_capture = lambda: (fence, fence_mono)
        def advance(dt):
            if source.seq and (not emitted or emitted[-1] != source.seq):
                emitted.append(source.seq)
                media = source.sample('depth')[1]
                age = round((shot-fence_wall)/1e6, 1)
                arrival = round((time.monotonic()-fence_mono)*1000, 1)
                marker = media.get('follow_fence') == fence
                assert age < 0
                print(f'lead={lead_ms} lag={lag_ms} seq={source.seq} photographed={age}ms received={arrival}ms marked={marker}', flush=True)
                if marker:
                    marks.append((age, arrival))
                if not on_depth(source.seq, media):
                    source.close()
            if time.monotonic() - fence_mono > 1.10:
                source.close()
            elif not source.closing.is_set():
                time.sleep(dt)
        source.closing.wait = advance
        source.run()
    monkeypatch.setattr(nominal, 'nominal_reader_depth', delayed_depth)
    result, goals = rgb_inputs(trial, seeded, trial.app.state.realtime, 0, 0, 'dds_nominal')
    print(f'lead={lead_ms} lag={lag_ms} prehandover_marks={marks} result={result} goals={goals}', flush=True)
    assert len(emitted) >= 3
    assert result == {'delivered': False, 'reason': 'not_seen'}
    assert not goals
    assert not marks
