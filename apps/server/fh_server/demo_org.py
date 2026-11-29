"""People and shifts for the local company demonstration."""

from dataclasses import dataclass


COMPANY = '한결현장운영'
LEGACY_COMPANY = '로컬 개발 조직'
DIRECTOR = '정하윤'


@dataclass(frozen=True)
class Operator:
    name: str
    title: str
    site: str
    hours: str
    robots: tuple[str, ...]


OPERATORS = (
    Operator('김도윤', '운영 관리자', '공정동 A · 큰 공장', '08:00–17:00', ('K-03',)),
    Operator('이서연', '설비 운영자', '충전소 · 공동구', '08:00–17:00', ('K-04',)),
    Operator('박지훈', '교대 운영자', '철골 · 정비동 · 공정동 A', '09:30–18:30', ('K-05', 'K-06')),
    Operator('최유진', '출하 운영자', '출하장 · 해외 플랜트', '14:00–23:00', ('K-07',)),
    Operator('한민재', '시뮬레이션 운영자', '시뮬 관제 · 장애물 경기장', '14:00–23:00', ('K-08',)),
)

# The director reviews controls and demonstrations across shifts. K-08 remains
# assigned to the director in the application, with Han running the demo.
DIRECTOR_ROBOTS = ('Go2 X', 'K-02')
S30_ROBOTS = ('K-03', 'K-05')


def demo_operator(robot):
    if robot in DIRECTOR_ROBOTS:
        return Operator(DIRECTOR, '총괄', '전 현장 · 관제실', '08:00–17:00', DIRECTOR_ROBOTS)
    return next(person for person in OPERATORS if robot in person.robots)
