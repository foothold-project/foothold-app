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
import asyncio
import logging
import math
import os
from types import SimpleNamespace
from uuid import UUID, uuid4

from fastapi import Request
from pydantic import ValidationError
from sqlalchemy import select

from apps.contracts import models as C
from .voice import PROMPT, Unavailable, parse, parse_amount, parse_goto, read_audio, result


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
    said = hit[1] if hit is not None else transcript
    command, distance, angle = parse_amount(said)
    target = parse_goto(said) if command is None else None   # 「가방으로 가」 (detect-2216)
    if target is not None:
        return result(transcript, 'go_to', target=target)
    return result(transcript, command, distance_m=distance, angle_deg=angle)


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

    def robot_wake(rid):
        peer = realtime.agents.get(rid)
        available = peer is not None and not peer.closing and not peer.simulation
        return C.RobotWake(enabled=realtime.robot_wake.get(rid, False), available=available).model_dump(mode='json')

    @app.get('/api/v1/robots/{robot_id}/voice/robot-wake')
    def robot_wake_get(robot_id: UUID, request: Request):
        # 로봇 마이크 깨움 듣기 (팀장 12/07 13:07 · 발표 중엔 앱 음성 단추, 깨움 말은 음성 시연에서만).
        # 조회는 쓰기가 아니라 CSRF 를 보지 않는 읽기 확인 (Codex 12/07 f53d 막음 1: 웹 GET 이 X-FH-CSRF 가 없어 403).
        # 볼 수 있는 사람은 바꿀 수 있는 사람과 같다 (ROBOT_STOP). 바꾸기 PUT 은 그대로 stop_actor (웹은 CSRF 필요)
        actor = realtime.identity(request.headers, request.cookies, None)
        realtime.access(actor, [str(robot_id)], 'ROBOT_STOP')
        return robot_wake(str(robot_id))

    @app.put('/api/v1/robots/{robot_id}/voice/robot-wake')
    async def robot_wake_put(robot_id: UUID, request: Request):
        await realtime.stop_actor(request.headers, request.cookies, robot_id)
        try:
            msg = C.RobotWakeSet.model_validate_json(await request.body())
        except ValidationError:
            raise api_error(400, 'VALIDATION', '켜기 · 끄기 값이 틀립니다.')
        rid = str(robot_id)
        peer = realtime.agents.get(rid)
        if peer is None or peer.closing or peer.simulation:
            raise api_error(409, 'ROBOT_WAKE_UNAVAILABLE', '실기 로봇이 연결돼 있을 때만 바꿀 수 있습니다.')
        realtime.robot_wake[rid] = msg.enabled
        realtime.put(peer, C.AgentVoiceWake(enabled=msg.enabled).model_dump(mode='json'))
        return robot_wake(rid)

    @app.post('/api/v1/agent/voice')
    async def agent_voice(request: Request):
        robot_id = realtime.agent_identity(request.headers)  # 401 · 403 · 503 (끊은 로봇) 은 여기서
        audio = await read_audio(request, api_error)
        called = names(realtime, UUID(robot_id))
        from urllib.parse import unquote
        sent = [n.strip()[:32] for n in unquote(request.headers.get('x-fh-voice-names', '')).split(',') if n.strip()][:8]
        called += [n for n in sent if n not in called]  # 로봇이 깨움에 쓰는 이름도 (Codex 8 차 P2)
        heard = request.headers.get('x-fh-heard')
        if heard is not None:
            # 로봇 안 빠른 받아쓰기 (SenseVoice · 12/05) 가 이미 적은 글: 같은 소리를 서버가 다시 받아쓰지 않는다 (2 ~ 5 s 줄임).
            # 에이전트 토큰으로 인증된 그 로봇의 글이고, 명령은 아래 같은 낱말표로만 고른다. 소리는 기록용으로만 받는다.
            transcript = unquote(heard)[:200]
        else:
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
        return (await obey(realtime, robot_id, msg)).model_dump(mode='json')


COMMAND_BYTES = 2048
log = logging.getLogger(__name__)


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
                                result=result(msg.transcript, msg.command, distance_m=msg.distance_m,
                                              angle_deg=msg.angle_deg)).model_dump(mode='json')
    delivered = realtime.put(peer, {'_notice': body, '_lease': str(holder.lease_id)})
    return C.AgentVoiceCommandResult(delivered=delivered, reason=None if delivered else 'no_lease')



# ---------------------------------------------------------------- 음성 우선 (팀장 12/04 01:20 · 01:22, 범위 (B))
# 리모컨 > 사람이 누른 STOP > 음성 > 앱 단추 · 임무 · 정책. 자세 명령 (일어나 · 앉아 · 엎드려) 은 서버 음성 주인 (화면 없는
# USER actor) 이 조종권을 잠깐 쥐고, 시스템 잠금 (BOOT · 끊김 · 서버 회수) 이면 풀고, 자세 틀 하나를 보낸 뒤 원래 주인에게
# 돌려준다 (없었으면 비움). 걷기 · 돌기는 지금 길 (조종권 쥔 화면) 그대로, 시스템 잠금이면 그 화면 lease 로 먼저 풀기만.
# 사람 STOP 잠금 · 리모컨 사용 중에는 아무것도 바꾸지 않고 까닭만 돌려준다 (에이전트가 말함). 정지는 이 길이 아님 (늘 먹음).
# 전체 VOICE 주인 (계약 holder_type VOICE · 걷기도 서버가) 은 납품 뒤 일.
VOICE_USER_ID = 'b3346b00-d070-5bcc-9973-d1e3700825b0'  # uuid5(NAMESPACE_URL, 'fh-robot-voice')
VOICE_POSTURE = {'stand': 'stand_up', 'lie_down': 'stand_down'}
# 앉아 는 엎드려 (stand_down) 와 다른 자세 (팀장 12/04 21:46 · LIST 06): 화면 「앉기」 단추 (robotact Sit · R1+B) 와 같은
# 동작 길. 앉은 뒤 「일어나」 는 화면 standCmd 처럼 RiseSit (서버가 본 앉음 = 측정 SITTING 또는 마지막 자세 동작 Sit).
VOICE_SIT = 'Sit'
VOICE_POSTURES = ('sit', *VOICE_POSTURE)
GRANT_WAIT_S = 3.0     # 넘김 (0 확인) · tick 의 잠긴 로봇 넘김 (2 s) 을 기다리는 한도
UNLOCK_WAIT_S = 2.0    # 풀기 뒤 에이전트가 latched False 를 알리기까지
POSTURE_WAIT_S = 12.0  # 자세 끝 (SUCCEEDED · REJECTED · FAILED) 을 기다린 뒤 조종권을 돌려준다 (심장 박동 만료 15 s 전)
POLL_S = 0.05


def voice_actor(rid):
    from .leases import Actor
    # 사람 id 칸 (stop by_user_id · 감사) 이 UUID. 에이전트가 이 id 의 unlock 은 사람 STOP 위에서 거절한다
    # (link/session.py VOICE_USER_ID 와 같은 값 · Codex 02:00 반려 1)
    return Actor(user=VOICE_USER_ID, session=f'voice:{rid}', connection=f'voice:{rid}', display_name='음성', role='OPERATOR')


def human_stop(realtime, rid):
    """사람이 누른 STOP 잠금 (시스템 잠금과 가름): 서버가 받은 사람 STOP 뒤 아직 안 풀림, 또는 에이전트 잠금 원인 이름."""
    peer = realtime.agents.get(rid)
    return bool(realtime.arbiter.robot(rid).user_stop or (peer is not None and peer.state.get('latch_cause') == 'user_stop'))


async def wait_for(test, limit):
    loop = asyncio.get_running_loop()
    end = loop.time() + limit
    while not test():
        if loop.time() >= end:
            return False
        await asyncio.sleep(POLL_S)
    return True


async def obey(realtime, robot_id, msg):
    rid = str(robot_id)
    peer = realtime.agents.get(rid)
    if peer is None or peer.closing:
        return forward(realtime, robot_id, msg)
    if peer.state.get('remote_held') is True:
        return C.AgentVoiceCommandResult(delivered=False, reason='remote_active')
    if human_stop(realtime, rid):  # 잠금 보고가 오기 전이어도 서버가 받은 사람 STOP 이면 (음성 넘김은 출력 0 만 보고 받으므로)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched')
    r = realtime.arbiter.robot(rid)
    holder = r.holder if r.holder and r.holder.actor and r.holder.holder_type == 'USER' else None
    # 돌려줄 사람과 그 사람이 받은 권한 (승인 granted · 기간 A4) 그대로 (Codex 02:00 반려 2)
    previous = (holder.actor, holder.granted, (holder.duration, holder.until) if holder.duration else None) if holder else None
    if holder is not None and holder.actor == voice_actor(rid):
        # 음성이 쥔 채 겹쳐 온 요청: 돌려줄 사람은 음성이 아니라 처음 빌려 온 화면 (팀장 12/04 · Codex 23:34 재검증 (3))
        previous = realtime.__dict__.get('voice_previous', {}).get(rid)
    follows = realtime.__dict__.get('voice_follows', {})
    if rid in follows:
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    pending = realtime.__dict__.setdefault('voice_pending', {})
    if msg.command == 'follow':
        # A pending voice request, active motion, or screen goal keeps priority until it ends.
        if pending.get(rid) or realtime.__dict__.get('voice_active', {}).get(rid) or realtime.__dict__.get('goals', {}).get(rid):
            return C.AgentVoiceCommandResult(delivered=False, reason='refused')
        return await follow(realtime, rid, peer, previous)
    pending[rid] = pending.get(rid, 0) + 1
    try:
        return await obey_body(realtime, robot_id, peer, msg, previous)
    finally:
        pending[rid] -= 1
        if not pending[rid]:
            del pending[rid]


async def obey_body(realtime, robot_id, peer, msg, previous):
    rid = str(robot_id)
    if msg.command in VOICE_POSTURES:  # 자세도 이동처럼 그 명령 동안만 음성 주인 (쥔 화면에 넘기면 앉아 가 엎드려로 감)
        return await posture(realtime, rid, peer, msg, previous)
    if msg.command == 'forward' and msg.distance_m:  # 「2m 전진해」 (12/05): 목표 이동 (몸 기준 앞 N m), 그 명령 동안만 음성 주인
        return await goal_move(realtime, rid, peer, msg, previous)
    if msg.command == 'go_to':  # 「가방으로 가」 (detect-2216): 앞 카메라 박스 + D435i 거리 → 몸 기준 (x, y) 목표, 같은 목표 길
        return await goal_to(realtime, rid, peer, msg, previous)
    if msg.command in DRIVES:  # 이동 (팀장 12/04 01:59 「앞으로 가 · 돌아 도 반드시」): 그 명령 동안만 음성 주인
        return await drive(realtime, rid, peer, msg, previous)
    r = realtime.arbiter.robot(rid)
    holder = r.holder
    if (peer.state.get('latched') is not False and holder is not None and holder.actor
            and holder.holder_type == 'USER' and not r.transfer):
        # 걷기 · 돌기: 조종권 쥔 화면이 움직이므로 시스템 잠금만 그 lease 로 먼저 푼다 (다음 명령이 막히지 않게)
        try:
            realtime.apply(realtime.arbiter.unlock(rid, holder.actor, holder.lease_id, r.stop_gen))
        except Exception:
            pass
    return forward(realtime, robot_id, msg)


async def take_voice(realtime, rid, peer, previous):
    """음성 주인에게 조종권 (평소 넘김) · 시스템 잠금이면 풀기. lease_id 또는 거절 결과."""
    from .leases import LeaseError
    arbiter, voice = realtime.arbiter, voice_actor(rid)
    r = arbiter.robot(rid)
    if r.transfer or (r.holder and r.holder.holder_type == 'RUN'):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')  # 넘김 중 · 임무 몫은 이번 범위 밖
    if not (r.holder and r.holder.actor == voice):
        realtime.apply(arbiter.begin(rid, voice, cause='lease_transfer', notice='voice_takeover' if previous else None))
        realtime.__dict__.setdefault('voice_returns', {}).pop(rid, None)
        # 넘김 자신의 STOP 뒤 세대를 이 음성 lease 의 기준으로 한 번만 잡는다. 이 뒤로 stop_ref 가 바뀌면 사람 STOP
        # (늦게 온 latched False 가 user_stop 을 지워도 · Codex 22:37 06). 이미 음성이 쥔 채 겹쳐 온 후속 요청은 기준을
        # 새로 잡지 않고 이어받는다. 덮어쓰면 그 사이 앱 STOP 이 지워져 Sit 이 다시 나간다 (Codex 22:59 재검증 06).
        realtime.__dict__.setdefault('voice_stop_refs', {})[rid] = r.stop_ref
        realtime.__dict__.setdefault('voice_previous', {})[rid] = previous
    elif rid not in realtime.__dict__.get('voice_stop_refs', {}):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')   # 기준 없는 음성 lease 로는 보내지 않는다
    if not await wait_for(lambda: r.holder is not None and r.holder.actor == voice, GRANT_WAIT_S):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    lease_id = r.holder.lease_id
    try:
        if peer.state.get('latched') is not False:
            if human_stop(realtime, rid):  # 그새 사람이 STOP
                raise LeaseError('LATCHED', '')
            realtime.apply(arbiter.unlock(rid, voice, lease_id, r.stop_gen))
            if not await wait_for(lambda: peer.state.get('latched') is False, UNLOCK_WAIT_S):
                raise LeaseError('UNLOCK_TIMEOUT', '')
    except LeaseError:
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if human_stop(realtime, rid) else 'refused')
    return lease_id


def background(realtime, coroutine):
    realtime.voice_tasks = getattr(realtime, 'voice_tasks', set())
    task = asyncio.get_running_loop().create_task(coroutine)
    realtime.voice_tasks.add(task)
    task.add_done_callback(realtime.voice_tasks.discard)


# 서버 음성 이동 (Codex 12/04 2 차 반려 1): 에이전트 서버 조종 허용표 (go2_direct/sink.py SERVER_ALLOWED) 안 값만.
# 화면의 음성 결과 (voice.DRIVES · 시뮬 SI) 와 따로 둔다. 에이전트가 목표값까지 기울기 (앞뒤 0.75 m/s² · 옆 0.5 ·
# 돌기 1.25 rad/s²) 로 올리고 0 에서 0.3 s 안에 멈추므로 시간은 그 기울기로 거리 · 각을 맞춘 값 (어림).
DRIVES = {
    'forward': ([1.5, 0.0, 0.0], 1.5),      # 약 1 m (0.84 + 제동 0.13)
    'back': ([-1.5, 0.0, 0.0], 1.2),        # 약 0.6 m
    'left': ([0.0, 1.0, 0.0], 1.45),        # 옆걸음 약 0.6 m
    'right': ([0.0, -1.0, 0.0], 1.45),
    'turn_left': ([0.0, 0.0, 0.5], 3.3),    # 약 90 도 (0.5 rad/s 까지 0.4 s)
    'turn_right': ([0.0, 0.0, -0.5], 3.3),
    'turn_around': ([0.0, 0.0, 0.5], 6.45),  # 약 180 도
}


async def drive(realtime, rid, peer, msg, previous):
    """음성 이동 (DRIVES 축 · 시간) 을 음성 주인 lease 로: 0 틀 하나 (새 lease · 풀림 뒤 에이전트가 먼저 0 을 기다림) 뒤 20 Hz cmd.
    매 틀 보내기 직전에 음성 주인 · 같은 lease · 풀림 · 연결 · STOP (stop_ref · 사람 STOP) 을 다시 보고, 서버가 STOP 을
    내보내면 (Realtime.apply) 그 자리에서 고리를 깨워 끊는다. 에이전트 잠금 보고가 늦어도 STOP 뒤 0 아닌 틀은 없다.
    끝에 0 한 번, 그 뒤 돌려준다."""
    lease_id = await take_voice(realtime, rid, peer, previous)
    if not isinstance(lease_id, str):
        return lease_id
    axes, duration = drive_for(msg.command, msg.distance_m, msg.angle_deg)
    turn = (math.radians(msg.angle_deg) if msg.angle_deg and msg.command in ('turn_left', 'turn_right') else
            math.pi if msg.command == 'turn_around' else None)
    if turn is not None:   # 방향 보고가 잠깐 빠진 틀 (시뮬 부하 12/05: 90 도가 시간만으로 70 도) 이면 1 s 까지 기다린다
        await wait_for(lambda: reported_yaw(peer) is not None, TURN_POSE_WAIT_S)
    background(realtime, drive_loop(realtime, rid, peer, voice_actor(rid), previous, lease_id, axes,
                                    duration if turn is None else duration * TURN_TIME_MARGIN, turn=turn))
    return C.AgentVoiceCommandResult(delivered=True, reason='voice')


# 숫자 돌기 · 뒤로 · 옆 (12/05): 목표 따라가기 (GoalFollower) 는 제자리 돌기 · 뒷걸음을 하지 않으므로 같은 속도 × 시간.
# 에이전트 기울기 (앞뒤 0.75 m/s² · 옆 0.5 · 돌기 1.25 rad/s²) 로 오르는 동안 덜 간 만큼 (v / 2a) 을 더한다 (어림).
RAMP = (0.75, 0.5, 1.25)
NUMBER_SPEED = {'back': 0.5, 'left': 0.5, 'right': 0.5, 'turn_left': 0.5, 'turn_right': 0.5}
NUMBER_MAX_S = 12.0


def drive_for(command, distance_m=None, angle_deg=None):
    """(축, 시간). 숫자가 없으면 DRIVES 그대로 (앞 약 1 m · 돌기 약 90 도)."""
    axes, duration = DRIVES[command]
    amount = distance_m if command in ('back', 'left', 'right') else (
        math.radians(angle_deg) if angle_deg and command in ('turn_left', 'turn_right') else None)
    if not amount:
        return axes, duration
    speed = NUMBER_SPEED[command]
    axis = max(range(3), key=lambda i: abs(axes[i]))
    sign = 1.0 if axes[axis] > 0 else -1.0
    axes = [0.0, 0.0, 0.0]
    axes[axis] = sign * speed
    return axes, round(min(NUMBER_MAX_S, amount / speed + speed / (2 * RAMP[axis])), 2)


# 「N 미터 전진」 목표 이동 (12/05): 점은 말한 거리 그대로. GoalFollower 는 0.3 m 안에 들면 서지만 감속 동안 더 간다
# (시뮬 12/05: 점을 0.3 m 더 두면 2 m 명령에 2.32 m). 덧붙임은 0 (보고서 voice-fast-1205).
GOAL_REACH_M = 0.0
GOAL_SPEED_MIN = 0.3   # 순정 목표 속도 0.4 m/s · 막힘 · 미끄러짐을 넉넉히 (이보다 느리면 기다림 끝에 취소)
GOAL_EXTRA_S = 15.0


async def goal_to(realtime, rid, peer, msg, previous):
    """「(물체) 으로 가」: 서버 탐지 (detect.py) 가 말 뒤에 만든 그 이름 박스의 몸 기준 점으로 goal_move. 못 보면 not_seen,
    박스는 있는데 D435i 거리가 없으면 no_depth (에이전트가 「지금은 갈 수 없습니다」 류로 답함). 목표 길은 에이전트가
    고른다 (START 면 HiPAN, AME-2 면 A*, 12/05 voice_goal 과 같음)."""
    detect = getattr(getattr(realtime, 'drive_media', None), 'detect', None)
    if detect is None or not msg.target:
        return C.AgentVoiceCommandResult(delivered=False, reason='not_seen')
    status, point, box = await detect.target(rid, msg.target)
    log.info('voice go_to target=%s status=%s point=%s m=%s', msg.target, status, point, box and box.get('m'))
    if status != 'ok':
        return C.AgentVoiceCommandResult(delivered=False, reason=status)
    if math.hypot(*point) > C.VOICE_GOTO_MAX_M:
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    return await goal_move(realtime, rid, peer, msg, previous, point=point)


async def goal_move(realtime, rid, peer, msg, previous, point=None):
    """음성 주인 lease 로 AgentGoal (frame body, 앞 distance_m 또는 point (x, y)) 하나. 에이전트 goal.state 끝 (도착 · 막힘 ·
    STOP · 취소) 을 받으면 조종권을 돌려준다. STOP 은 지금 길 그대로 (사람 STOP · 음성 STOP 이 목표도 끊음)."""
    x, y = point if point is not None else (round(msg.distance_m + GOAL_REACH_M, 3), 0.0)
    lease_id = await take_voice(realtime, rid, peer, previous)
    if not isinstance(lease_id, str):
        return lease_id
    voice = voice_actor(rid)
    r = realtime.arbiter.robot(rid)
    stopped = human_stop(realtime, rid) or r.stop_ref != realtime.__dict__.get('voice_stop_refs', {}).get(rid, r.stop_ref)
    goal_id = str(uuid4())
    body = C.AgentGoal(goal_id=goal_id, frame='body', x=x, y=y,
                       request_id='voice-' + goal_id[:8], lease_id=lease_id).model_dump(mode='json')
    if (stopped or not (r.holder and r.holder.actor == voice and r.holder.lease_id == lease_id) or r.transfer
            or peer.state.get('latched') is not False or realtime.blocked_agent_control(peer, body)):
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if stopped else 'refused')
    goals = realtime.__dict__.setdefault('goals', {})
    # 첫 0 (drive_loop 와 같음): 에이전트가 이 lease 의 조종 길 (시뮬 Hub relay · 실기 need_neutral) 을 연 뒤에 목표를 받게.
    # 잠기지 않은 로봇은 unlock 이 없어 relay 가 없고 목표가 LEASE_LOST 로 거절됐다 (12/05 시뮬).
    realtime.apply(realtime.arbiter.cmd(rid, voice, lease_id, r.holder.seq + 1, [0, 0, 0]))
    realtime.put(peer, body)
    goals[rid] = goal_id
    active(realtime, rid).add(goal_id)
    background(realtime, goal_finish(realtime, rid, peer, voice, previous, lease_id, goal_id,
                                     math.hypot(x, y) / GOAL_SPEED_MIN + GOAL_EXTRA_S))
    return C.AgentVoiceCommandResult(delivered=True, reason='voice')


GOAL_BEAT_S = 1.0  # 목표 동안 음성 lease 맥박 (화면 없는 주인 · 맥박 15 s 만료 전에)


async def goal_finish(realtime, rid, peer, voice, previous, lease_id, goal_id, limit):
    """목표가 끝날 때까지 (서버가 아는 진행 목표가 바뀜 · 연결 닫힘) 음성 lease 맥박을 이어 가고, 끝나면 돌려준다."""
    from .leases import LeaseError
    goals = realtime.__dict__.setdefault('goals', {})
    loop = asyncio.get_running_loop()
    end, beat = loop.time() + limit, loop.time()
    r = realtime.arbiter.robot(rid)
    try:
        while goals.get(rid) == goal_id and not peer.closing:
            if loop.time() >= end:
                realtime.cancel_goal(rid, 'CANCELLED', goal_id)   # 너무 오래 걸림: 끊고 돌려준다
                break
            if not (r.holder and r.holder.actor == voice and r.holder.lease_id == lease_id):
                break   # STOP 넘김 · 회수 · 남이 쥠: 목표는 에이전트가 LEASE_LOST 로 끊는다
            if loop.time() - beat >= GOAL_BEAT_S:
                beat = loop.time()
                try:
                    realtime.arbiter.heartbeat(rid, voice, lease_id, r.holder.seq + 1, neutral=True)
                except LeaseError:
                    break
            await asyncio.sleep(POLL_S)
    finally:
        active(realtime, rid).discard(goal_id)
    give_back(realtime, rid, voice, previous)


# 「헤이 풋홀드, 따라와」 · 「Follow Me」 (팀장 12/06 04:32). 앞 카메라 사람 박스 (detect.boxes '사람') + D435i 거리로
# 처음 보이는 유일한 사람을 잡아 FOLLOW_GAP_M 떨어져 따라간다. 그 뒤에는 처음 옷 색과 위치로 확인한다. 목표는 몸 기준 AgentGoal 을
# 새 자리마다 다시 내고 (앞 목표는 REPLACED), speed_max 를 실어 에이전트가 HiPAN 대신 격자 A* (깊이 막힘) 로 이 속도까지만 간다.
# 사람 STOP · 앱 STOP · 리모컨 · 「멈춰 / 그만 따라와」 (stop_ref · voice_stops) 가 늘 이긴다 (drive_loop 의 mine 과 같은 검사).
# 놓치면 FOLLOW_HOLD_S 뒤 그 자리에 서서 (목표 취소) 계속 찾고, FOLLOW_LOST_S 넘게 못 찾으면 PERSON_LOST 로 끝낸다
# (에이전트가 「사람을 놓쳐서 멈췄습니다」).
FOLLOW_NAME = '사람'
FOLLOW_GAP_M = 1.0        # 사람과 둘 거리 (팀장 「1 m 안팎」)
FOLLOW_TOL_M = 0.3        # 사람까지 FOLLOW_GAP_M + 이 안이면 서서 기다림
FOLLOW_SPEED_MAX = 0.5    # m/s (낮은 상한 · 사람이 FOLLOW_GAP_M 근처일 때)
# 사람이 상한보다 빨리 걸으면 간격이 계속 벌어짐 (Codex 05:40 막음 4: 0.6 m/s 사람 20 초에 3.38 m). 벌어진 만큼만 올려
# 간격을 1 m 안팎으로 되돌린다: 간격 FOLLOW_GAP_M + 1 m 에서 FOLLOW_SPEED_FAR (에이전트 모드 상한이 그보다 낮으면 그 값).
FOLLOW_SPEED_FAR = 1.0
FOLLOW_EVERY_S = 0.6      # 목표를 새로 내는 가장 짧은 간격 (길 찾기를 쉴 틈 없이 다시 하지 않게)
FOLLOW_MOVE_M = 0.25      # 사람 자리가 이만큼 넘게 바뀌어야 새 목표
FOLLOW_HOLD_S = 0.8       # 탐지 갱신이 없어도 이 시점에 목표를 끊고 제자리에 섬
FOLLOW_LOST_S = 8.0       # 이만큼 넘게 못 찾으면 멈추고 말로 알림
FOLLOW_JUMP_M = 0.6       # 이어 잡기: 앞 자리에서 이 + 지난 시간 (FOLLOW_JUMP_S 까지) × 1.5 m/s 안의 사람만 같은 사람
FOLLOW_JUMP_S = 0.3       # 놓친 시간이 길어져도 이어 잡는 거리는 늘리지 않는다: 옆 사람을 말한 사람으로 잇지 않게 (Codex 06:26 막음 3)
FOLLOW_MAX_S = 900.0      # 한 번 따라가기 상한 (15 분)
# 제자리 돌기 (시뮬 그림 12/06: 가까이 선 채 사람이 옆으로 빠지면 D435i 69° 밖이라 서 있기만 해서는 다시 못 봄).
# 가까워 서 있는 동안 확인된 사람이 FOLLOW_FACE_DEG 넘게 옆이면 그쪽으로 제자리에서 돈다.
FOLLOW_FACE_DEG = 20.
FOLLOW_TURN_WZ = 0.5      # rad/s (음성 돌기와 같은 값)


def person_at(box, source):
    """사람 박스 → 몸 기준 사람 자리 (x 앞, y 왼쪽, m). 거리 없으면 None."""
    from .detect import body_point
    return body_point(box, source, standoff=0.)


def follow_speed(point):
    """사람까지 거리 → 이번 목표 속도 상한 (m/s)."""
    over = max(0., math.hypot(*point) - FOLLOW_GAP_M - FOLLOW_TOL_M)
    return round(min(FOLLOW_SPEED_FAR, FOLLOW_SPEED_MAX + over * (FOLLOW_SPEED_FAR - FOLLOW_SPEED_MAX)), 2)


def people(boxes, source):
    return [(b, p) for b in boxes if b.get('label') == FOLLOW_NAME for p in (person_at(b, source),) if p is not None]


def pick_person(boxes, source, last=None, since=0., *, tracked=None):
    """Find a person initially, then require visual continuity and a nearby position."""
    if last is None:
        seen = people(boxes, source)
        return min(seen, key=lambda bp: math.hypot(*bp[1]), default=(None, None))
    from .detect import matching_person
    box = matching_person(boxes, tracked) if tracked else None
    point = person_at(box, source) if box is not None else None
    if point is not None and math.dist(point, last) > FOLLOW_JUMP_M + min(since, FOLLOW_JUMP_S) * 1.5:
        return None, None
    return box, point


def crowd(boxes):
    """사람 박스 수 (거리 못 잰 것도 셈): 둘 넘으면 말한 사람을 가릴 수 없다 (Codex 06:26 막음 3: 깊이 없는 발화자)."""
    return sum(1 for b in boxes if b.get('label') == FOLLOW_NAME)


def reported_pose(peer):
    """에이전트가 보고한 자리 (x, y, yaw) (reported_yaw 와 같은 칸) 또는 None."""
    for key in ('location', 'pose'):
        pose = peer.state.get(key)
        if isinstance(pose, dict) and all(isinstance(pose.get(k), (int, float)) and math.isfinite(pose[k]) for k in ('x', 'y', 'yaw')):
            return pose['x'], pose['y'], pose['yaw']
    return None


def placed(pose, point):
    """몸 기준 점 → 보고 자리의 판 (로봇이 움직여도 같은 사람 자리는 같은 값). pose 없으면 몸 기준 그대로."""
    if pose is None:
        return point
    x, y, yaw = pose
    return (x + point[0] * math.cos(yaw) - point[1] * math.sin(yaw), y + point[0] * math.sin(yaw) + point[1] * math.cos(yaw))


def follow_goal(point):
    """사람 자리 → 몸 기준 목표 (사람 쪽으로 FOLLOW_GAP_M 모자라게) 또는 None (이미 가까움)."""
    far = math.hypot(*point)
    if far <= FOLLOW_GAP_M + FOLLOW_TOL_M:
        return None
    k = (far - FOLLOW_GAP_M) / far
    return round(point[0] * k, 2), round(point[1] * k, 2)


async def wait_follow_frame(frame, interrupted):
    asking = asyncio.create_task(frame)
    try:
        while not asking.done() and not interrupted():
            await asyncio.wait({asking}, timeout=POLL_S)
        why = interrupted()
        return (None, why) if why else (asking.result(), None)
    finally:
        if not asking.done():
            asking.cancel()


async def follow(realtime, rid, peer, previous):
    """「따라와」: 말 뒤 첫 탐지에서 사람을 잡으면 음성 주인 lease 로 follow_loop 를 띄운다. 못 보면 not_seen (사람 없음) ·
    no_depth (거리 못 잼), 움직이지 않는다."""
    detect = getattr(getattr(realtime, 'drive_media', None), 'detect', None)
    if detect is None:
        return C.AgentVoiceCommandResult(delivered=False, reason='not_seen')
    # Reserve the voice command before waiting for detection. STOP and the remote can still interrupt it.
    follows = realtime.__dict__.setdefault('voice_follows', {})
    reservation = follows[rid] = object()
    voice = voice_actor(rid)
    lease_id = None
    started = False
    try:
        r = realtime.arbiter.robot(rid)
        ref = r.stop_ref
        remote_generation = peer.state.get('remote_generation', 0)
        goals = realtime.__dict__.setdefault('goals', {})

        def remote_interrupted():
            return (peer.state.get('remote_held') is True
                    or peer.state.get('remote_generation', 0) != remote_generation)

        def interrupted(expected_ref, held_id=None):
            if remote_interrupted():
                return 'remote_active'
            if human_stop(realtime, rid) or r.stop_ref != expected_ref:
                return 'latched'
            if peer.closing or realtime.agents.get(rid) is not peer or goals.get(rid):
                return 'refused'
            if held_id is not None and (peer.state.get('latched') is not False or r.transfer or r.holder is None
                                       or r.holder.actor != voice or r.holder.lease_id != held_id):
                return 'refused'
            return None
        sample, why = await wait_follow_frame(detect.boxes(rid, FOLLOW_NAME), lambda: interrupted(ref))
        if why:
            return C.AgentVoiceCommandResult(delivered=False, reason=why)
        boxes, source = sample
        loop = asyncio.get_running_loop()
        detected_at = loop.time()
        box, point = pick_person(boxes, source)
        log.info('voice follow start people=%s point=%s', len(boxes), point)
        if crowd(boxes) > 1:
            # 말한 사람을 가릴 길 (소리 방향 · 신원) 이 없다: 사람이 둘 넘게 보이면 (거리 못 잰 사람도) 짐작해 따라가지 않고
            # 거절하고 말로 알린다 (Codex 05:40 막음 4 · 06:26 막음 3)
            return C.AgentVoiceCommandResult(delivered=False, reason='many_people')
        if point is None:
            return C.AgentVoiceCommandResult(delivered=False, reason='no_depth' if boxes else 'not_seen')
        if not box.get('track') or not box.get('appearance'):
            return C.AgentVoiceCommandResult(delivered=False, reason='refused')
        lease_id = await take_voice(realtime, rid, peer, previous)
        if not isinstance(lease_id, str):
            if remote_interrupted():
                return C.AgentVoiceCommandResult(delivered=False, reason='remote_active')
            return lease_id
        lease_ref = realtime.__dict__['voice_stop_refs'][rid]
        why = interrupted(lease_ref, lease_id)
        if why:
            return C.AgentVoiceCommandResult(delivered=False, reason=why)
        # The agent tags only acquisitions it starts after observing this challenge.
        fence = str(uuid4())
        capture = C.AgentFollowCapture(lease_id=lease_id, fence=fence).model_dump(mode='json')
        if not realtime.put(peer, capture):
            return C.AgentVoiceCommandResult(delivered=False, reason='refused')
        sample, why = await wait_follow_frame(detect.boxes(rid, FOLLOW_NAME, capture_fence=fence,
                                                          confirm_track=box['track']),
                                              lambda: interrupted(lease_ref, lease_id))
        if why:
            return C.AgentVoiceCommandResult(delivered=False, reason=why)
        boxes, source = sample
        fresh, point = pick_person(boxes, source, point, loop.time() - detected_at, tracked=box)
        if point is None:
            return C.AgentVoiceCommandResult(delivered=False, reason='no_depth' if fresh else 'not_seen')
        tracked = {**fresh, 'appearance': box['appearance']}
        # 첫 0 (goal_move 와 같음): 에이전트가 이 lease 의 조종 길을 연 뒤에 목표를 받게
        realtime.apply(realtime.arbiter.cmd(rid, voice, lease_id, r.holder.seq + 1, [0, 0, 0]))
        started = True
        background(realtime, follow_loop(realtime, rid, peer, voice, previous, lease_id, detect, tracked, point,
                                         loop.time(), reservation, remote_generation, fence))
        return C.AgentVoiceCommandResult(delivered=True, reason='voice')
    finally:
        if not started and follows.get(rid) is reservation:
            del follows[rid]
            if isinstance(lease_id, str):
                give_back(realtime, rid, voice, previous)


def voice_mark(effects, **mark):
    """음성이 보내는 이동 cmd 에 출처를 적는다 (따라와 8 차 막음 2). 에이전트는 음성 주인의 비영 cmd 중
    voice='drive' 이거나 voice='follow' + 지금 follow_fence 인 것만 움직인다. 0 cmd 는 표시와 상관없이 지난다."""
    for effect in effects:
        if effect.body.get('t') == 'cmd':
            effect.body.update(mark)
    return effects


async def follow_loop(realtime, rid, peer, voice, previous, lease_id, detect, tracked, point, seen_at, reservation,
                      remote_generation, fence):
    from .leases import LeaseError
    arbiter = realtime.arbiter
    r = arbiter.robot(rid)
    goals = realtime.__dict__.setdefault('goals', {})
    follows = realtime.__dict__['voice_follows']
    stopped = asyncio.Event()
    stops = realtime.__dict__.setdefault('voice_stops', {})
    stops[rid] = stopped
    stop_ref = realtime.__dict__.get('voice_stop_refs', {}).get(rid, r.stop_ref)
    token = object()
    active(realtime, rid).add(token)
    loop = asyncio.get_running_loop()
    start = beat = loop.time()
    sent_at, sent_to, goal_id, why = -math.inf, None, None, 'stopped'
    last = point
    appearance = tracked['appearance']
    identity_lost = False

    def mine():
        return (not stopped.is_set() and follows.get(rid) is reservation and goals.get(rid) in (None, goal_id)
                and r.stop_ref == stop_ref and not r.user_stop
                and r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id
                and not r.transfer and not peer.closing and peer.state.get('latched') is False
                and peer.state.get('remote_held') is not True
                and peer.state.get('remote_generation', 0) == remote_generation and realtime.agents.get(rid) is peer)

    spin = 0.   # 제자리 돌기 rad/s (0 이면 안 돎): 따로 도는 turner 가 DRIVE_TICK_S 마다 cmd 로 보낸다

    async def turner():
        was = False
        while mine():
            if spin and not (goal_id is not None and goals.get(rid) == goal_id):   # 목표가 가는 동안은 목표가 돌림
                realtime.apply(voice_mark(arbiter.cmd(rid, voice, lease_id, r.holder.seq + 1, [0, 0, spin]),
                                          voice='follow', follow_fence=fence))
                was = True
            elif was:
                realtime.apply(arbiter.cmd(rid, voice, lease_id, r.holder.seq + 1, [0, 0, 0]))
                was = False
            await asyncio.sleep(DRIVE_TICK_S)
    turning = asyncio.get_running_loop().create_task(turner())

    def hold_position():
        nonlocal point, sent_to, spin
        point, sent_to, spin = None, None, 0.
        detect.follow.pop(rid, None)
        if goal_id is not None and goals.get(rid) == goal_id:
            realtime.cancel_goal(rid, 'CANCELLED', goal_id)

    def send(x, y):
        nonlocal goal_id
        goal_id = str(uuid4())
        body = C.AgentGoal(goal_id=goal_id, frame='body', x=x, y=y, speed_max=follow_speed(point) if point else FOLLOW_SPEED_MAX,
                           request_id='follow-' + goal_id[:8], lease_id=lease_id, follow_fence=fence).model_dump(mode='json')
        if realtime.blocked_agent_control(peer, body):
            return False
        realtime.put(peer, body)
        goals[rid] = goal_id
        return True

    try:
        if start - seen_at >= FOLLOW_HOLD_S:
            hold_position()
        else:
            detect.follow[rid] = tracked
        while mine():
            now = loop.time()
            if now - start > FOLLOW_MAX_S:
                why = 'time'
                break
            if now - beat >= GOAL_BEAT_S:   # 목표 동안 음성 lease 맥박 (goal_finish 와 같음)
                beat = now
                try:
                    arbiter.heartbeat(rid, voice, lease_id, r.holder.seq + 1, neutral=True)
                except LeaseError:
                    break
            if point is not None:
                goal = follow_goal(point)
                side = math.degrees(math.atan2(point[1], point[0]))
                spin = math.copysign(FOLLOW_TURN_WZ, side) if goal is None and abs(side) > FOLLOW_FACE_DEG else 0.
                if goal is None:
                    if goals.get(rid) == goal_id and goal_id is not None:
                        realtime.cancel_goal(rid, 'CANCELLED', goal_id)   # 1 m 안팎: 서서 기다림 (옆이면 그쪽으로 돎)
                    sent_to = None
                else:
                    # 같은 판 (보고 자리) 에서 견준다: 몸 기준으로 견주면 로봇이 걷기만 해도 새 목표가 나가 매번 다시 찾음 (시뮬 그림 12/06)
                    where = placed(reported_pose(peer), goal)
                    if now - sent_at >= FOLLOW_EVERY_S and (
                            sent_to is None or goals.get(rid) != goal_id or math.dist(where, sent_to) > FOLLOW_MOVE_M):
                        if not send(*goal):
                            why = 'refused'
                            break
                        sent_at, sent_to = now, where
            # 탐지 기다림 (최대 1.5 s) 도중에도 STOP · 조종권 바뀜 · 다른 명령 · 놓친 시간 넘김을 바로 본다 (Codex 05:40 막음 3)
            asking = asyncio.ensure_future(detect.boxes(rid, FOLLOW_NAME, capture_fence=fence))
            while not asking.done() and mine() and loop.time() - seen_at < FOLLOW_LOST_S:
                if loop.time() - seen_at >= FOLLOW_HOLD_S:
                    hold_position()
                await asyncio.wait({asking}, timeout=POLL_S)
            if not asking.done():
                asking.cancel()
                if mine():
                    why = 'lost'
                break
            if not mine():
                break
            boxes, source = asking.result()
            if loop.time() - seen_at >= FOLLOW_LOST_S:   # 놓친 시간이 넘은 뒤 온 판으로 다시 따라가지 않음
                why = 'lost'
                break
            box, found = ((None, None) if identity_lost else
                          pick_person(boxes, source, last, loop.time() - seen_at, tracked=tracked))
            if found is not None:
                point = last = found
                seen_at = loop.time()
                tracked = {**box, 'appearance': appearance}  # retain the original appearance across frames
                detect.follow[rid] = tracked
                continue
            if (box is None and not identity_lost and loop.time() - seen_at < FOLLOW_HOLD_S
                    and any(b.get('recheck_track') == tracked['track'] and (b.get('track_held') or b.get('track_confirmed'))
                            for b in boxes)):
                # 따라와 15 차: 깊이 사이 RGB 나 확인 하나째 그림에서 같은 사람이 이어 보이면 목표를 그대로 둔다
                # (외형 · 자리가 어긋나면 지금처럼 바로 선다, 취소는 놓침 · STOP 때만)
                continue
            point, spin = None, 0.
            detect.follow.pop(rid, None)
            gone = loop.time() - seen_at
            # Once the visible people no longer support a unique track, a later singleton
            # can be a bystander who stayed behind. End this follow without picking again.
            rechecking = any(b.get('recheck_track') == tracked['track'] for b in boxes)
            identity_lost = identity_lost or (box is None and not rechecking and any(b.get('m') is not None for b in boxes))
            if source is not None or identity_lost or gone >= FOLLOW_HOLD_S:
                hold_position()
            if gone >= FOLLOW_LOST_S:
                why = 'lost'
                break
            await asyncio.sleep(POLL_S)
    except Exception:
        log.exception('voice follow failed')
        why = 'error'
    finally:
        spin = 0.
        turning.cancel()
        if stops.get(rid) is stopped:
            del stops[rid]
        detect.follow.pop(rid, None)
        foreign = goals.get(rid) not in (None, goal_id)   # 새 명령의 목표: 0 명령 · 취소로 건드리지 않음
        if not foreign and r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id:
            realtime.apply(arbiter.cmd(rid, voice, lease_id, r.holder.seq + 1, [0, 0, 0]))   # 돌던 것도 0 으로
        held = r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id
        if why == 'lost' and held and not foreign and not peer.closing:
            # 말로 알림: 에이전트는 PERSON_LOST 로 끝난 음성 목표를 「사람을 놓쳐서 멈췄습니다」 로 말한다. 서 있는 동안은
            # 진행 목표가 없어 지금 자리 (몸 0, 0) 목표를 하나 내고 바로 그 까닭으로 끊는다 (움직임 없음)
            if goals.get(rid) != goal_id or goal_id is None:
                send(0., 0.)
            realtime.cancel_goal(rid, 'PERSON_LOST', goal_id)
        elif goal_id is not None and goals.get(rid) == goal_id:
            realtime.cancel_goal(rid, 'CANCELLED', goal_id)
        log.warning('voice follow end why=%s seconds=%.1f', why, loop.time() - start)
        if follows.get(rid) is reservation:
            del follows[rid]
    try:
        await asyncio.sleep(0.3)
    finally:
        active(realtime, rid).discard(token)
    give_back(realtime, rid, voice, previous)


DRIVE_TICK_S = 0.05


# 돌기는 로봇이 보고하는 방향 (AgentState.pose.yaw) 으로 닫는다 (12/05 시뮬: 시간만으로 90 도 → 69 도 · 45 도 → 29 도).
# 방향 보고가 없으면 예전처럼 시간 (drive_for) 으로. 보고가 있으면 시간은 그 TURN_TIME_MARGIN 배까지 (막힘 · 미끄러짐 상한).
TURN_TIME_MARGIN = 2.0
TURN_LEAD_RAD = math.radians(6)   # 0 을 보낸 뒤 감속 동안 더 도는 몫 (시뮬 0.5 rad/s 어림)
TURN_POSE_WAIT_S = 1.0
# 걸으며 도는 동안 몸 방향이 걸음마다 ± 흔들려 한 순간 값으로 멈추면 모자란다 (12/05 시뮬 45 도: 그 순간 39 도 · 선 뒤 27 도).
# 그래서 (1) 멈춤은 최근 TURN_WINDOW_S 동안의 평균 (흔들림을 지우고 창 절반만큼 늦음, 그 몫을 앞당김) 으로 보고,
# (2) 0 을 보내 TURN_SETTLE_S 가라앉힌 뒤 다시 재서
# TURN_TOL_RAD 넘게 모자라면 남은 만큼 다시 돈다 (TURN_PASSES 번까지).
TURN_WINDOW_S = 0.4
# 선 뒤에도 천천히 되돌아간다 (12/05 시뮬 21:17: 45 도 명령이 멈춘 순간 42 도 → 4 ~ 5 s 뒤 27 도, 90 → 89 → 75).
# 그래서 다시 재기는 각이 TURN_STILL_S 동안 TURN_STILL_RAD 안에 머물 때까지 (TURN_SETTLE_S 이상 · TURN_SETTLE_MAX_S 까지).
TURN_SETTLE_S = 0.8
TURN_SETTLE_MAX_S = 5.0
TURN_STILL_S = 1.0
TURN_STILL_RAD = math.radians(1.5)
TURN_TOL_RAD = math.radians(5)
TURN_PASSES = 3


def reported_yaw(peer):
    """에이전트가 보고한 방향 (rad): 서버가 받아 둔 location (AgentState.pose 를 서버가 이 칸으로 둔다) 먼저, 없으면 pose."""
    for key in ('location', 'pose'):
        pose = peer.state.get(key)
        yaw = pose.get('yaw') if isinstance(pose, dict) else None
        if isinstance(yaw, (int, float)) and math.isfinite(yaw):
            return yaw
    return None


async def drive_loop(realtime, rid, peer, voice, previous, lease_id, axes, duration, turn=None):
    arbiter = realtime.arbiter
    start_yaw = reported_yaw(peer) if turn is not None else None
    if turn is not None and start_yaw is None:
        duration /= TURN_TIME_MARGIN   # 방향 보고 없음: 시간만
    turned, passes = 0.0, 0
    r = arbiter.robot(rid)
    stopped = asyncio.Event()
    stops = realtime.__dict__.setdefault('voice_stops', {})
    stops[rid] = stopped
    stop_ref = realtime.__dict__.get('voice_stop_refs', {}).get(rid, r.stop_ref)   # 넘겨받은 때의 세대 (그 사이 STOP 도 끊음)
    token = object()
    active(realtime, rid).add(token)

    def mine():
        return (not stopped.is_set() and r.stop_ref == stop_ref and not r.user_stop
                and r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id
                and not r.transfer and not peer.closing and peer.state.get('latched') is False
                and peer.state.get('remote_held') is not True and realtime.agents.get(rid) is peer)

    async def tick():
        try:
            await asyncio.wait_for(stopped.wait(), DRIVE_TICK_S)
        except asyncio.TimeoutError:
            pass
    loop = asyncio.get_running_loop()
    seq = r.holder.seq + 1 if r.holder else 0
    try:
        if mine():
            realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))  # 첫 0 (에이전트 need_neutral)
            seq += 1
            await tick()
        end = loop.time() + duration
        last_yaw = start_yaw
        recent = []   # (때, 돈 각) 최근 TURN_WINDOW_S

        def measure():
            nonlocal turned, last_yaw
            now_yaw = reported_yaw(peer)
            if now_yaw is not None:
                # 도는 쪽 부호로 더한다 (걸음 흔들림 ± 가 쌓이지 않게 · 12/05 시뮬 abs 합 39 도 = 실제 28 도). 한 바퀴 넘게도 센다
                turned += math.copysign(1.0, axes[2]) * math.remainder(now_yaw - last_yaw, 2 * math.pi)
                last_yaw = now_yaw
            recent.append((loop.time(), turned))
            while recent and recent[0][0] < loop.time() - TURN_WINDOW_S:
                recent.pop(0)
            return sum(t for _, t in recent) / len(recent) + abs(axes[2]) * TURN_WINDOW_S / 2   # 평균이 늦은 몫

        stop_at = turn - TURN_LEAD_RAD if turn is not None else None
        while loop.time() < end and mine():
            if start_yaw is not None and measure() >= stop_at:
                passes += 1
                settle_from, still = loop.time(), []   # 서서 가라앉힌 뒤 다시 잰다 (0 틀로 lease 도 이어 감)
                while loop.time() < settle_from + TURN_SETTLE_MAX_S and mine():
                    realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))
                    seq += 1
                    await tick()
                    measure()
                    still = [(at, t) for at, t in still if at >= loop.time() - TURN_STILL_S] + [(loop.time(), turned)]
                    if (loop.time() >= settle_from + TURN_SETTLE_S and still[-1][0] - still[0][0] >= TURN_STILL_S * 0.9
                            and max(t for _, t in still) - min(t for _, t in still) <= TURN_STILL_RAD):
                        break
                end += loop.time() - settle_from   # 서 있던 동안은 도는 시간 상한에 넣지 않는다
                recent.clear()
                if turn - turned <= TURN_TOL_RAD or passes >= TURN_PASSES:
                    break
                # 남은 만큼 다시 돈다 (흔들림 창은 새로). 남은 것이 감속 몫보다 작으면 그 절반에서 멈춘다
                stop_at = turn - min(TURN_LEAD_RAD, (turn - turned) / 2)
                continue
            realtime.apply(voice_mark(arbiter.cmd(rid, voice, lease_id, seq, list(axes)), voice='drive'))
            seq += 1
            await tick()
        if r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id:
            realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))
    except Exception:
        pass
    finally:
        if stops.get(rid) is stopped:
            del stops[rid]
        if turn is not None:   # 실기 · 시뮬 확인용 한 줄 (말 글은 남기지 않음)
            log.warning('voice turn target_deg=%.0f turned_deg=%s by_pose=%s passes=%s', math.degrees(turn),
                        None if start_yaw is None else round(math.degrees(turned)), start_yaw is not None, passes)
    try:
        await asyncio.sleep(0.3)
    finally:
        active(realtime, rid).discard(token)
    give_back(realtime, rid, voice, previous)


async def posture(realtime, rid, peer, msg, previous):
    from .leases import LeaseError
    voice = voice_actor(rid)
    lease_id = await take_voice(realtime, rid, peer, previous)
    if not isinstance(lease_id, str):
        return lease_id
    r = realtime.arbiter.robot(rid)
    # 앱 STOP 이 음성보다 이긴다 (MEMORY 11/30 23:15 · Codex 22:37 06): 넘겨받은 뒤 보내기 직전에 사람 STOP · 같은 lease ·
    # 잠금 풀림을 다시 본다. 에이전트가 STOP 전 latched False 를 아직 보고해도 서버가 받은 사람 STOP 이면 보내지 않는다.
    stopped = human_stop(realtime, rid) or r.stop_ref != realtime.__dict__.get('voice_stop_refs', {}).get(rid, r.stop_ref)
    if (stopped or not (r.holder and r.holder.actor == voice and r.holder.lease_id == lease_id)
            or r.transfer or peer.state.get('latched') is not False):
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if stopped else 'refused')
    try:
        request_id = 'voice-' + uuid4().hex
        kind, name = body_move(realtime, rid, peer, msg.command)
        if kind == 'action':
            realtime.send_action(rid, voice, SimpleNamespace(id=request_id, lease_id=lease_id, action=name,
                                                             params=C.Go2ActionParams(), confirmed=False))
        else:
            realtime.send_posture(rid, voice, SimpleNamespace(id=request_id, lease_id=lease_id, action=name))
    except LeaseError:
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if human_stop(realtime, rid) else 'refused')
    active(realtime, rid).add(request_id)
    background(realtime, finish(realtime, rid, peer, voice, previous, request_id))
    return C.AgentVoiceCommandResult(delivered=True, reason='voice')


def active(realtime, rid):
    """이 로봇에서 보내져 아직 끝 보고를 기다리는 음성 동작 (요청 id · 이동 고리). 남아 있으면 반납하지 않는다."""
    return realtime.__dict__.setdefault('voice_active', {}).setdefault(rid, set())


def sat(realtime, rid, peer):
    """마지막 자세 동작이 Sit 이고 에이전트가 그 요청을 SUCCEEDED 로 알렸고, 측정 자세가 서 있음 · 엎드림이 아님 (Codex 22:37 06:
    거절 · STOP 으로 앉지 않았는데 RiseSit 을 고르지 않게)."""
    last = realtime.__dict__.get('rest_pose', {}).get(rid)
    result = peer.state.get('action_result') or {}
    posture = (peer.state.get('posture') or {}).get('state')
    return (last is not None and last[0] == VOICE_SIT and result.get('request_id') == last[1]
            and result.get('status') == 'SUCCEEDED' and posture not in ('STANDING', 'LYING'))


def body_move(realtime, rid, peer, command):
    """('action' | 'posture', 이름): 화면 자세 단추와 같은 길 (앉기 Sit · 앉은 뒤 일어서기 RiseSit · 엎드리기 · 일어서기)."""
    if command == 'sit':
        return 'action', VOICE_SIT
    if command == 'stand' and (realtime.sitting(peer) or sat(realtime, rid, peer)):
        return 'action', 'RiseSit'
    return 'posture', VOICE_POSTURE[command]


async def finish(realtime, rid, peer, voice, previous, request_id):
    def done():
        return any((peer.state.get(key) or {}).get('request_id') == request_id
                   and (peer.state.get(key) or {}).get('status') != 'RUNNING' for key in ('posture_result', 'action_result'))
    try:
        await wait_for(done, POSTURE_WAIT_S)
    finally:
        active(realtime, rid).discard(request_id)
    give_back(realtime, rid, voice, previous)


def give_back(realtime, rid, voice, previous):
    """음성 주인이 아직 쥐었을 때만: 원래 화면이 아직 붙어 있으면 그 사람에게 (평소 넘김 · 잠그지 않음), 아니면 비운다."""
    arbiter = realtime.arbiter
    r = arbiter.robot(rid)
    if not (r.holder and r.holder.actor == voice) or r.transfer:
        return
    if active(realtime, rid):
        # 겹쳐 온 요청이 거절 (BUSY 등) 돼도 먼저 보낸 동작은 그대로 둔다: lease 를 비우면 에이전트가 그 동작을
        # LEASE_CHANGED 로 끊는다 (Codex 23:56 재검증 (2)). 마지막 동작이 끝날 때 그쪽이 돌려준다.
        return
    back = previous if previous is not None and realtime.can_receive(previous[0], rid, previous[1]) else None
    if back is not None:
        actor, granted, period = back
        realtime.apply(arbiter.begin(rid, actor, cause='lease_transfer', granted=granted))
        if r.transfer is not None and r.transfer.actor == actor:
            r.transfer.period = period
            # 넘김 확인 (accept_state) 의 O_OWN 검사 대신 can_receive (빌린 조종권도 돌려받음)
            realtime.__dict__.setdefault('voice_returns', {})[rid] = (actor, granted)
    else:
        realtime.apply(arbiter.revoke(rid, voice, cause='lease_release'))
