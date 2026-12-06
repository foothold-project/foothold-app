"""X1 (팀장 12/06 18:47 다시 못박음): 남의 로봇 조종권 요청은 총괄 승인 없이 바로 넘어간다. 넘김은 늘 하던 안전 넘김
(STOP 확인 · 0 확인) 그대로, 결재 칸 (approvals) 에는 넘어간 기록 한 줄 (APPROVED · 결재 없이) 만 남는다. 담당 바꾸기 (PERMANENT) 는 결재 그대로."""
import pytest

from .test_lease_owner_rule import sub
from .test_realtime import agent, app_token, receive, reply, rt, screen, send, state  # noqa: F401


pytestmark = pytest.mark.direct


def test_wire_request_grants_without_approval(client, seeded, rt):  # noqa: F811
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        sub(boss, rid)
        assert reply(two, send(two, 'lease.request', rid))['ok']
        # 총괄에게 묻지 않고 바로 안전 넘김: lease null · STOP → 0 확인 뒤 요청자 조종권
        assert receive(ag, 'lease')['lease_id'] is None
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        lease = receive(ag, 'lease')['lease_id']
        assert lease is not None
        assert receive(two, 'lease.result')['result'] == 'ACCEPTED'
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['two'])
        assert reply(two, send(two, 'cmd', rid, lease_id=lease, seq=0, axes=[0.2, 0, 0]))['ok']
