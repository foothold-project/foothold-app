"""로봇 마이크 음성 (A24 · 11/29): 에이전트가 깨우기 말 뒤 한 마디를 올린다 → A6 과 같은 받아쓰기 · 낱말표.

인증은 에이전트 토큰 (agent_auth, /api/v1/agent/scenarios 와 같음). 서버는 로봇에 아무것도 보내지 않는다:
정지 · 움직임은 로봇 안 Hub 가 폰과 같은 조종권 규칙으로 한다 (apps/agent/foothold_agent/voice/actor.py).
"""
from fastapi import Request

from .voice import Unavailable, parse, read_audio, result


def install(app, realtime, api_error):
    @app.post('/api/v1/agent/voice')
    async def agent_voice(request: Request):
        realtime.agent_identity(request.headers)  # 401 · 403 · 503 (끊은 로봇) 은 여기서
        audio = await read_audio(request, api_error)
        try:
            transcript = await realtime.voice(audio)
        except BlockingIOError:
            raise api_error(503, 'VOICE_BUSY', '앞선 말을 알아듣는 중입니다. 잠시 뒤 다시 말해 주세요.')
        except Unavailable:
            raise api_error(503, 'VOICE_UNAVAILABLE', '이 서버에 음성 인식 모델이 없습니다.')
        except ValueError:
            raise api_error(400, 'VOICE_AUDIO_INVALID', '녹음을 읽지 못했습니다. 10 초 안으로 다시 말해 주세요.')
        return result(transcript, parse(transcript)).model_dump(mode='json')
