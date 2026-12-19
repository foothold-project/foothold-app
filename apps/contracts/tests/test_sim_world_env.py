"""World environment field: site (existing worlds), empty, obstacles (app-design chip, 11/30), course (지형 코스 12/03).
obstacle_arena (장애물 경기장) 도 obstacles: 팀장 12/03 12:07 「장애물」 칩은 우리 경기장."""
import pytest
from pydantic import ValidationError

from apps.contracts import models as C


def test_env_table_names_the_two_environment_worlds():
    assert C.SIM_WORLD_ENVS == {'sim_empty': 'empty', 'sim_obstacles': 'obstacles', 'obstacle_arena': 'obstacles',
                                'collapsed_house_v2': 'obstacles', 'terrain_course': 'course'}   # 무너진 집 (팀장 12/05 18:11)


def test_existing_world_defaults_to_site():
    assert C.SimWorld(id='plant_a', name='공정동 A').env == 'site'
    assert C.SimWorld(id='sim_empty', name='빈 공간', env='empty').model_dump()['env'] == 'empty'


def test_env_is_optional_in_the_response_schema():
    # Additive field: clients compiled against the previous contract stay valid.
    assert 'env' not in C.SimWorld.model_json_schema().get('required', [])


def test_unknown_env_refused():
    with pytest.raises(ValidationError):
        C.SimWorld(id='x', name='x', env='stairs')


@pytest.mark.parametrize('world', ['sim_empty', 'sim_obstacles', 'terrain_course'])
def test_environment_worlds_start_as_one_floor_worlds(world):
    assert C.SimWorldStart(world_id=world).model_dump() == dict(world_id=world, spawn_floor_id=None)
