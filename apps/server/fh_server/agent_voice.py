"""A24 로봇 이름 부르기 (11/29). 둘 다 A6 voice.py 의 read_audio · Transcriber · parse · result 를 그대로 쓴다.

- POST /api/v1/robots/{id}/voice/wake (앱 마이크, 팀장 18:15 결정): 앱이 소리 크기로 끊은 말 한 토막 →
  받아쓰기 → 「헤이 <로봇 이름>」 판정. 아니면 woke false 만 (들린 글을 돌려주지 않는다). 이름 뒤 명령이 한숨에
  붙어 있으면 /voice 와 같은 결과 (정지는 같은 STOP 길). 깨기만 했으면 앱이 대답하고 다음 한 마디는 /voice 로.
  인증 · CSRF · 권한은 /voice 와 같다 (ROBOT_STOP). 소리는 이 서버 밖으로 나가지 않는다.
- POST /api/v1/agent/voice (로봇 마이크 예비 · Go2 본체 설계): 에이전트 토큰. 서버는 로봇에 아무것도 보내지 않고
  로봇 안 Hub 가 폰과 같은 조종권 규칙으로 한다 (apps/agent/foothold_agent/voice/actor.py).
- POST /api/v1/agent/voice/command (실기 설치 길 · 11/30): 에이전트가 들은 몸 명령 하나를 그 로봇의 조종권 (USER lease)
  을 지금 쥔 화면 연결 하나에만 ScreenVoiceCommand 로 보낸다. 몸은 화면이 기존 길로 움직인다 (시뮬 /voice 와 같은 꼴).
  서버는 로봇에 보내지 않고 lease 를 만들지 않는다. 쥔 화면이 없으면 no_lease (VOICE-ONB-WEB-NOTE.md).
이름 판정은 에이전트와 같은 함수 (apps/agent/foothold_agent/voice/wake.py, 표준 라이브러리만) 를 쓴다.
"""
import os
from uuid import UUID

from fastapi import Request
from pydantic import ValidationError
from sqlalchemy import select

from apps.contracts import models as C
from .voice import PROMPT, Unavailable, parse, read_audio, result


async def transcribe(realtime, audio, api_error, prompt=None):
    try:
        return await (realtime.voice(audio) if prompt is None else realtime.voice(audio, prompt=prompt))
    except BlockingIOError:
        raise api_error(503, 'VOICE_BUSY', '앞선 말을 알아듣는 중입니다. 잠시 뒤 다시 말해 주세요.')
    except Unavailable:
        raise api_error(503, 'VOICE_UNAVAILABLE', '이 서버에 음성 인식 모델이 없습니다.')
    except ValueError:
        raise api_error(400, 'VOICE_AUDIO_INVALID', '녹음을 읽지 못했습니다. 10 초 안으로 다시 말해 주세요.')


def names(realtime, robot_id):
    """부를 이름: 로봇 이름 (DB) + 서버 설정 FH_VOICE_WAKE_NAMES (쉼표, 모든 로봇 공통 별명)."""
    from .models import Robot
    with realtime.factory() as db:
        name = db.scalar(select(Robot.name).where(Robot.id == robot_id))
    extra = [n.strip() for n in os.environ.get('FH_VOICE_WAKE_NAMES', '').split(',') if n.strip()]
    return [n for n in [name, *extra] if n]


def agent_prompt(called):
    """로봇 마이크 받아쓰기 안내 글: 부를 이름 + 낱말표 (/voice/wake 와 같은 꼴)."""
    return ' '.join('헤이 ' + n + '.' for n in called) + ' ' + PROMPT


def agent_result(transcript, called):
    """「헤이 <이름> 앞으로 가」 한숨: 이름을 뺀 뒤 명령을 고른다 (이름에 명령 낱말이 있어도 · Codex 7 차 P2)."""
    from apps.agent.foothold_agent.voice.wake import match
    hit = match(transcript, called)
    return result(transcript, parse(hit[1] if hit is not None else transcript))


def install(app, realtime, api_error, stop_records):
    from apps.agent.foothold_agent.voice.wake import match, stop_phrase

    @app.post('/api/v1/robots/{robot_id}/voice/wake')
    async def voice_wake(robot_id: UUID, request: Request):
        if realtime.owner_connection is None:
            raise api_error(503, 'SERVER_BUSY', '실시간 중재기 연결을 확인하세요.')
        await realtime.stop_actor(request.headers, request.cookies, robot_id)
        audio = await read_audio(request, api_error)
        called = names(realtime, robot_id)
        # 받아쓰기에 이름을 미리 알려 준다 (A6 낱말 앞에): 「에이프톨드」 가 아니라 「헤이 풋홀드」 로 적게.
        transcript = await transcribe(realtime, audio, api_error, prompt=' '.join('헤이 ' + n + '.' for n in called) + ' ' + PROMPT)
        # 정지 말은 이름 없이도, 이름 비교보다 먼저 (정지 우선 · mai 11/29 20:19). 다른 명령은 이름이 있어야
        hit = (None, transcript) if stop_phrase(transcript) else match(transcript, called)
        if hit is None:
            return C.VoiceWake(woke=False).model_dump(mode='json')
        if len(hit[1]) < 2:
            return C.VoiceWake(woke=True).model_dump(mode='json')
        command = parse(hit[1])  # 이름은 빼고 (로봇 이름에 명령 낱말이 들어 있어도 움직이지 않게)
        delivered = None
        if command == 'stop':
            actor, epoch = await realtime.stop_actor(request.headers, request.cookies, robot_id)
            records, reservations, delivered = stop_records(robot_id, actor, epoch)
            if reservations is not None:
                for reservation in reservations:
                    realtime.audit.commit(reservation)
            else:
                realtime.apply(records)
        return C.VoiceWake(woke=True, result=result(transcript, command, delivered)).model_dump(mode='json')

    @app.post('/api/v1/agent/voice')
    async def agent_voice(request: Request):
        robot_id = realtime.agent_identity(request.headers)  # 401 · 403 · 503 (끊은 로봇) 은 여기서
        audio = await read_audio(request, api_error)
        called = names(realtime, UUID(robot_id))
        from urllib.parse import unquote
        sent = [n.strip()[:32] for n in unquote(request.headers.get('x-fh-voice-names', '')).split(',') if n.strip()][:8]
        called += [n for n in sent if n not in called]  # 로봇이 깨움에 쓰는 이름도 (Codex 8 차 P2)
        # 로봇 마이크 (A25): 깨움 판정도 이 글로 하므로 이름을 미리 알려 준다 (/voice/wake 와 같은 안내).
        transcript = await transcribe(realtime, audio, api_error, prompt=agent_prompt(called))
        return agent_result(transcript, called).model_dump(mode='json')

    @app.post('/api/v1/agent/voice/command')
    async def agent_voice_command(request: Request):
        robot_id = realtime.agent_identity(request.headers)
        raw = await request.body()
        if len(raw) > COMMAND_BYTES:
            raise api_error(413, 'VOICE_COMMAND_INVALID', '음성 명령이 너무 깁니다.')
        try:
            msg = C.AgentVoiceCommand.model_validate_json(raw)
        except ValidationError:
            raise api_error(400, 'VOICE_COMMAND_INVALID', '알 수 없는 음성 명령입니다.')
        return forward(realtime, robot_id, msg).model_dump(mode='json')


COMMAND_BYTES = 2048


def forward(realtime, robot_id, msg):
    """그 로봇의 USER lease 를 지금 쥔 화면 연결 하나에만. 보낼 때 (send_body · notice_allowed) 그 연결이 아직 그 lease 를
    쥐었는지 다시 본다: 그 사이 반납 · 회수되면 보내지 않는다."""
    r = realtime.arbiter.robots.get(str(robot_id))
    holder = r.holder if r else None
    actor = holder.actor if holder is not None and holder.holder_type == 'USER' else None
    peer = realtime.screens.get(actor.connection) if actor is not None else None
    if peer is None or peer.closing or peer.actor != actor or not holder.lease_id:
        return C.AgentVoiceCommandResult(delivered=False, reason='no_lease')
    body = C.ScreenVoiceCommand(robot=UUID(str(robot_id)), lease_id=str(holder.lease_id),
                                result=result(msg.transcript, msg.command)).model_dump(mode='json')
    delivered = realtime.put(peer, {'_notice': body, '_lease': str(holder.lease_id)})
    return C.AgentVoiceCommandResult(delivered=delivered, reason=None if delivered else 'no_lease')

