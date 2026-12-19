"""폰 출발 전 점검 「나중에」 건너뜀 기록 (P7 · 06:18 승인 · 감사 23:14 61 줄)."""
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select

from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.models import Event
from .test_maps import auth


def test_later_records_skipped_precheck(seeded, tmp_path):
    settings = Settings(seeded['urls']['app'], seeded['org'], files_root=str(tmp_path))
    robot = str(seeded['robots']['mine'])
    with TestClient(create_app(settings), base_url='https://testserver') as client:
        owner = auth(client, 'one')
        path = f'/api/v1/robots/{robot}/precheck/skip'
        assert client.post(path, headers=owner, json={'blocked': ''}).status_code in (400, 422)
        assert client.post(path, json={'blocked': '배터리'}).status_code == 401
        assert client.post(path, headers=owner, json={'blocked': '배터리'}).status_code == 204
        engine = client.app.state.engine
        with engine.connect() as db:
            rows = db.execute(select(Event.severity, Event.message, Event.data).where(
                Event.code == 'PRECHECK_SKIPPED')).all()
    assert len(rows) == 1
    severity, message, data = rows[0]
    assert severity == 'WARN' and data == {'reason': '배터리'}
    assert '나중에' in message and '배터리' in message
