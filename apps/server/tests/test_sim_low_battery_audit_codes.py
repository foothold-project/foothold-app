"""저전력 인계 감사 사건 (STARTED · FAILED) 이 서버 사건 글 · 계약 레지스트리에 있어 KeyError 로 빠지지 않는다 (SIM-PAIR-SETUP-1201 재현)."""
from types import SimpleNamespace
from uuid import uuid4

from apps.contracts import messages
from apps.server.fh_server import event_messages, sim_low_battery


class _Rt:
    def __init__(self):
        self.notes = []
        self.scheduled_runs = {}

    def note_audit(self, rid, item):
        self.notes.append((rid, item))


def _codes_from_finish(monkeypatch):
    out = []
    for state in ('STARTED', 'FAILED'):
        rt = _Rt()
        item = {'robot_id': str(uuid4()), 'run_id': uuid4()}
        monkeypatch.setattr(sim_low_battery, 'keep_target_run', lambda *a, **k: None)
        sim_low_battery.finish(rt, item, state, 'RESERVE_BUSY')
        out.append(rt.notes[0][1]['op'])
    return out


def test_finish_codes_have_server_template_and_contract_entry(monkeypatch):
    codes = _codes_from_finish(monkeypatch)
    assert codes == ['SIM_LOW_BATTERY_HANDOVER_STARTED', 'SIM_LOW_BATTERY_HANDOVER_FAILED']
    for code in codes:
        ev = SimpleNamespace(code=code, data={'to_run_id': 'x', 'reason': 'RESERVE_BUSY'})
        assert event_messages.message_code(ev, False) == code
        assert code in messages.MESSAGE_PARAMS
        assert event_messages.CATEGORIES[code] == 'RUN'


def test_failed_text_names_robot_and_reason():
    """E1: FAILED 글은 RUN_HANDOVER_FAILED 처럼 로봇과 까닭을 적는다."""
    assert messages.MESSAGE_PARAMS['SIM_LOW_BATTERY_HANDOVER_FAILED'] == ('time', 'reason', 'robot')
    text = event_messages.render_ko('SIM_LOW_BATTERY_HANDOVER_FAILED',
                                    {'time': '22:30', 'robot': 'Go2-A', 'reason': 'RESERVE_BUSY'})
    assert 'Go2-A' in text and '까닭 RESERVE_BUSY' in text
