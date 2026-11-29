"""S8: server alert · event · notice text carries a stable code and flat params.

The Korean text stays byte for byte what the server wrote before (golden file captured
from event_messages.render at 89e69733). code + params must rebuild that text, so a web
build can render ko or en from them, while older builds keep reading `message` / `title`.
"""
import ast
import json
import re
import string
from datetime import datetime
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.leases import Effect
from apps.server.fh_server.models import Event, Notification, now
from .conftest import login

GOLDEN = json.loads((Path(__file__).parent / 'fixtures' / 'event_messages_golden.json').read_text(encoding='utf-8'))
ORG = UUID(int=1)
IDS = {'r': UUID(int=11), 'p': UUID(int=21), 'o': UUID(int=22)}
AT = datetime.fromisoformat(GOLDEN['about'].rsplit('at = ', 1)[1])
UPPER_SNAKE = re.compile(r'^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$')

# notifications.KINDS titles before S8 (89e69733), by event code.
OLD_TITLES = {
    'STOP_REQUESTED': '정지 요청', 'STOP_REQUEST_CONFIRMED': '정지 확인', 'APPROVAL_REQUESTED': '결재 요청',
    'APPROVAL_DECIDED': '결재 결과', 'APPROVAL_CANCELED': '결재 취소', 'APPROVAL_STALE': '지도 변경으로 승인 불가',
    'REQUEST': '조종권 요청', 'AGENT_DISCONNECTED': '연결 끊김', 'LINK_LOST': '연결 끊김', 'SERVER_LINK_LOST': '연결 끊김',
    'BATTERY_LOW': '배터리 부족', 'ROUTE_DEVIATION': '경로 이탈', 'RUN_FAILED': '실행 실패', 'RUN_COMPLETED': '실행 완료',
}


class FakeDB:
    """render() only reads robot and user names; answer them without PostgreSQL."""
    def __init__(self, names):
        self.names = names

    def scalar(self, stmt):
        table = stmt.selected_columns[0].table.name
        ident = [v for k, v in stmt.compile().params.items() if k.startswith('id_')][0]
        return self.names.get('robot' if table == 'robots' else 'person' if ident == IDS['p'] else 'other')


def golden_event(case):
    code, agent, names, ids, data, robot_at, message = case
    from apps.server.fh_server import event_messages as messages
    ev = Event(org_id=ORG, code=code, data=json.loads(json.dumps(GOLDEN['data'][data])), at=AT,
               robot_at=datetime.fromisoformat(robot_at) if robot_at else None,
               robot_id=IDS['r'] if 'r' in ids else None, user_id=IDS['p'] if 'p' in ids else None)
    messages.render(FakeDB(GOLDEN['names'][names]), ev, agent=agent, other_user_id=IDS['o'] if 'o' in ids else None)
    return ev, message


def test_registry_codes_are_upper_snake_with_a_params_schema_each():
    from apps.contracts import messages as R
    from apps.contracts import models as C
    assert R.MESSAGE_PARAMS and all(UPPER_SNAKE.match(code) for code in R.MESSAGE_PARAMS)
    assert set(R.MESSAGE_PARAMS) == set(R.EVENT_MESSAGE_PARAMS) | set(R.NOTICE_TITLE_CODES)
    assert not set(R.EVENT_MESSAGE_PARAMS) & set(R.NOTICE_TITLE_CODES)
    for code, params in R.MESSAGE_PARAMS.items():
        assert set(params) <= set(R.PARAM_TYPES), (code, params)
    assert set(C.MessageParamsByCode.model_fields) == set(R.MESSAGE_PARAMS)
    schema = C.MessageParamsByCode.model_json_schema()
    for code, params in R.MESSAGE_PARAMS.items():
        ref = schema['properties'][code]['$ref'].rsplit('/', 1)[1]
        assert set(schema['$defs'][ref].get('properties', {})) == set(params), code
    assert set(C.TOP['MessageCode'].__args__) == set(R.MESSAGE_PARAMS)


def test_server_korean_templates_match_the_contract_registry():
    from apps.contracts import messages as R
    from apps.server.fh_server import event_messages as messages
    assert set(messages.KO) | set(messages.PLAIN) == set(R.EVENT_MESSAGE_PARAMS)
    assert not set(messages.KO) & set(messages.PLAIN)
    for code, template in messages.KO.items():
        fields = {name for _, name, _, _ in string.Formatter().parse(template) if name}
        params = {param for f in fields for param in messages.PLACEHOLDER_PARAM[f]}
        assert params | {'time'} == set(R.EVENT_MESSAGE_PARAMS[code]), code
    for code in messages.PLAIN:
        assert R.EVENT_MESSAGE_PARAMS[code] == ()


def test_sim_map_events_written_without_render_keep_their_sentence_and_get_a_code():
    from apps.server.fh_server import event_messages as messages
    # sim_maps.py literals before S8 (89e69733).
    assert messages.PLAIN == {
        'SIM_PAIR_REPAIRED': '시뮬 지형·지도 짝 정리',
        'SIM_MAP_REGISTERED': '시뮬 월드 지도를 결재 없이 승인 등록했습니다.',
        'SIM_MODEL_REJECTED': '시뮬 월드 3D 모형을 검사에서 거절해 붙이지 않았습니다.',
        'SIM_MODEL_REJECTED_DETACHED': '시뮬 월드 3D 모형을 검사에서 거절해 이전 모형을 떼고 2D 로 되돌렸습니다.',
    }
    for code, sentence in messages.PLAIN.items():
        stored = messages.plain(code)
        assert messages.render_ko(stored['message_code'], stored['message_params']) == sentence
    assert messages.plain('SIM_MAP_REGISTERED') == {'message': messages.PLAIN['SIM_MAP_REGISTERED'],
                                                    'message_code': 'SIM_MAP_REGISTERED', 'message_params': {}}
    # No server module writes an Event message by hand any more: render() or plain() only.
    root = Path(__file__).resolve().parents[1] / 'fh_server'
    for path in root.glob('*.py'):
        for node in ast.walk(ast.parse(path.read_text(encoding='utf-8'))):
            if isinstance(node, ast.Call) and getattr(node.func, 'id', None) == 'Event':
                assert 'message' not in {k.arg for k in node.keywords}, (path.name, node.lineno)


def test_every_golden_event_keeps_its_text_and_carries_code_and_params():
    from apps.contracts import messages as R
    from apps.contracts import models as C
    from apps.server.fh_server import event_messages as messages
    assert len(GOLDEN['cases']) == 880
    for case in GOLDEN['cases']:
        ev, old = golden_event(case)
        assert ev.message == old, case[:2]
        assert ev.message_code in R.EVENT_MESSAGE_PARAMS, case[:2]
        assert set(ev.message_params) == set(R.EVENT_MESSAGE_PARAMS[ev.message_code]), case[:2]
        assert all(not isinstance(v, (dict, list)) for v in ev.message_params.values())
        C.MessageParamsByCode.model_fields[ev.message_code].annotation.model_validate(ev.message_params)
        stored = json.loads(json.dumps(ev.message_params, allow_nan=False))
        assert messages.render_ko(ev.message_code, stored) == old, case[:2]


def test_variant_texts_have_their_own_codes():
    # A different Korean sentence for the same event code gets a different message code.
    seen = {}
    for case in GOLDEN['cases']:
        ev, _ = golden_event(case)
        seen.setdefault((case[0], case[1], ev.message_code), case)
    pairs = {(code, agent, message_code) for code, agent, message_code in seen}
    assert ('SCENARIO_VERSION_CREATED', False, 'SCENARIO_VERSION_AUTO_MAP') in pairs
    assert ('APPROVAL_STALE', False, 'APPROVAL_STALE_ASSIGNMENT') in pairs
    assert ('ROBOT_DISCONNECTED', False, 'ROBOT_DISCONNECTED_SIM') in pairs
    assert ('HISTORY_STORAGE_BLOCKED', True, 'AGENT_HISTORY_STORAGE_BLOCKED') in pairs
    assert ('LOGIN', True, 'AGENT_EVENT') in pairs and ('GO2_STOP_HELD', True, 'AGENT_EVENT') in pairs


def test_notification_titles_have_codes_and_keep_the_korean_title():
    from apps.contracts import messages as R
    from apps.server.fh_server import notifications
    assert set(notifications.KINDS) == set(OLD_TITLES)
    assert set(notifications.TITLES) == set(R.NOTICE_TITLE_CODES)
    for code, title in OLD_TITLES.items():
        title_code = notifications.KINDS[code][1]
        assert title_code in R.NOTICE_TITLE_CODES and notifications.TITLES[title_code] == title
    assert notifications.TITLES['NOTICE_ASSIGNMENT_STALE'] == '배정 대상 변경으로 승인 불가'


def record(client, seeded, op='AGENT_DISCONNECTED', **body):
    return client.app.state.realtime.record(Effect('audit', str(seeded['robots']['mine']),
        {'op': op, 'at': now(), **body}))


def test_persisted_event_and_notification_carry_code_and_params_over_http(client, seeded):
    login(client, 'one')
    pushed = record(client, seeded, data={'last_status': 'IDLE'})
    assert pushed['message_code'] == 'AGENT_DISCONNECTED'
    assert pushed['message_params'] == {'time': pushed['message'][:5], 'robot': 'mine', 'status': 'IDLE'}
    events = client.get('/api/v1/events').json()['items']
    got = next(item for item in events if item['id'] == pushed['id'])
    assert got['message'] == pushed['message']
    assert (got['message_code'], got['message_params']) == (pushed['message_code'], pushed['message_params'])
    note = client.get('/api/v1/notifications').json()['items'][0]
    assert note['title'] == '연결 끊김' and note['title_code'] == 'NOTICE_LINK_LOST'
    assert note['body'] == pushed['message']
    assert (note['message_code'], note['message_params']) == (pushed['message_code'], pushed['message_params'])
    exported = client.get('/api/v1/events/export.csv').text.lstrip('﻿').splitlines()[0]
    assert exported == 'id,at,robot_at,category,code,severity,message,robot_id,user_id,run_id,data'


def test_rows_written_before_s8_read_back_with_null_codes(client, seeded):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        ev = Event(org_id=seeded['org'], robot_id=seeded['robots']['mine'], category='SAFETY', code='STOP',
                   message='옛 글', data={})
        db.add(ev)
        db.flush()
        db.add(Notification(org_id=seeded['org'], user_id=seeded['users']['one'], event_id=ev.id,
                            kind='LINK_LOST', title='연결 끊김', body='옛 글', link='#/history'))
        db.commit()
        assert db.scalar(select(Event.message_code).where(Event.id == ev.id)) is None
    engine.dispose()
    login(client, 'one')
    got = next(item for item in client.get('/api/v1/events').json()['items'] if item['message'] == '옛 글')
    assert got['message_code'] is None and got['message_params'] is None
    note = client.get('/api/v1/notifications').json()['items'][0]
    assert note['title_code'] is None and note['message_code'] is None and note['message_params'] is None


def test_params_survive_a_javascript_json_parse_and_rebuild_the_same_text(tmp_path):
    """A web client parses params with JSON.parse: 100.0 becomes 100 there, so text comes from <name>_text."""
    import shutil
    import subprocess
    from apps.server.fh_server import event_messages as messages
    node = shutil.which('node')
    assert node, 'node is required for the JavaScript round trip'
    rows = []
    for case in GOLDEN['cases']:
        ev, old = golden_event(case)
        rows.append([ev.message_code, ev.message_params, old])
    rows.append([*[v for k, v in messages.plain('SIM_MODEL_REJECTED').items() if k != 'message'], messages.PLAIN['SIM_MODEL_REJECTED']])
    source = tmp_path / 'rows.json'
    source.write_text(json.dumps(rows, ensure_ascii=False, allow_nan=False), encoding='utf-8')
    parsed = subprocess.run([node, '-e', 'const fs = require("fs"); process.stdout.write('
                             'JSON.stringify(JSON.parse(fs.readFileSync(process.argv[1], "utf8"))))', str(source)],
                            check=True, capture_output=True, text=True).stdout
    back = json.loads(parsed)
    assert len(back) == len(rows)
    assert any(row[1].get('battery_text') == '100.0' and row[1]['battery'] == 100 for row in back)
    for code, params, old in back:
        assert messages.render_ko(code, params) == old, (code, params)


def test_approval_params_carry_the_stable_kind_not_the_korean_label():
    from apps.server.fh_server import event_messages as messages
    names = {'robot': '나비', 'person': '한별', 'other': '도윤'}
    for kind, label in [('MAP_REVISION', '지도 수정'), ('MAP_ROLLBACK', '지도 되돌리기'), ('SCENARIO_ASSIGNMENT', '시나리오 배정')]:
        ev = Event(org_id=ORG, user_id=IDS['p'], code='APPROVAL_REQUESTED', at=AT,
                   data={'kind': label, 'approval_kind': kind, 'number': 4, 'reason': '벽 수정'})
        messages.render(FakeDB(names), ev)
        assert ev.message == f'14:02 한별님이 {label} 4판 결재를 요청했습니다. 이유: 벽 수정.'
        assert ev.message_params['approval_kind'] == kind and ev.message_params['kind'] is None
        assert messages.render_ko(ev.message_code, ev.message_params) == ev.message
    assert set(messages.APPROVAL_LABELS) == {'MAP_REVISION', 'MAP_ROLLBACK', 'SCENARIO_ASSIGNMENT'}
