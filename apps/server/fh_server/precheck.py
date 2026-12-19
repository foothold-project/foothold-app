"""실행 전 점검 SF-12 (02 F-MS-06 · 05 §6.5 POST /runs/precheck). 실기만, 시뮬은 생략 (ADR-003 §11).

읽기 전용이다: DB 에 쓰지 않고 로봇에 아무것도 보내지 않는다 (폰 「나중에」 건너뜀 기록 precheck_skip 만 사건 한 줄을 쓴다). 판정 항목은 배터리 · 위치 확신도 ·
지도 판 · 장치 넷이다 (배정 · 조종권 · 정지 잠금 · 현장 승인은 run.start 의 기존 관문이 본다).
"""
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import select

from apps.contracts import models as C
from .event_messages import render
from .models import Assignment, Event, Floor, Organization, Robot, ScenarioVersion

# 기준 값의 출처 (팀장 결정 대기, 11/29):
# - 배터리: 조직 설정 OrgSettings.run_min_battery_pct (기본 30, 명세 02 F-MS-06 «기본 30 %, 조직 설정»).
# - 위치 확신도: 조직 설정 · 명세 어디에도 값이 없다 (02 F-MS-06 «위치 확신도 기준 이상» 뿐).
#   아래 0.5 는 출처 없는 임시 상수이며 «팀장 결정 대기 값» 이다. 정해지면 조직 설정으로 옮긴다.
LOCALIZATION_MIN_CONFIDENCE = 0.5

NAMES = {'BATTERY': '배터리', 'LOCALIZATION': '위치 확신도', 'MAP_VERSION': '지도 판', 'DEVICES': '장치'}


def agent_snapshot(state):
    """이벤트 루프에서 잰 값만 떼어 낸다 (DB 읽기 스레드로 넘길 사본)."""
    return {key: state.get(key) for key in ('battery', 'location', 'devices')}


def _item(key, ok, measured, threshold, message):
    return C.RunPrecheckItem(key=key, name=NAMES[key], ok=ok, measured=measured, threshold=threshold, message=message)


def evaluate(settings, state, scenario_maps, approved_maps, required_devices):
    """state 가 None 이면 에이전트가 연결되어 있지 않다 (잰 값 모두 null · 실패)."""
    state = state or {}
    items = []
    soc = (state.get('battery') or {}).get('soc')
    floor = settings.run_min_battery_pct
    items.append(_item('BATTERY', soc is not None and soc >= floor, soc, floor,
        '배터리 값을 받지 못했습니다.' if soc is None else f'배터리 {soc:g}% (기준 {floor}% 이상)'))
    confidence = (state.get('location') or {}).get('confidence')
    items.append(_item('LOCALIZATION', confidence is not None and confidence >= LOCALIZATION_MIN_CONFIDENCE,
        confidence, LOCALIZATION_MIN_CONFIDENCE, '위치 확신도를 받지 못했습니다. 위치를 다시 맞추세요.'
        if confidence is None else f'위치 확신도 {confidence:g} (기준 {LOCALIZATION_MIN_CONFIDENCE:g} 이상)'))
    same = bool(scenario_maps) and sorted(scenario_maps) == sorted(approved_maps)
    items.append(_item('MAP_VERSION', same, list(scenario_maps), list(approved_maps),
        '시나리오 지도 판이 지금 승인 판과 같습니다.' if same else '지도가 바뀌었습니다. 시나리오를 확인하세요.'))
    devices = state.get('devices')
    required = sorted(set(required_devices))
    if devices is None:
        items.append(_item('DEVICES', False, None, required, '로봇이 연결되어 있지 않아 장치를 확인할 수 없습니다.'))
    else:
        connected = sorted({d.get('kind') for d in devices if d.get('state') == 'OK'})
        missing = [kind for kind in required if kind not in connected]
        items.append(_item('DEVICES', not missing, connected, required,
            '필요한 장치가 모두 연결되어 있습니다.' if not missing else '연결되지 않은 장치: ' + ', '.join(missing)))
    return items


def approved_versions(db, org_id, version):
    """시나리오 판이 쓰는 층마다 지금 승인 판 (보관된 층 · 승인 판 없는 층은 빠진다)."""
    floors = db.scalars(select(Floor).where(Floor.org_id == org_id, Floor.id.in_(version.floor_ids)))
    return sorted(str(f.approved_version_id) for f in floors
                  if f.archived_at is None and f.approved_version_id is not None)


def judge(db, org_id, version, state, settings):
    items = evaluate(settings, state, sorted(str(v) for v in version.map_version_ids),
                     approved_versions(db, org_id, version), version.required_devices or [])
    return C.RunPrecheckResult(ok=all(i.ok for i in items), simulation=False, items=items)


def run_precheck(factory, org_id, assignment_id, state):
    """실기 run.start 마지막 관문에서 점검 결과와 그때 읽은 조직 설정을 함께 쓴다."""
    with factory() as db:
        row = db.scalar(select(Assignment).where(Assignment.org_id == org_id, Assignment.id == assignment_id))
        version = row and row.scenario_version_id and db.scalar(select(ScenarioVersion).where(
            ScenarioVersion.org_id == org_id, ScenarioVersion.id == row.scenario_version_id))
        settings = C.OrgSettings.from_stored(db.get(Organization, org_id).settings)
        return (judge(db, org_id, version, state, settings) if version else None, settings)


class PrecheckSkip(BaseModel):
    blocked: str = Field(min_length=1, max_length=40)  # 막힌 단계 이름 (폰 「출발 전 점검」 첫 막힘)


def install(app, DB, Identity, fail):
    @app.post('/api/v1/robots/{robot_id}/precheck/skip', status_code=204)
    def precheck_skip(robot_id: UUID, body: PrecheckSkip, auth: Identity, db: DB):
        """폰 출발 전 점검 「나중에」 (P7 · 06:18 승인): 막힌 단계를 건너뛴 사실을 사건으로 남긴다. 로봇 명령 없음."""
        user = auth[0]
        robot = db.scalar(select(Robot).where(Robot.org_id == user.org_id, Robot.id == robot_id,
                                              Robot.archived_at.is_(None)))
        if robot is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        db.add(render(db, Event(org_id=user.org_id, user_id=user.id, robot_id=robot.id, category='RUN',
                                code='PRECHECK_SKIPPED', severity='WARN', data={'reason': body.blocked})))

    @app.post('/api/v1/runs/precheck', response_model=C.RunPrecheckResult)
    def precheck(body: C.RunPrecheckRequest, auth: Identity, db: DB):
        user = auth[0]
        row = db.scalar(select(Assignment).where(Assignment.org_id == user.org_id, Assignment.id == body.assignment_id))
        version = row and row.scenario_version_id and db.scalar(select(ScenarioVersion).where(
            ScenarioVersion.org_id == user.org_id, ScenarioVersion.id == row.scenario_version_id))
        if not version:
            fail(404, 'NOT_FOUND', '배정을 찾을 수 없습니다.')
        robot = db.scalar(select(Robot).where(Robot.org_id == user.org_id, Robot.id == row.robot_id))
        if robot is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        if user.role != 'ORG_ADMIN' and robot.owner_user_id != user.id:
            fail(403, 'FORBIDDEN', '담당 로봇의 배정만 점검할 수 있습니다.')
        if robot.simulation is True:
            return C.RunPrecheckResult(ok=True, simulation=True, items=[])  # 시뮬은 SF-12 생략
        peer = app.state.realtime.agents.get(str(robot.id))
        state = agent_snapshot(peer.state) if peer is not None and not peer.closing else None
        settings = C.OrgSettings.from_stored(db.get(Organization, user.org_id).settings)
        return judge(db, user.org_id, version, state, settings)
