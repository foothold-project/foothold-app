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


@pytest.mark.parametrize('end', ['CONFIRM', 'APP_STOP', 'REQUESTER_CANCEL'])
def test_auto_record_only_when_handover_completes(client, seeded, rt, end):  # noqa: F811
    """Codex VERIFY-ROBOTTAB-1931 · ROBOTTAB2: 결재 없이 넘김은 대기 행을 열지 않는다. 넘김 중 결재함은 비어 있고, grant 전에
    취소되면 (STOP · 요청자 거둠 · 0 확인 시간 넘김) 아무 행도 없으며, 넘김이 끝났을 때만 APPROVED (결재 없이) 한 줄."""
    from .test_a4_lease_followup import rows
    from .test_realtime import drain_audit
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        sub(boss, rid)
        assert reply(two, send(two, 'lease.request', rid))['ok']
        assert receive(ag, 'lease')['lease_id'] is None
        stop = receive(ag, 'stop')
        # 넘김 중 (STOP 확인 전): 결재함에 대기 행이 없다 (Codex VERIFY-ROBOTTAB2 · 결재 칸에는 넘어간 기록만)
        drain_audit(client, rt)
        assert rows(client) == []
        pending = client.get('/api/v1/approvals?status=PENDING', headers=app_token(client, 'admin'))
        assert pending.status_code == 200
        assert [x for x in pending.json()['items'] if x['kind'] == 'LEASE_REQUEST'] == []
        if end == 'CONFIRM':
            ag.send_json(state(4, stop_ref=stop['stop_ref']))
            assert receive(ag, 'lease')['lease_id'] is not None
            assert receive(two, 'lease.result')['result'] == 'ACCEPTED'
        else:
            if end == 'APP_STOP':
                assert reply(boss, send(boss, 'stop', rid))['ok']
                assert receive(two, 'lease.result')['result'] == 'CANCELED'
            else:  # 요청자 화면은 lease.result 를 답보다 먼저 받는다 (reply 가 지나침)
                assert reply(two, send(two, 'lease.cancel', rid))['ok']
            assert rt.arbiter.robot(str(rid)).holder is None
    drain_audit(client, rt)
    if end != 'CONFIRM':  # 넘어가지 않았으니 결재 칸에 남는 것이 없다
        assert rows(client) == []
        return
    (row,) = rows(client)
    assert row.requester_id == seeded['users']['two']
    assert row.status == 'APPROVED' and row.decided_at is not None


def test_auto_stop_confirm_timeout_closes_pending():
    """0 확인 시간 넘김 (STOP_REF_EXHAUSTED 가 아닌 평소 마감): 결재 없이 넘김의 결재 기록은 grant 에서만이라 남지 않음."""
    from .test_leases import Clock
    from apps.server.fh_server import leases
    clock = Clock()
    arb = leases.Arbiter(clock=clock)
    rid = 'r1'
    req = leases.Request('q1', leases.Actor('u2', 's2', 'c2'), None, clock() + 30, approvers=(), started=clock(), auto=True)
    begin = arb.begin(rid, req.actor, req, cause='lease_transfer')
    assert not [e for e in begin if e.body.get('op') == 'APPROVAL_DECIDED']
    arb.robot(rid).latched = False  # 잠긴 로봇은 확인 없이도 준다 (12/03 22:43) · 잠기지 않은 넘김만 취소
    clock.at += 3  # 0 확인 2 초 넘김
    ops = [e.body.get('op') for e in arb.tick() if e.target == 'audit']
    assert 'STOP_CONFIRM_FAILED' in ops and 'APPROVAL_DECIDED' not in ops
