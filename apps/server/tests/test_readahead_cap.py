"""ReadAhead must not answer slow reads with more reads (8830 11/29 21:44~21:56 POLICY_STALE for every role).

Real threads and a real clock, no DB: a slow loader keeps at most INFLIGHT_CAP reads in flight and the
submission rate does not grow; a fast loader still yields snapshots well inside the 0.5 s motion rule.
"""
import asyncio
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from apps.server.fh_server.realtime import ReadAhead


def run_pipeline(duration, seconds, workers=16, min_interval=.015):
    lock = threading.Lock()
    seen = {'now': 0, 'max': 0}

    def read():
        with lock:
            seen['now'] += 1
            seen['max'] = max(seen['max'], seen['now'])
        try:
            time.sleep(duration)
            return {'ok': True}
        finally:
            with lock:
                seen['now'] -= 1

    async def check():
        executor = ThreadPoolExecutor(max_workers=workers)
        pipeline = ReadAhead(read, time.monotonic, executor, min_interval=min_interval)
        try:
            await asyncio.sleep(seconds)
            await pipeline.next()
            return pipeline.submitted, time.monotonic() - pipeline.stamp, pipeline
        finally:
            await pipeline.close()
            await asyncio.to_thread(executor.shutdown, wait=True)

    submitted, age, pipeline = asyncio.run(check())
    return seen['max'], submitted, age, pipeline


def test_slow_loader_keeps_in_flight_at_cap_and_does_not_add_reads():
    peak, submitted, _, pipeline = run_pipeline(.45, 1.6)
    assert peak <= 2 and submitted <= 9, (peak, submitted)  # before: executor max in flight, start every 0.02 s
    # Two overlapping 0.45 s reads: about one start per 0.225 s, never the executor's 16.
    assert submitted <= 1.6 / (.45 / 2) + 2, submitted
    assert ReadAhead.INFLIGHT_CAP == 2 and pipeline.max_inflight <= 2


def test_fast_loader_stays_fresh_at_nominal_rate():
    peak, submitted, age, pipeline = run_pipeline(.005, 1.0)
    assert peak <= 2
    assert age < .2, age  # well inside the 0.5 s motion snapshot rule
    assert 6 <= submitted <= 14, submitted  # ~10/s, same as before at low latency
    assert pipeline.last_latency < .2


def test_window_counts_since_last_summary_then_resets():
    _, submitted, _, pipeline = run_pipeline(.005, .5)
    first = pipeline.window()
    assert first['submitted'] == submitted and first['inflight_max'] >= 1 and first['max_ms'] >= 5
    again = pipeline.window()
    assert again['submitted'] == 0 and again['max_ms'] == 0


def test_summary_line_names_each_lane_and_media_reads():
    from types import SimpleNamespace as NS
    from apps.server.fh_server.realtime import Realtime
    lane = NS(window=lambda: dict(submitted=10, inflight_max=2, now=1, last_ms=12, max_ms=40))
    rt = NS(policy_pipelines={'view': lane, 'control': lane}, agent_pipeline=lane, screens={1: 0},
            agents={'k01': NS(auth_checked=9.3), 'k02': NS(auth_checked=9.9)}, clock=lambda: 10.0,
            refusals={'policy_stale': 31, 'auth_pending': 20},
            drive_media=NS(read_window=lambda: 'media:agent_auth=3 agent_auth_cached=7 viewer_auth=0'))
    line = Realtime.read_summary_line(rt)
    assert line.startswith('FH_READS summary window_s=10 screens=1 agents=2 ')
    for name in ('agent:sub=10', 'control:sub=10 inflight_max=2', 'view:sub=10', 'media:agent_auth=3',
                 'agent_auth_age_ms max=700 over_500=1', 'refused policy_stale=31 auth_pending=20'):
        assert name in line, line
    assert rt.refusals == {'policy_stale': 0, 'auth_pending': 0}
