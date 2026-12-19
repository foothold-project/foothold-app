"""Approved organization and rehearsal assignments used by migration 0052."""

DIRECTOR = '오흥재'
OPERATORS = tuple(f'운영자 {letter}' for letter in 'ABCDEF')

SUPERVISORS = {
    'factory': '오현민',
    'tunnel': '이민우',
    'overseas': '임석헌',
}

# Each named robot keeps its UUID. A floor may have several robots per operator.
REHEARSAL = {
    'plant_a/l1': (('K-02', 'A'), ('K-03', 'A'), ('K-05', 'C')),
    's30_factory_yard/f1': (
        ('K-06', 'C'), ('K-08', 'F'), ('마당 교대 4', 'C'),
        ('공정동 2층 4', 'F'), ('공장 지붕 3', 'C'), ('공장 지붕 4', 'F'),
    ),
    's30_factory_inside/f1': (('공정동 2층 1', 'F'), ('공정동 2층 2', 'C'), ('공정동 2층 3', 'F')),
    's30_factory_roof/f1': (('공장 지붕 1', 'C'), ('공장 지붕 2', 'F')),
    's30_tunnel_a/f1': (('K-04', 'B'), ('공동구 A 2', 'B'), ('공동구 A 3', 'E')),
    's30_tunnel_b/f1': (('공동구 B 1', 'B'), ('공동구 B 2', 'E'), ('공동구 B 3', 'E')),
    's30_overseas_ground/f1': (('해외 지상 1', 'D'), ('해외 지상 2', 'D'), ('해외 지상 3', 'A')),
    's30_overseas_pipes/f1': (('해외 배관층 1', 'D'), ('해외 배관층 2', 'A')),
    's30_arena/f1': (('K-07', 'D'), ('경기장 2', 'E')),
}

WORLD_SITE = {
    **{f's30_factory_{part}/f1': 'factory' for part in ('yard', 'inside', 'roof')},
    **{f's30_tunnel_{part}/f1': 'tunnel' for part in ('a', 'b')},
    **{f's30_overseas_{part}/f1': 'overseas' for part in ('ground', 'pipes')},
}


def manages_lease(user, robot):
    site = getattr(user, 'lease_site', None)
    return bool(robot is not None and (user.role == 'ORG_ADMIN' or (
        site and robot.simulation and site == getattr(robot, 'lease_site', None))))
