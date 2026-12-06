"""관제 1 쪽 근무 6 자리 역할 배정 (팀장 12/04 「메인 8 칸 = 근무조 (Go2 X 포함) 중 충전 1 · 점검 1 · 지형 시뮬 1 · 나머지 임무」,
12/04 00:48 「배터리 낮으면 대기조가 임무를 이어 받음」, 12/05 「충전 칸은 실제 배터리 충전하는 시간처럼」).

shift8-1204 가지는 로봇마다 자리 칸 (순찰 · 충전 · 점검) 을 미리 붙이고 사건 때 칸을 옮겼다 (take_seat · duty_autofill).
하루치 실측에서 정확한 4 · 1 · 1 이 65.8 % · 38.2 % 로 미달이었다 (REPORT.md 2 차 「칸 옮기기 구조로는 보장 어렵다」).
여기서는 그 보고의 제안대로 칸을 옮기지 않는다. 틱마다 조 로봇 모두의 지금 일 (순찰 · 충전 · 점검 · 일 없음) 을 보고

  1. 일 만들기 (needs): 함대 전체에 순찰이 4 대 · 점검이 1 대 · 충전이 1 대 이상 있게 일 없는 로봇에 일을 연다.
  2. 자리 나누기 (seats): 그 일을 하는 로봇 가운데 6 대를 근무조 (ON_DUTY), 나머지를 대기조 (STANDBY) 로 둔다.
     조 바꿈은 take_seat 의 shift_group 맞바꿈과 같은 뜻 (내준 쪽 STANDBY · 받은 쪽 ON_DUTY) 이고, 칸은 옮기지 않는다.

고르는 차례는 「지금 근무조 먼저 (자리 흔들지 않기) → 지금 시간대 조 (주간 DAY · 야간 NIGHT) → 배터리」. 그래서 07:00 · 19:00
교대 (shift.rotate) 는 그대로 돌고, 그 뒤에는 새 조 로봇이 일을 맡는 대로 자리를 넘겨받는다. 대상은 쓸 수 있는 조 시뮬
로봇뿐: 사람이 조종권을 쥔 로봇 · 실기 · shift_crew 없는 로봇 (지형 코스 K-10) 은 부른 쪽이 넣지 않는다 (빼앗지 않음).
순수 함수라 서버 틱 (shift.py) 과 하루 모의 (tools/mission_seed/duty_day_sim.py) 가 같은 것을 부른다."""
from dataclasses import dataclass

SEATS = {'run': 4, 'charge': 1, 'maint': 1}   # 근무 6 자리 (Go2 X · 무너진 집 시뮬은 근무조 고정 자리 밖 · 대기조 Go2-8585 · 지형 K-10 도 밖, 12/05 18:11)
DUTY_SEATS = sum(SEATS.values())
READY_PCT = 80.0       # 순찰을 새로 시작하는 배터리 (순찰 80 분 ≈ 55 % 걷기 · shift.READY_PCT 와 같음)
INSPECT_MIN_PCT = 40.0  # 점검 60 분 (서 있음 16.4 %/h) 뒤에도 순찰 시작 기준 (30 %) 위
FULL_PCT = 95.0        # 충전 칸 끝 (scheduler.CHARGE_FULL)
RUN_MIN_PCT = 30.0     # 순찰 자리 로봇이 다음 묶음을 이어 가는 배터리 (조직 run_min_battery_pct 기본)


@dataclass(frozen=True)
class Bot:
    id: str
    name: str
    group: str        # 'ON_DUTY' | 'STANDBY'
    role: str         # 'run' | 'charge' | 'maint' | 'idle' | 'down' (넘어짐 · 쉬는 칸 · 끊김 · 돌아가는 중)
    soc: float
    crew_on: bool     # 지금 시간대 조 (주간 DAY · 야간 NIGHT)
    left: float = 0.0  # 순찰 · 점검 칸이 끝나기까지 분 (0 = 모름 · 칸 없음)
    photo: bool = True  # 사진 단계 순찰을 할 수 있음 (카메라 OK · 실행 검사 photo.rgb). 거짓이면 새 순찰만 받지 않는다


RELIEVE_PCT = 70.0  # 충전 자리가 비면 이 아래 순찰 로봇을 먼저 쉬게 한다 (찬 대기조가 이어 받음)


def needs(bots, tick=0.5):
    """열 일: [(id, kind)]. kind = 'run' (순찰 칸 · 이어 가는 순찰은 지금 칸 끝에서 바로) · 'maint' (점검 60 분) ·
    'charge' (충전 칸) · 'relieve' (순찰 중인 로봇을 대신 맡기로 내리고 충전, 받는 로봇은 같은 목록의 'run').
    tick 분 안에 끝나는 칸은 끝난 것으로 센다: 다음 칸을 그 끝에 미리 잡아 틱 사이 빈 칸이 없게 (하루 모의 「점검 0」 매 정시)."""
    ending = {b.id for b in bots if b.role in ('run', 'maint') and 0 < b.left <= tick}
    count = {k: sum(b.role == k and b.id not in ending for b in bots) for k in SEATS}
    idle = [b for b in bots if b.role == 'idle']
    out, used = [], set()

    def take(pick, kind):
        used.add(pick.id)
        out.append((pick.id, kind))
        if kind in count:
            count[kind] += 1

    # 순찰 자리 로봇은 배터리 낮음 (대신 맡기) 까지 순찰을 이어 간다 (12/04 00:48 「배터리 낮으면 대기조가 임무를 이어 받음」).
    # 묶음이 끝날 때마다 바꾸면 네 대가 한꺼번에 충전 → 충전 칸이 비는 때가 길다 (하루 모의 75 %): 이어 가면 내려오는 때가 흩어진다
    go = [b for b in bots if (b.role == 'idle' or (b.role == 'run' and b.id in ending)) and b.photo and (
        b.soc >= READY_PCT or (b.group == 'ON_DUTY' and b.soc >= RUN_MIN_PCT))]
    for b in sorted(go, key=lambda b: (b.role != 'run', b.group != 'ON_DUTY', not b.crew_on, -b.soc, b.name)):
        if count['run'] >= SEATS['run']:
            break
        take(b, 'run')
    if count['maint'] < SEATS['maint']:
        # 점검은 순찰에 덜 쓸모 있는 로봇 (낮은 배터리 먼저, 기준 위) 에게: 찬 로봇은 다음 순찰 몫으로 남긴다
        for b in sorted((b for b in idle if b.id not in used and b.soc >= INSPECT_MIN_PCT),
                        key=lambda b: (not b.crew_on, b.soc, b.name)):
            take(b, 'maint')
            break
    # 순찰 기준 아래로 서 있는 로봇은 다 충전 (대기조 예비가 늘 차 있게: 순찰 4 대 × 41 %/h > 충전기 하나 80 %/h)
    for b in sorted((b for b in idle if b.id not in used and b.soc < READY_PCT), key=lambda b: (b.soc, b.name)):
        take(b, 'charge')
    if count['charge'] == 0:
        # 충전 자리가 빔 (순찰 넷이 함께 시작해 함께 내려오는 사이): 가장 낮은 순찰 로봇을 찬 대기조와 바꿔 충전시킨다.
        # 내려오는 때가 흩어져 다음부터는 저절로 한 대 이상 충전 중이다
        fresh = sorted((b for b in idle if b.id not in used and b.photo and b.soc >= READY_PCT), key=lambda b: (not b.crew_on, -b.soc, b.name))
        tired = sorted((b for b in bots if b.role == 'run' and b.id not in ending and b.soc < RELIEVE_PCT),
                       key=lambda b: (b.soc, b.name))
        if fresh and tired:
            take(tired[0], 'relieve')
            take(fresh[0], 'run')
            count['charge'] += 1
    if count['charge'] == 0:   # 바꿀 순찰 로봇도 없으면 덜 찬 로봇 하나를 채운다
        low = sorted((b for b in idle if b.id not in used and b.soc < FULL_PCT), key=lambda b: (b.soc, b.name))
        if low:
            take(low[0], 'charge')
    return out


def seats(bots):
    """근무조로 둘 로봇 id 집합 (DUTY_SEATS 대). 역할마다 SEATS 만큼, 모자란 자리는 일 없는 · 남는 로봇으로 채운다."""
    def rank(b):
        return (b.group != 'ON_DUTY', not b.crew_on, b.role == 'down', b.name)

    duty = []
    for kind, n in SEATS.items():
        duty += sorted((b for b in bots if b.role == kind), key=rank)[:n]
    if len(duty) < DUTY_SEATS:   # 그 일을 하는 로봇이 함대에 모자람: 6 대는 지키고 구성 깨짐은 measure 가 센다
        rest = sorted((b for b in bots if b not in duty), key=lambda b: (b.role != 'idle', *rank(b)))
        duty += rest[:DUTY_SEATS - len(duty)]
    return {b.id for b in duty}


def regroup(bots):
    """조를 바꿀 로봇: [(id, 'ON_DUTY' | 'STANDBY')]. 바뀌는 것만."""
    on = seats(bots)
    return [(b.id, 'ON_DUTY' if b.id in on else 'STANDBY') for b in bots
            if (b.id in on) != (b.group == 'ON_DUTY')]


def measure(bots):
    """근무조 6 자리가 순찰 4 · 충전 1 · 점검 1 인가, 아니면 깨진 까닭 (부족한 역할 이름들)."""
    duty = [b for b in bots if b.group == 'ON_DUTY']
    got = {k: sum(b.role == k for b in duty) for k in SEATS}
    if len(duty) == DUTY_SEATS and got == SEATS:
        return True, ''
    short = [f'{k} {got[k]}/{n}' for k, n in SEATS.items() if got[k] != n]
    return False, ' · '.join(short) or f'근무 {len(duty)}/{DUTY_SEATS}'
