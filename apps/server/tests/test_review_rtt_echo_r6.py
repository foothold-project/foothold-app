"""Codex 12/04 6차: 에이전트 ping 답의 probe 를 서버가 바로 rtt.echo 로 되돌린다 (에이전트 왕복 측정)."""
from pydantic import TypeAdapter

from apps.contracts import models as C
from .test_realtime import agent, receive_open
from .test_server_drive import trial


def test_agent_ping_probe_is_echoed_and_plain_ping_is_not(trial, seeded):
    with agent(trial, seeded) as ag:
        ping = receive_open(ag, 'ping')
        assert ping['t_server']
        ag.send_json({'t': 'ping', 'ping_id': ping['ping_id'], 'probe': 41})
        echo = receive_open(ag, 'rtt.echo')
        assert echo == {'t': 'rtt.echo', 'probe': 41}
        assert isinstance(TypeAdapter(C.ServerAgentMessage).validate_python(echo), C.AgentRttEcho)
        # 옛 에이전트 (probe 없음) 에는 아무것도 되돌리지 않는다: 다음 ping 전까지 rtt.echo 가 오지 않음
        ping = receive_open(ag, 'ping')
        ag.send_json({'t': 'ping', 'ping_id': ping['ping_id']})
        ag.send_json({'t': 'ping', 'probe': 42})
        assert receive_open(ag, 'rtt.echo')['probe'] == 42
