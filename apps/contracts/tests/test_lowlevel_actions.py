"""저수준 (START · AME-2) 에서 켜는 동작 목록이 동작표 「저수준」 열과 같은지 (팀장 11/26 08:01)."""
import json
import re
from pathlib import Path
from typing import get_args
import pytest
from pydantic import TypeAdapter, ValidationError
from apps.contracts import models as C

LOWLEVEL = set(get_args(C.LowlevelAction))
# 동작표 action-table-1126 1 절에서 「저수준」 열이 「켬」 인 줄의 SDK 이름 + Greet (SDK 번호 없음 · 팀장 11/26 10:17)
TABLE_ON = {'Sit', 'RiseSit', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Damp', 'Greet'}
# 팀장 12/01 00:09 · 00:35: 앱 일곱 동작은 모든 모드에서 된다. 동작표 (11/26) 에서 회색이던 일어서기를 더한다.
SEVEN_ON = {'StandUp'}
TABLE = Path('/home/jay/data/overnight-1122/briefs/action-table-1126.md')


def test_list_matches_table_and_is_closed_action_subset():
    assert LOWLEVEL == TABLE_ON | SEVEN_ON
    assert LOWLEVEL <= set(get_args(C.Go2ActionName))
    # 회색 줄: 넘어진 뒤 서기 (자동) · 발 긁기 · 뒤집기 · 두 발 걷기 · 물구나무 · 교차 걸음
    assert not LOWLEVEL & {'RecoveryStand', 'Scrape', 'FrontFlip', 'BackFlip', 'LeftFlip',
                           'WalkUpright', 'HandStand', 'CrossStep'}


def test_generated_schema_is_the_same_list():
    schema = json.loads((Path(C.__file__).parent / 'schema' / 'LowlevelAction.json').read_text())
    assert set(schema['enum']) == LOWLEVEL
    off = json.loads((Path(C.__file__).parent / 'schema' / 'FactoryUnsupportedAction.json').read_text())
    assert off.get('enum', [off.get('const')]) == ['Greet'] and 'Greet' in LOWLEVEL   # 값 하나는 const
    query = json.loads((Path(C.__file__).parent / 'schema' / 'LowlevelQuery.json').read_text())
    assert query['enum'] == ['CheckMode', 'AutoRecoveryGet'] and not set(query['enum']) & LOWLEVEL
    control = json.loads((Path(C.__file__).parent / 'schema' / 'ControlMode.json').read_text())
    assert control['enum'] == ['FACTORY', 'LOWLEVEL']


@pytest.mark.parametrize('action', ['Stretch', 'Hello', 'Heart', 'Greet'])
def test_voice_action_uses_the_button_name(action):
    assert action in LOWLEVEL
    for command in (C.VoiceCommand, C.VoiceBodyCommand):
        assert TypeAdapter(command).validate_python(action) == action
    assert C.VoiceResult(transcript=action, command=action, action=action).action == action


@pytest.mark.parametrize('action', ['Dance1', 'Dance2', 'FrontJump', 'FreeJump', 'Scrape', 'Damp'])
def test_other_actions_are_rejected_in_voice_contract(action):
    for command in (C.VoiceCommand, C.VoiceBodyCommand):
        with pytest.raises(ValidationError):
            TypeAdapter(command).validate_python(action)
    with pytest.raises(ValidationError):
        C.VoiceResult(transcript=action, command=None, action=action)


@pytest.mark.skipif(not TABLE.is_file(), reason='동작표 원본은 이 기기에만 있음')
def test_list_matches_table_file():
    names = set(get_args(C.Go2ActionName))
    on, unnamed = set(), []
    for line in TABLE.read_text(encoding='utf-8').splitlines():
        cells = [c.strip() for c in line.strip().strip('|').split('|')]
        if len(cells) != 9 or cells[-1] != '켬':
            continue
        sdk = re.findall(r'[A-Za-z]+', cells[6])
        hit = [w for w in sdk if w in names]
        (on.update(hit) if hit else unnamed.append(cells[0]))
    # SDK 번호가 없는 켬 줄은 인사 하나 = Greet (순정에서 안 됨)
    assert unnamed == ['Greet (인사)']
    assert on | {'Greet'} | SEVEN_ON == LOWLEVEL and set(get_args(C.FactoryUnsupportedAction)) == {'Greet'}


def test_state_carries_optional_control():
    assert 'control' in C.ScreenState.model_fields and 'control' in C.AgentState.model_fields
    schema = json.loads((Path(C.__file__).parent / 'schema' / 'ScreenState.json').read_text())
    assert 'control' not in schema.get('required', [])


def test_agent_mirror_matches_contract():
    from apps.agent.foothold_agent.go2_direct import actions
    # 일어서기는 에이전트가 실행기 자세 단계로 처리한다 (서 있으면 키 없이 끝 · 엎드림 StandUp · 앉음 RiseSit).
    assert set(actions.LOWLEVEL) | SEVEN_ON == LOWLEVEL and LOWLEVEL <= actions.ACTIONS
    # 12/06 06:20: 순정 인사 (Greet) 는 SDK Hello 로 보낸다 (FACTORY_SDK). 계약의 FactoryUnsupportedAction 은 옛 이름으로 남고,
    # 그 이름마다 순정 SDK 동작이 있어 에이전트가 순정에서 거절하는 동작은 없다 (NO_FACTORY 빈 집합 · Codex NOLATCH2 막음 3).
    assert not actions.NO_FACTORY and actions.FACTORY_SDK == {'Greet': 'Hello'} and 'Hello' in actions.ACTIONS
    assert set(get_args(C.FactoryUnsupportedAction)) <= set(actions.FACTORY_SDK) and actions.LOWLEVEL['Greet'] == 'L1+A'
    assert actions.LOWLEVEL_QUERY == set(get_args(C.LowlevelQuery))
