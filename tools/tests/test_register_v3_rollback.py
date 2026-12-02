"""tools/mission_seed/register_v3 되돌리기: 도는 회차가 쓰는 시나리오 (409 RESOURCE_IN_USE) 는 남기고 나머지는 계속 지운다.

격리 8894 12/02: 끊긴 회차 하나가 시나리오를 붙잡아 되돌리기가 그 자리에서 멈추고 임무 20 개가 남았다.
"""
import json
import sys
from argparse import Namespace
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mission_seed'))
import register_v3 as R  # noqa: E402


def test_rollback_skips_in_use_rows_and_keeps_going(tmp_path, monkeypatch, capsys):
    ledger = dict(api='http://iso', dry_run=False, slots=['s1'], assignments=['a1'], updated=[],
                  charge=[dict(robot_id='r1', previous=None)],
                  created=[dict(kind='missions', id='m1', name='v3 임무'), dict(kind='scenarios', id='busy', name='F-F'),
                           dict(kind='scenarios', id='free', name='F-C'), dict(kind='missions', id='gone', name='v3 지운 것')])
    path = tmp_path / 'ledger.json'; path.write_text(json.dumps(ledger))
    calls = []

    def call(self, method, url, body=None, write=False, headers=None, **_):
        calls.append((method, url))
        if url.endswith('/busy'):
            raise R.ApiError(409, 'RESOURCE_IN_USE', 'in use')
        if url.endswith('/gone'):
            raise R.ApiError(404, 'NOT_FOUND', 'gone')
        return {}
    monkeypatch.setattr(R.Api, 'call', call)
    monkeypatch.setattr(R.Api, 'login', lambda self, *a: None)
    monkeypatch.setattr(R, 'credentials', lambda args: ('u', 'p'))
    with pytest.raises(SystemExit) as stop:
        R.rollback(Namespace(rollback=str(path), api=None, dry_run=False, account_file=None))
    assert stop.value.code == 3
    out = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert out['archived'] == 2 and out['blocked'] == 1 and out['gone'] == 1 and out['slots'] == 1 and out['charge'] == 1
    assert ('DELETE', '/api/v1/scenarios/free') in calls and ('DELETE', '/api/v1/missions/m1') in calls


def test_rollback_other_errors_still_stop(tmp_path, monkeypatch):
    path = tmp_path / 'ledger.json'
    path.write_text(json.dumps(dict(api='http://iso', dry_run=False, slots=['s1'], assignments=[], updated=[], charge=[], created=[])))

    def call(self, method, url, *a, **k):
        raise R.ApiError(500, 'INTERNAL', 'boom')
    monkeypatch.setattr(R.Api, 'call', call)
    monkeypatch.setattr(R.Api, 'login', lambda self, *a: None)
    monkeypatch.setattr(R, 'credentials', lambda args: ('u', 'p'))
    with pytest.raises(R.ApiError):
        R.rollback(Namespace(rollback=str(path), api=None, dry_run=False, account_file=None))
