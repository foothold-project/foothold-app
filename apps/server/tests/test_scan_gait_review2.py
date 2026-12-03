"""Codex 12/03 스캔 Classic 2차 반려 재현 (REPORT-scan-classic.md 2차 4 · 5). 0bd4e2d73 에서 둘 실패, 고친 판에서 통과."""
from sqlalchemy.orm import Session

from apps.server.fh_server.models import MappingSession
from .test_mapping import action
from .test_maps import maps  # noqa: F401
from .test_slam_mapping import bundle, current, post_bundle, report, setup, start  # noqa: F401


def test_late_classic_refusal_does_not_cancel_persisted_mapping(setup):
    initial = start(setup)
    session_id = initial['session_id']
    assert action(setup, 'save', session_id).status_code == 202
    saved = post_bundle(setup, bundle(session_id))
    assert saved.status_code == 201
    assert saved.json()['status'] == 'RECEIVED_ONLY'
    assert not saved.json()['times'].get('start_ack_at')
    refused = report(setup, initial, status='FAILED', phase='FAILED',
                     error_code='SCAN_GAIT_FAILED', reason='다시 누르기')
    assert refused.status_code == 202
    assert current(setup)['status'] == 'RECEIVED_ONLY'


def test_previous_server_start_gets_retained_when_first_save_changes_command_id(setup):
    initial = start(setup)
    session_id = initial['session_id']
    # Recreate the progress JSON written before start_command_id was introduced.
    with Session(setup[-1]) as db:
        row = db.get(MappingSession, session_id)
        row.progress = {key: value for key, value in row.progress.items() if key != 'start_command_id'}
        db.commit()
    assert action(setup, 'save', session_id).status_code == 202
    refused = report(setup, initial, status='FAILED', phase='FAILED',
                     error_code='SCAN_GAIT_FAILED', reason='다시 누르기')
    assert refused.status_code == 202
    assert current(setup)['status'] == 'CANCELLED'
