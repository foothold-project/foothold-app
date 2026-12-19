"""Codex 12/03 검토 재현 시험 (예약 표지가 Observer relay 를 지남 · 동시 재시도 첫 요청)."""
from collections import Counter
from threading import Lock, local
from urllib.error import URLError
from uuid import uuid4

import pytest

from foothold_agent.executor.scenario import ScenarioSource
from test_run_relay import cloud, free_phone, r, result


def test_scheduled_mode_survives_real_observer_relay(cloud):
    rig = cloud
    free_phone(rig)
    rig.run_id = str(uuid4())
    schedule_id = 'schedule:' + str(uuid4())
    rig.observer.receive({'t': 'lease', 'lease_id': rig.lease, 'holder_type': 'RUN:' + rig.run_id})
    rig.observer.receive({
        **rig.start, 't': 'run.start', 'request_id': schedule_id,
        'user_id': rig.user, 'run_id': rig.run_id, 'lease_id': rig.lease,
        'assignment_id': str(uuid4()),
    })
    assert result(rig.observer)['code'] == 'OK'
    assert rig.runs.current['request'].get('request_id') == schedule_id


def test_cohort_retry_timing(monkeypatch):
    per_source = local()
    counts = Counter()
    lock = Lock()

    class SilentOpener:
        def open(self, request, *, timeout):
            t = getattr(per_source, 't', 0)
            with lock:
                counts[t] += 1
            per_source.t = t + timeout
            raise URLError(TimeoutError())

    monkeypatch.setattr('urllib.request.build_opener', lambda *_: SilentOpener())
    sources = [ScenarioSource('https://example.invalid', 'synthetic-fixture') for _ in range(6)]
    plan_request = {'scenario_id': str(uuid4()), 'scenario_version': 1}
    try:
        futures = [source.fetch(plan_request) for source in sources]
        for future in futures:
            with pytest.raises(URLError):
                future.result(timeout=5)
    finally:
        for source in sources:
            source.pool.shutdown()
    print('synthetic timeout cohort request starts:', sorted(counts.items()))
    assert counts[0] == len(sources)
