"""재기동 보정 (mai 결정 80, 11/29 17:05): 8830 재기동 직후 한 번 돌리는 도구 (apps/server/tools/sim_restart_adjust.py).

시뮬 로봇마다 시작 SoC = 마지막 기록 값 + 확인된 정지부터 지금까지 충전 (simulation.CHARGE_PCT_PER_H), 상한 100.
기록이 없으면 80 %. 결과는 SIM_VITALS_ADJUSTED 사건 (data.reason restart_adjust) 으로 남기고, 다음 시작은 그 값에서
충전을 다시 더하지 않는다. 같은 재기동에서 두 번 돌려도 한 번만. --dry-run 은 쓰지 않는다.
"""
import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event
from apps.server.tools import sim_restart_adjust as T
from apps.server.tests.test_simulation import clean_ros_environment, isolated_manager_startup  # noqa: F401
from .test_sim_vitals_resume import context, disconnected, removed, start  # noqa: F401  (fixture)


def adjust(client, seeded, rid, dry_run=False):
    with Session(client.app.state.engine) as db:
        rows = T.adjust(db, seeded['org'], robot_ids=[rid], dry_run=dry_run)
        db.commit()
    return {r['robot_id']: r for r in rows}[rid]


def marks(client, rid):
    with Session(client.app.state.engine) as db:
        return list(db.scalars(select(Event).where(Event.robot_id == rid, Event.code == 'SIM_VITALS_ADJUSTED')))


def test_recorded_soc_plus_charge_since_the_confirmed_stop(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None
    disconnected(client, seeded, rid, ago_s=3600, data={'sim_vitals': {
        'battery_soc': 10.0, 'joint_temp_c': [30] * 12, 'state_age_s': 0}})
    removed(client, seeded, rid, ago_s=3600)
    dry = adjust(client, seeded, rid, dry_run=True)
    assert dry['before'] == 10.0 and 90 <= dry['after'] < 90.2 and not marks(client, rid)  # dry-run writes nothing
    row = adjust(client, seeded, rid)
    assert row['before'] == 10.0 and 90 <= row['after'] < 90.2 and row['applied'] is True
    [mark] = marks(client, rid)
    assert mark.data['reason'] == 'restart_adjust' and mark.data['after'] == row['after']
    vitals = start(client, cfg, rid)
    assert vitals['battery_soc'] == row['after'] and vitals['joint_temp_c'] == [30] * 12  # no second charge
    assert vitals['rest_s'] >= 3600


def test_no_record_starts_at_80(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None  # registers the body; nothing reported yet
    row = adjust(client, seeded, rid)
    assert row['before'] is None and row['after'] == 80.0 and row['applied'] is True
    assert start(client, cfg, rid)['battery_soc'] == 80.0


def test_running_twice_applies_once(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None
    disconnected(client, seeded, rid, ago_s=7200, data={'sim_vitals': {
        'battery_soc': 0.0, 'joint_temp_c': [30] * 12, 'state_age_s': 0}})
    removed(client, seeded, rid, ago_s=1800)
    first = adjust(client, seeded, rid)
    second = adjust(client, seeded, rid)
    assert 40 <= first['after'] < 40.1 and first['applied'] is True   # 30 분 × 80 %/h
    assert second['applied'] is False and second['after'] == first['after']
    assert len(marks(client, rid)) == 1
    assert start(client, cfg, rid)['battery_soc'] == first['after']


def test_a_new_link_record_after_the_adjust_wins(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None
    adjust(client, seeded, rid)  # 80
    disconnected(client, seeded, rid, ago_s=0, data={'sim_vitals': {
        'battery_soc': 61.5, 'joint_temp_c': [30] * 12, 'state_age_s': 0}})
    assert start(client, cfg, rid)['battery_soc'] == 61.5


def test_command_dry_run_lists_every_sim_robot_and_writes_nothing(context, seeded, monkeypatch, capsys):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None
    monkeypatch.setenv('FH_DATABASE_URL', seeded['urls']['app'])
    T.main(['--dry-run', '--org', str(seeded['org'])])
    out = capsys.readouterr().out
    lines = [json.loads(line) for line in out.splitlines()]
    [mine] = [line for line in lines if line['robot_id'] == rid]
    assert mine['before'] is None and mine['after'] == 80.0 and mine['applied'] is False
    assert seeded['urls']['app'] not in out and not marks(client, rid)  # the URL is never printed


def test_a_released_bodys_adjust_does_not_block_the_next_one(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None
    adjust(client, seeded, rid)  # 80, then the user releases the body
    removed(client, seeded, rid, ago_s=0, reason='requested')
    assert start(client, cfg, rid) is None  # first start after the release: simulator defaults
    row = adjust(client, seeded, rid)
    assert row['applied'] is True and row['before'] is None and row['after'] == 80.0
    assert len(marks(client, rid)) == 2
