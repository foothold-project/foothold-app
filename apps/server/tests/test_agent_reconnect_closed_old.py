"""12/06 가상 16 대 (final7): 에이전트가 다시 붙을 때 서버가 옛 소켓을 close(1012) 하는데, 옛 소켓이 이미 닫혔으면 그 예외가
agent_ws 의 일반 except 로 가 새 연결까지 1013 으로 닫았다 (가상 1 시간 끊김 80 번). 옛 소켓 닫기가 실패해도 새 연결은 산다."""

from .test_realtime import agent, rt, receive, state  # noqa: F401
from .test_restart_quiet_disconnect import report


def test_reconnect_survives_old_socket_close_failure(client, seeded, rt):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as old:
        report(old)
        stale = rt.agents[rid]

        async def already_closed(code=1000, reason=None):
            raise RuntimeError('Cannot call "send" once a close message has been sent.')
        stale.socket.close = already_closed
        with agent(client, seeded) as new:   # 고치기 전: 새 연결이 lease 대신 1013 으로 끊김
            report(new)
            assert rt.agents[rid] is not stale
