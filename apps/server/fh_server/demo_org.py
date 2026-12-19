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

# 데모 로봇 연결 정보 (PUBLIC-GAP 12/07 23:19 A2 · A4 · 시안 B2 m1 「FACTORY-5G · 신호 좋음」 · 「켜짐 · 판 1.4」).
# 데모는 실제와 같은 꼴로 보이는 시연 로봇이라 망을 거치지 않아도 로봇 설정 · 점검이 시안처럼 채워지게 서버가 이 값을 싣는다.
# 실기는 에이전트가 보낸 값만 (지어내지 않음), 순수 시뮬은 싣지 않는다.
DEMO_LINK = {'last_ssid': 'FACTORY-5G', 'wifi_signal': 'GOOD', 'agent_version': '1.4'}
S30_ROBOTS = ('K-03', 'K-05')


def demo_operator(robot):
    if robot in DIRECTOR_ROBOTS:
        return Operator(DIRECTOR, '총괄', '전 현장 · 관제실', '08:00–17:00', DIRECTOR_ROBOTS)
    return next(person for person in OPERATORS if robot in person.robots)
