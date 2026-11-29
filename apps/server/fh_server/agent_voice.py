"""A24 로봇 이름 부르기 (11/29). 둘 다 A6 voice.py 의 read_audio · Transcriber · parse · result 를 그대로 쓴다.

- POST /api/v1/robots/{id}/voice/wake (앱 마이크, 팀장 18:15 결정): 앱이 소리 크기로 끊은 말 한 토막 →
  받아쓰기 → 「헤이 <로봇 이름>」 판정. 아니면 woke false 만 (들린 글을 돌려주지 않는다). 이름 뒤 명령이 한숨에
  붙어 있으면 /voice 와 같은 결과 (정지는 같은 STOP 길). 깨기만 했으면 앱이 대답하고 다음 한 마디는 /voice 로.
  인증 · CSRF · 권한은 /voice 와 같다 (ROBOT_STOP). 소리는 이 서버 밖으로 나가지 않는다.
- POST /api/v1/agent/voice (로봇 마이크 예비 · Go2 본체 설계): 에이전트 토큰. 서버는 로봇에 아무것도 보내지 않고
  로봇 안 Hub 가 폰과 같은 조종권 규칙으로 한다 (apps/agent/foothold_agent/voice/actor.py).
이름 판정은 에이전트와 같은 함수 (apps/agent/foothold_agent/voice/wake.py, 표준 라이브러리만) 를 쓴다.
"""
import os
import re
from uuid import UUID

from fastapi import Request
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


def install(app, realtime, api_error, stop_records):
    from apps.agent.foothold_agent.voice.wake import HEY, match, stop_after_a_name, stop_phrase, stop_said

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
        # 따로 끊어 말한 정지 (「정지. 뒤로 가」) 도 이름 없이 정지 (로봇 마이크 길과 같은 stop_said · Codex 35 차 P1)
        hit = (None, transcript) if stop_said(transcript, called) else match(transcript, called)
        if hit is None:
            return C.VoiceWake(woke=False).model_dump(mode='json')
        if len(hit[1]) < 2 and not stop_said(transcript, called):
            return C.VoiceWake(woke=True).model_dump(mode='json')
        command = parse(hit[1])  # 이름은 빼고 (로봇 이름에 명령 낱말이 들어 있어도 움직이지 않게)
        if command != 'stop' and stop_said(transcript, called):
            command = 'stop'  # 별명이 겹쳐 긴 별명이 정지를 먹어도 정지 (/agent/voice 와 같은 판정 · Codex 29 차 P1)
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
        transcript = await transcribe(realtime, audio, api_error, prompt=' '.join('헤이 ' + n + '.' for n in called) + ' ' + PROMPT)
        # 「헤이 <이름> 앞으로 가」 한숨: 이름을 뺀 뒤 명령을 고른다 (이름에 명령 낱말이 있어도 · Codex 7 차 P2).
        # 「헤이」 없이 이름으로 시작하면 (「풋홀드 앞으로」) 통째로는 명령이 아니고 뺀 나머지가 명령일 때만 뺀다: 깨운 뒤 따로 한
        # 「전진」 은 별명이 「전진」 이어도 그대로 전진 (Codex 9 차 P2 · 10 차 P2).
        lead = re.sub(r'[\s\W_]+', '', transcript.lower())
        # 로봇이 아는 말의 자리 (X-FH-Voice-Followup): 1 깨운 뒤 따로 한 말 → 이름을 빼지 않음 · 0 한숨 말 → 이름을 뺌 (Codex 15 차 P2).
        followup = request.headers.get('x-fh-voice-followup')
        strip_names = sent or called  # 로봇이 이름을 알려 오면 그 이름으로만 뺀다 (로봇과 같은 판정 · Codex 21 차 P2)
        try:  # 로봇의 깨움 문턱으로 (Codex 22 차 P2) · 0.5 ~ 0.95 밖이면 기본
            threshold = float(request.headers.get('x-fh-voice-threshold', '0.75'))
            threshold = threshold if 0.5 <= threshold <= 0.95 else 0.75
        except ValueError:
            threshold = 0.75
        hit = match(transcript, strip_names, threshold)
        if followup == '1':
            # 깨운 뒤 따로 한 말: 이름을 빼지 않음. 「헤이 <이름> …」 으로 다시 부르면 (받아쓰기가 「비이 풋홀드」 로 적어도) 뺀다 (Codex 16 · 18 차 P2)
            hit = match(transcript, strip_names, threshold, greeted=True)
            bare = match(transcript, strip_names, threshold) if hit is None else None
            if bare is not None and parse(transcript) == 'stop' and parse(bare[1]) != 'stop':
                hit = bare  # 「정지봇 앞으로 가」: 이름 안의 「정지」 로 서지 않게 로봇과 같이 이름을 뺌 (Codex 23 차 P2)
        elif followup != '0' and hit is not None and not lead.startswith(HEY) and (parse(hit[1]) is None or parse(transcript) is not None):
            hit = None  # 모름 · 「헤이」 없음: 통째로 명령이면 그대로 (별명 「왼쪽으로」 + 「왼쪽으로 돌아」 는 왼쪽 · Codex 11 차 P2)
        command = parse(hit[1] if hit is not None else transcript)
        if command != 'stop' and (stop_said(transcript, strip_names, threshold) if hit is not None
                                  else any(stop_phrase(p) for p in re.split(r'[.!?,。\n]+', transcript) if p.strip())):
            command = 'stop'  # 별명이 겹쳐 긴 별명이 정지를 먹어도 정지 (로봇과 같은 판정 · Codex 28 차 P1)
        return result(transcript, command).model_dump(mode='json')
