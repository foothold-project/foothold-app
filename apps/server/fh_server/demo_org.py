"""People and shifts for the local company demonstration."""

from dataclasses import dataclass

from .org_roster_0052 import DIRECTOR

COMPANY = '한결현장운영'
LEGACY_COMPANY = '로컬 개발 조직'


@dataclass(frozen=True)
class Operator:
    name: str
    title: str
    site: str
    hours: str
    robots: tuple[str, ...]


OPERATORS = (
    Operator('운영자 A', '운영자', '공정동 A · 해외 플랜트', '08:00–17:00', ('K-02', 'K-03')),
    Operator('운영자 B', '운영자', '지하 공동구', '08:00–17:00', ('K-04',)),
    Operator('운영자 C', '운영자', '공정동 A · 큰 공장', '09:30–18:30', ('K-05', 'K-06')),
    Operator('운영자 D', '운영자', '해외 플랜트 · 장애물 경기장', '14:00–23:00', ('K-07',)),
    Operator('운영자 E', '운영자', '지하 공동구 · 장애물 경기장', '14:00–23:00', ()),
    Operator('운영자 F', '운영자', '큰 공장', '14:00–23:00', ('K-08',)),
)

DIRECTOR_ROBOTS = ('Go2 X',)
S30_ROBOTS = ('K-03', 'K-05')


def demo_operator(robot):
    if robot in DIRECTOR_ROBOTS:
        return Operator(DIRECTOR, '총괄', '전 현장 · 관제실', '08:00–17:00', DIRECTOR_ROBOTS)
    return next(person for person in OPERATORS if robot in person.robots)
