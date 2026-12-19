"""등록된 실기 로봇의 「QR 읽기 켜기」 (12/04 16:31 팀장): Wi-Fi 를 바꿀 때 폰 QR (wifi_only) 을 앞 카메라로 읽게 한다.

POST /api/v1/robots/{id}/qr-read {"on": true|false}: 붙어 있는 실기 에이전트에 t='qr.read' (on, seconds) 를 보낸다.
에이전트는 그동안 1 분마다 「QR 코드를 보여 주세요」 를 말하며 앞 카메라로 QR 을 기다리고, 시간이 지나거나 off 면 끈다.
등록된 로봇은 wifi_only QR 만 받는다 (에이전트 setup.pairing.setup_with_qr). 몸 명령 · 조종권과 무관하다.
켜 둔 때는 서버 메모리에만 (rt.qr_read[rid] = 끝 시각). 옛 에이전트는 모르는 t 를 버린다.
"""
from uuid import UUID

from pydantic import BaseModel, ConfigDict, StrictBool

QR_READ_S = 300


class QrReadSet(BaseModel):
    model_config = ConfigDict(extra='forbid')
    on: StrictBool


def install(app, DB, Identity, fail, authorize, find_robot):
    rt = app.state.realtime
    until = rt.__dict__.setdefault('qr_read', {})
    path = '/api/v1/robots/{robot_id}/qr-read'

    def state(rid):
        left = until.get(rid, 0) - rt.clock()
        return {'on': left > 0, 'seconds_left': max(0, round(left))}

    def robot(db, user, robot_id, permission):
        row = find_robot(db, user, robot_id)
        authorize(user, permission, row)
        simulation = row.simulation
        db.rollback()  # find_robot 이 잡은 줄을 놓는다 (읽기만)
        if simulation:
            fail(409, 'QR_READ_REAL_ONLY', 'QR 읽기는 실기 로봇에만 씁니다.')

    @app.get(path)
    def qr_read_state(robot_id: UUID, auth: Identity, db: DB):
        robot(db, auth[0], robot_id, 'ROBOT_SUMMARY')
        return state(str(robot_id))

    @app.post(path)
    def qr_read(robot_id: UUID, body: QrReadSet, auth: Identity, db: DB):
        robot(db, auth[0], robot_id, 'ROBOT_WRITE')
        rid = str(robot_id)
        peer = rt.agents.get(rid)
        if peer is None or peer.simulation:
            fail(409, 'ROBOT_OFFLINE', '로봇 에이전트가 서버에 붙어 있지 않습니다.')
        frame = {'t': 'qr.read', 'on': body.on, 'seconds': QR_READ_S if body.on else 0}
        if not rt.put(peer, frame):
            fail(409, 'ROBOT_OFFLINE', '로봇 에이전트에 보내지 못했습니다. 잠시 뒤 다시 누르세요.')
        if body.on:
            until[rid] = rt.clock() + QR_READ_S
        else:
            until.pop(rid, None)
        return state(rid)
