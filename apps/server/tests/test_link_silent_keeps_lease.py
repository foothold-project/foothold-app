"""S2-1 (W6 12/01): 링크가 조용해진 동안 (소켓은 아직 열림, last_rx 3 초 넘음) 화면의 조종 입력이 O_OWN 관문
(cached_access) 에 닿아도 사람 조종권은 둔다. 링크 끊김은 사람 STOP 도 조종권 빼앗김도 아니다 (팀장 규칙).

전: field_approved 가 last_rx 로 거짓이 되면 cached_access 가 set_field_approval(None) 으로 EXPIRE
(field_approval_revoked) 를 내 lease 가 사라졌다. 다시 붙은 뒤 같은 조종권으로 중립 후 걷기가 닿지 않았다.
담당 변경 · 조종 끄기 · 승인 거둠은 지금처럼 뺏는다.
"""
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest

from apps.server.fh_server.api import APIError
from apps.server.fh_server.leases import Actor, Arbiter, Holder
from apps.server.fh_server.models import now
from apps.server.fh_server.realtime import Peer, Realtime


@pytest.fixture
def gate():
    rid, owner = str(uuid4()), uuid4()
    rt = Realtime.__new__(Realtime)
    rt.clock = lambda: 100.
    rt.field_clock = now
    rt.settings = SimpleNamespace(drive_enabled=lambda rid: True)
    rt.robot_changes, rt.deleted_robots, rt.robot_changed_at = set(), set(), {}
    rt.field_approvals, rt.field_changed_at = {rid: owner}, {}
    rt.api_error = APIError
    rt.rights = lambda peer, rid, *a, **kw: {'O_OWN', 'ROBOT_READ'}   # 바탕 538304b7 은 handover= 를 넘김
    effects = []
    rt.apply = effects.extend
    rt.put = lambda peer, body: None
    agent = Peer(SimpleNamespace(send_json=None, headers={}), auth_checked=100., last_rx=100.)
    rt.agents = {rid: agent}
    rt.arbiter = Arbiter(rt.clock)
    actor = Actor('u1', 's1', 'c1')
    rt.arbiter.robot(rid).holder = Holder(actor, 'L1', 90., 100.)
    screen = SimpleNamespace(closing=False, revoked_robots=set(), actor=actor,
                             policy=SimpleNamespace(expires_at=now() + timedelta(hours=1), rights={}, checked=100.))
    return rt, rid, owner, agent, screen, effects


def test_silent_link_refuses_cmd_but_keeps_same_lease(gate):
    rt, rid, owner, agent, screen, effects = gate
    agent.last_rx -= 3          # 링크 10 초 차단: 3 초째 화면 입력이 닿는다
    with pytest.raises(APIError) as refused:
        rt.cached_access(screen, [rid], 'O_OWN')
    assert refused.value.code == 'FIELD_APPROVAL_REQUIRED'   # 움직임은 막음
    holder = rt.arbiter.robot(rid).holder
    assert holder is not None and holder.lease_id == 'L1'  # 조종권은 둠
    assert not [e for e in effects if e.target == 'audit' and 'EXPIRE' in str(e.body)]
    # 다시 붙어 승인이 돌아오면 같은 lease 를 다시 알린다
    effects.clear()
    rt.agents[rid] = Peer(SimpleNamespace(send_json=None, headers={}), auth_checked=100., last_rx=100.)
    rt.set_field_approval(rid, owner, observed=100.5)
    assert any(e.body.get('t') == 'lease' and e.body.get('lease_id') == 'L1' for e in effects)


@pytest.mark.parametrize('reason', ['change', 'switch', 'owner'])
def test_real_revocations_still_expire(gate, reason):
    rt, rid, owner, agent, screen, effects = gate
    if reason == 'change': rt.robot_changes.add(rid)
    elif reason == 'switch': rt.settings.drive_enabled = lambda rid: False
    else: rt.field_approvals[rid] = None
    with pytest.raises(APIError):
        rt.cached_access(screen, [rid], 'O_OWN')
    assert rt.arbiter.robot(rid).holder is None
