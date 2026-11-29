"""흐름: 마이크 → 말 끊기 → 깨우기 판정 (로봇 안) → 대답 → 한 마디 → 서버 → 실행 → 대답 · 사건.

마이크를 읽는 스레드 하나가 이 흐름을 돌리고, Hub 를 만지는 일은 Hub 의 이벤트 루프로 넘긴다.
켜기: FOOTHOLD_VOICE_NAME (부를 이름, 쉼표로 여럿) 이 있을 때만 (attach). 없으면 아무것도 하지 않는다.
"""
import asyncio
import collections
import inspect
import hashlib
import logging
import os
import queue
import threading
import time

from . import sound
from .actor import Actor
from .relay import Relay, RelayError, origin_from_ws
from .wake import Flow, Segmenter, stop_in_follow_up, stop_said

log = logging.getLogger('foothold.voice')
REPLY = {'stopped': 'stopped', 'done': 'done', 'unknown': 'unknown', 'unsupported': 'refused',
         'held': 'refused', 'run_active': 'refused', 'latched': 'refused', 'interrupted': 'stopped',
         'refused': 'refused', 'stale': 'refused'}


class Local:
    """로봇 안 받아쓰기 (깨우기 판정용, faster-whisper CPU int8). 모델은 내려받지 않는다."""

    def __init__(self, model_dir, names, threads=2):
        import importlib.util
        if importlib.util.find_spec('faster_whisper') is None:
            raise ImportError('faster_whisper')
        if not os.path.isfile(os.path.join(model_dir, 'model.bin')):
            raise FileNotFoundError('voice wake model missing')
        # 모델은 처음 받아쓸 때 (음성 스레드 안) 올린다: 코어 · nice 를 묶은 스레드에서 ctranslate2 일꾼이 생기게 (pin).
        self.model_dir, self.threads, self.model = model_dir, threads, None
        self.lock = threading.Lock()
        # 정지 · 이동 낱말을 미리 알려 준다: 없으면 small 모델이 「멈춰」 를 「멍쳐」, 「정지」 를 「정신」 으로 적었음 (A24 녹음, Codex P1)
        self.prompt = '헤이 ' + names[0] + ', 멈춰, 정지, 전진, 앞으로 가, 뒤로 가.'

    def load(self):
        with self.lock:
            if self.model is None:
                from faster_whisper import WhisperModel
                self.model = WhisperModel(self.model_dir, device='cpu', compute_type='int8', cpu_threads=self.threads)

    def __call__(self, pcm):
        import numpy as np
        self.load()
        samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768
        segments, _ = self.model.transcribe(samples, language='ko', beam_size=1, initial_prompt=self.prompt,
                                            condition_on_previous_text=False, vad_filter=False)
        return ''.join(s.text for s in segments if s.no_speech_prob < 0.6).strip()


def pin(cpus=None, nice=None):
    """이 스레드 (와 여기서 생기는 스레드) 를 코어 · nice 에 묶는다 (JETSON-CORES-1129: 음성 모델은 코어 1 · nice +10).
    리눅스만 · 실패해도 음성은 그대로 돈다."""
    tid = threading.get_native_id()
    try:
        if cpus:
            os.sched_setaffinity(tid, {int(c) for c in str(cpus).split(',') if c.strip()})
        if nice:
            os.setpriority(os.PRIO_PROCESS, tid, int(nice))
    except (AttributeError, OSError, ValueError) as error:
        log.warning('voice pin failed: %s', type(error).__name__)


class Runner:
    move_ok = True  # False 면 음성으로는 움직이지 않음 (서버 받아쓰기 기본)
    threaded_replies = True  # 마이크 스레드 대답을 fh-voice-say 스레드에서 (시험은 False 로 바꿔 그 자리에서)

    def __init__(self, io, flow, relay, actor, loop, *, replies=None, now=time.monotonic, timeout_s=20.0):
        self.io, self.flow, self.relay, self.actor, self.loop = io, flow, relay, actor, loop
        try:
            actor.mic_now = lambda: self.mic_gap  # 움직이는 동안 마이크 세대를 보게 (Codex 40 차 P1)
        except AttributeError:
            pass
        try:
            self.relay_followup = 'followup' in inspect.signature(relay).parameters  # 서버에 말의 자리를 알릴 수 있는지
        except (TypeError, ValueError):
            self.relay_followup = False
        self.follow_from = float('-inf')  # 깨운 뒤 따로 한 말로 받을 소리의 받은 시각 하한 (깨움 대답 · 메아리 뒤)
        if hasattr(io, 'mark_fn'):
            io.mark_fn = self._chunk_mark  # 마이크 조각에 받은 순간의 세대 (조종권 · 정지 · 마이크 끊김) 를 붙이게
        if hasattr(io, 'loss_fn'):
            io.loss_fn = self._mic_lost  # 소리 길이 끊김을 아는 순간 (정리 · 큐를 기다리지 않고 · Codex 32 차 P1)
        self.replies = replies or sound.Replies()
        self.now, self.timeout_s = now, timeout_s
        self.segmenter = Segmenter(**getattr(io, 'segmenter_opts', {}))  # 본체 DDS 마이크는 소음 큰 쪽 기준
        self.mute_until = 0.0
        self.closed = False
        self.worker = None  # 서버 · 움직임 스레드 (한 번에 하나)
        self.busy_until = 0.0  # 명령 스레드가 대답을 낸 뒤 잠깐 (그 소리 · 그 사이 말은 정지만 본다)
        self.cur_mark = None  # 지금 듣고 있는 말의 조종권 · 정지 세대 (조각마다 본다)
        self.seg_busy = False  # 지금 말이 명령 스레드가 도는 동안 시작됨 (정지만 받음)
        self.seg_marks = set()  # 지금 말의 조각을 받은 순간의 세대 모음
        # 말 자르기의 앞 소리 (pre_s + 2 틀) 와 조각 안 남은 소리를 덮는 최근 조각들의 세대
        self.recent_marks, self.recent_at, self.recent_len = collections.deque(), collections.deque(), collections.deque()
        # 앞 소리 (pre + 2 틀) + 말 자르기 안에 남은 소리 (한 틀 미만) + 이번 조각
        self.keep_bytes = (self.segmenter.pre + 3) * 480 * 2 + sound.CHUNK * 2
        self.last_reply = None  # 마지막 마이크 스레드 대답의 종류
        self.wake_extend = None  # (깨운 창 번호, 늘릴 끝) · 대답 스레드가 남기고 마이크 스레드가 씀
        self.pending, self.pending_lock = 0, threading.Lock()  # 마이크 스레드 대답 중 아직 다 내지 않은 수
        self.reply_spans = collections.deque(maxlen=8)  # [시작, 메아리 창 끝 (아직 내는 중이면 None), 'mic' | 'worker']
        self.seg_from = None  # 지금 말 (앞 소리 포함) 의 첫 조각을 받은 시각
        self.roll_next = self.ROLL_FRAMES  # 긴 말에서 다음에 정지만 볼 틀 수
        self.player, self.play_q = None, queue.Queue()  # 마이크 스레드 대답을 내는 스레드
        self.echo_until = 0.0  # 마이크 스레드 대답 직후: 그 메아리는 정지만 보고 깨운 창은 쓰지 않음 (Codex 8 차 P2)
        self.log = []  # (할 일, 결과) 시험 · 기록용. 글은 깨운 뒤 것만.
        self.mic_gap = 0  # 마이크 끊김 (b'') 을 본 횟수
        self.closer = None

    def _play(self, pcm):
        try:
            self.io.play(pcm)
        except Exception as error:  # 스피커가 안 돼도 명령 흐름은 이어 간다
            log.warning('voice reply failed: %s', type(error).__name__)

    def _overlaps_reply(self, start, end):
        """받은 시각 [start, end] 와 겹치는 대답 · 명령 구간의 종류 모음."""
        if start is None:
            start = end
        with self.pending_lock:
            return {kind for a, b, kind in self.reply_spans if a <= end and (b is None or start <= b)}

    def _first_at(self):
        starts = [a - n / (2 * sound.RATE) for a, n in zip(self.recent_at, self.recent_len) if a is not None]
        return min(starts) if starts else None  # 남긴 조각 중 가장 이른 소리의 시작

    def replying(self):
        return self.pending > 0

    def _played(self):
        # 메아리 창은 실제로 다 낸 뒤부터 (올리기 · 앞 대답이 늦어도 내 소리를 명령으로 받지 않게 · Codex 10 차 P2)
        self.echo_until = self.now() + 0.6
        with self.pending_lock:
            for span in self.reply_spans:
                if span[1] is None and span[2] in ('mic', 'stop'):
                    span[1] = self.echo_until - 0.3
                    self.follow_from = span[1]  # 받은 시각으로는 다 낸 뒤 0.3 s 까지 (방 울림 · 마이크 늦음)
                    break
        # 깨운 창은 대답 · 메아리 창이 끝난 뒤부터 다 쓴다. 창은 마이크 스레드만 고친다: 여기서는 늘릴 값만 남김
        # (그 사이 닫혔으면 다시 열지 않게 · Codex 11 · 17 차 P2)
        with self.pending_lock:  # 늘릴 값과 「다 냈음」 을 함께 (마이크 스레드가 그 사이에 창을 닫지 않게 · Codex 19 차 P2)
            self.wake_extend = (self.flow.session, self.echo_until + self.flow.listen_s)
            self.pending -= 1

    def _player_loop(self):
        while True:
            pcm = self.play_q.get()
            if pcm is None:
                return
            try:
                self._play(pcm)
            finally:
                self._played()

    def say(self, *names, worker=False, kind='mic'):
        pcm = self.replies.pcm(*names)
        if not worker:
            self.last_reply = kind
            # 마이크 스레드 대답은 다른 스레드에서 낸다: 스피커가 느려도 (audiohub RPC) 마이크는 계속 정지 말을 듣는다 (Codex 9 차 P1).
            # 내는 동안과 다 낸 뒤 0.6 s 안에 끝나는 말 (메아리) 은 깨움 · 명령으로 쓰지 않고 정지만 본다 (Codex 8 · 10 차 P2).
            with self.pending_lock:
                self.pending += 1
                self.reply_spans.append([self.now(), None, kind])  # 대답 · 메아리 창 (받은 시각으로 견줌)
                self.follow_from = float('inf')
            if not self.threaded_replies:  # 시험용: 그 자리에서 냄
                try:
                    self._play(pcm)
                finally:
                    self._played()
                return
            if self.player is None:
                self.player = threading.Thread(target=self._player_loop, name='fh-voice-say', daemon=True)
                self.player.start()
            self.play_q.put(pcm)
            return
        span = [self.now(), None, 'worker']
        with self.pending_lock:
            self.reply_spans.append(span)
        try:
            self._play(pcm)
        finally:
            # 명령 스레드의 대답: 마이크 스레드가 듣던 말 (정지일 수 있음) 은 버리지 않는다 (Codex 5 차 P1).
            # 대신 대답 소리와 그 직후 말은 정지만 본다 (busy · 밀려 나중에 처리되는 소리는 받은 시각으로 · Codex 13 차 P1).
            self.busy_until = self.now() + 0.6
            with self.pending_lock:
                span[1] = self.busy_until - 0.3

    def _on_loop(self, coroutine_or_fn):
        if asyncio.iscoroutine(coroutine_or_fn):
            return asyncio.run_coroutine_threadsafe(coroutine_or_fn, self.loop).result(self.timeout_s)
        done = threading.Event()
        box = {}

        def call():
            try:
                box['v'] = coroutine_or_fn()
            finally:
                done.set()
        self.loop.call_soon_threadsafe(call)
        done.wait(self.timeout_s)
        return box.get('v')

    MOVE_MAX_AGE_S = 5.0  # 말 끝을 받은 뒤 이만큼 지나면 움직이지 않는다 (밀린 소리 · 늦은 받아쓰기 · Codex 26 차 P1)

    def handle(self, utterance, mark=None, heard=None, followup=None, captured_at=None, mic=None):
        """mark: 이 말이 끝났을 때의 조종권 · 정지 세대 (Actor.mark). 받아쓰는 동안 바뀌면 정지 말고는 버린다.
        heard: 이 말을 로봇 안에서 받아쓴 글. 서버 실패 때 이것만 본다 (그새 들은 다른 말 flow.last 가 아니라 · Codex 4 차 P2)."""
        t0 = self.now()
        try:
            wav = sound.to_wav(utterance)
            result = self.relay(wav, followup=followup) if self.relay_followup else self.relay(wav)
        except RelayError as error:
            # 서버에 못 닿음: 로봇 안 받아쓰기로 정지만 본다 (움직임은 하지 않는다).
            heard = heard or self.flow.local(utterance)  # 이미 받아쓴 글이 있으면 그것
            check = stop_in_follow_up if followup else stop_said  # 깨운 뒤 말이면 그 규칙 그대로 (Codex 22 차 P1)
            if check(heard, self.flow.names, self.flow.threshold):  # 이름 안의 「정지」 (정지봇) 로 서지 않게 (Codex 21 차 P2)
                outcome = self._on_loop(self.actor.execute({'transcript': heard, 'command': 'stop'}))
            else:
                outcome = 'server_error'
                self._on_loop(lambda: self.actor.audit({'transcript': heard, 'command': None}, outcome,
                                                       error_code=error.code))
            self.log.append(('command', outcome))
            self.say(outcome, REPLY.get(outcome, 'error'), worker=True)
            return outcome
        if captured_at is not None and result.get('command') not in (None, 'stop') \
                and self.now() - captured_at > self.MOVE_MAX_AGE_S:
            outcome = 'stale'  # 받은 지 오래된 말: 정지는 받되 움직이지 않는다 (Codex 26 차 P1)
            self._on_loop(lambda: self.actor.audit(result, outcome, error_code='VOICE_STALE_AUDIO'))
        elif not self.move_ok and result.get('command') not in (None, 'stop'):
            # 서버 받아쓰기: 마이크 스레드가 서버를 기다리는 동안 「멈춰」 를 따로 못 보므로 음성 이동은 하지 않는다
            # (정지 · 대답만 · FOOTHOLD_VOICE_SERVER_MOVE=1 로만 켬 · Codex 10 · 14 · 19 차 P1)
            outcome = 'unsupported'
            self._on_loop(lambda: self.actor.audit(result, outcome, error_code='VOICE_MOVE_NEEDS_LOCAL_STT'))
        else:
            async def go(server_ms=round((self.now() - t0) * 1000)):
                # Hub 루프에서 움직이기 직전에 한 번 더 기한을 본다 (큐에서 늦어져도 · Codex 27 차 P2). 정지는 위에서 제외.
                moving = result.get('command') not in (None, 'stop')
                if moving and mic is not None and mic != self.mic_gap:
                    self.actor.audit(result, 'stale', error_code='VOICE_MIC_LOST')  # 받아쓰는 동안 마이크가 끊김
                    return 'stale'
                if moving and captured_at is not None and self.now() - captured_at > self.MOVE_MAX_AGE_S:
                    self.actor.audit(result, 'stale', error_code='VOICE_STALE_AUDIO')
                    return 'stale'
                if mic is not None:
                    return await self.actor.execute(result, mark=mark, mic=mic, server_ms=server_ms)
                return await self.actor.execute(result, mark=mark, server_ms=server_ms)
            outcome = self._on_loop(go())
        self.log.append(('command', outcome))
        # 대답 소리: <한 일>-<명령>.wav → <한 일>.wav → 묶음 소리 (sound.Replies)
        self.say(f'{outcome}-{result.get("command")}', outcome, REPLY.get(outcome, 'error'), worker=True)
        return outcome

    def _busy(self):
        return (self.worker is not None and self.worker.is_alive()) or self.now() < self.busy_until

    def _mark_now(self):
        try:
            return self.actor.mark()  # 수 몇 개 읽기 (Hub 루프를 기다리지 않음)
        except Exception:
            return ('unavailable',)

    def _chunk_mark(self):
        """조각에 붙이는 세대: 조종권 · 정지 세대와 마이크 끊김 횟수. 끊김을 알린 뒤 꺼낸 옛 소리는 정지만 (Codex 37 차 P1)."""
        return (self._mark_now(), self.mic_gap)

    def feed(self, chunk):
        if not chunk:  # 소리 길이 끊겼다 이어짐 (Go2Dds): 듣던 말 · 깨운 창을 버린다 (끊긴 앞뒤를 한 말로 잇지 않게 · Codex 6 차 P2)
            self.mic_gap += 1  # 받아쓰는 중인 움직임 명령도 버린다 (끊긴 동안 정지를 못 들음 · Codex 30 차 P1)
            self._cut_drive()
            self.segmenter.reset()
            self.flow.until = None
            self.seg_marks = set()
            self.recent_marks.clear()
            self.recent_at.clear()
            self.recent_len.clear()
            self.seg_from = None
            return
        busy = self._busy()
        mark = self._chunk_mark()
        if mark != self.cur_mark:
            if self.cur_mark is not None:
                self.flow.until = None  # 정지 · 풀기 · 반납 · 남이 쥠: 깨운 창을 닫는다 (다시 「헤이 <이름>」 부터)
            self.cur_mark = mark
        if self.now() < self.mute_until:
            return
        # 이 조각을 받은 순간의 세대 (Go2Dds 는 조각마다 붙임, 다른 io 는 지금). 말 하나의 조각 세대 중 하나라도
        # 지금과 다르면 그 말은 정지만 본다: 정지 · 풀기 · 반납 앞의 소리로 움직이지 않는다 (SF-02 · Codex 5 ~ 10 차 P1).
        marks = getattr(self.io, 'last_marks', None) or {mark}
        at = getattr(self.io, 'last_at', None)  # 이 조각을 받은 시각 (Go2Dds · go2webrtc · 큐가 밀리면 지금과 다름)
        # 말 자르기가 붙일 수 있는 앞 소리 길이만큼 (조각 크기와 상관없이 표본 수로) 세대 · 받은 시각을 남긴다 (Codex 17 차 P1)
        self.recent_marks.append(frozenset(marks))
        self.recent_at.append(at)
        self.recent_len.append(len(chunk))
        while len(self.recent_len) > 1 and sum(self.recent_len) - self.recent_len[0] >= self.keep_bytes:
            self.recent_len.popleft()
            self.recent_marks.popleft()
            self.recent_at.popleft()
        if not self.segmenter.speaking:
            # 말이 시작될 때 말 자르기가 앞 소리 (pre-roll) 를 붙이므로, 그 길이만큼 앞 조각의 세대 · 받은 시각도 넣어 둔다 (Codex 11 · 16 차 P1)
            self.seg_marks = set().union(*self.recent_marks)
            self.seg_from = self._first_at()
        self.seg_marks |= set(marks)
        if busy:
            self.seg_busy = True
        elif not self.segmenter.speaking:
            self.seg_busy = False
        with self.pending_lock:
            extend, self.wake_extend = self.wake_extend, None
            replying = self.pending > 0
        if extend is not None and self.flow.until is not None and self.flow.session == extend[0]:
            self.flow.until = max(self.flow.until, extend[1])
        if not replying and self.flow.expired():  # 깨움 대답을 내는 동안은 창을 닫지 않는다 (Codex 12 차 P2)
            self.log.append(('timeout', None))
        utterances = self.segmenter.feed(chunk)
        if self._rolling_stop():
            return
        capped = list(getattr(self.segmenter, 'capped', [])) + [False] * len(utterances)
        for utterance, noise in zip(map(sound.normalize, utterances), capped):  # 작은 말은 키워서 받아쓰기 · 서버로
            old = bool(self.seg_marks - {mark}) or noise  # noise: 6 s 내내 소리 (소음): 정지만 본다
            # 대답 · 메아리 창과 받은 시각이 겹치는 말: 받아쓰기가 밀려 나중에 처리돼도 메아리로 본다 (Codex 12 차 P2)
            utt_from = self.seg_from  # 이 말 (앞 소리 포함) 의 첫 조각을 받은 시각
            kinds = self._overlaps_reply(utt_from, at) if at is not None else set()
            now_echo = self.now() < self.echo_until or self.replying()
            echo = now_echo or bool(kinds)
            aged = at is not None and self.now() - at > self.MOVE_MAX_AGE_S  # 밀려 있던 옛 소리: 정지만 (Codex 26 차 P1)
            stop_only = echo or self.seg_busy or self._busy() or old or aged
            # 정지 대답 (「정지했습니다」) 메아리와 겹친 정지 말: 정지는 그대로 보내되 (새 「멈춰」 일 수 있음 · Codex 17 차 P1)
            # 대답은 다시 내지 않는다 (메아리 → 정지 → 대답 → 메아리 되풀이를 끊음 · Codex 16 차 P2)
            stop_echo = bool(kinds & {'stop'}) or (now_echo and self.last_reply == 'stop')
            self.seg_busy, self.seg_marks = busy, set().union(*self.recent_marks)
            self.seg_from = self._first_at()
            # 깨운 창이 열려 있으면 (대답 · 메아리 중 포함) 정지는 깨운 뒤 말의 규칙으로 본다: 「앞으로 말고 멈춰」 (Codex 25 차 P1)
            awake = self.flow.until is not None and (self.now() < self.flow.until or now_echo)
            check = stop_in_follow_up if awake else stop_said
            if stop_only:
                # 앞 명령이 도는 중 · 대답 메아리 · 세대가 바뀌기 전 소리: 마이크는 정지 말만 듣는다 (SF-02). 다른 말은 버림.
                heard = self.flow.local(utterance)
                if check(heard, self.flow.names, self.flow.threshold):
                    self._stop_now(heard, quiet=stop_echo)
                    return
                continue
            window = self.flow.until is not None and self.now() < self.flow.until
            if window and at is not None and utt_from is not None and utt_from < self.follow_from:
                # 깨움 대답 전에 받아 밀려 있던 말: 깨운 뒤 따로 한 말로 받지 않는다 (정지만 · Codex 15 차 P1)
                heard = self.flow.local(utterance)
                if check(heard, self.flow.names, self.flow.threshold):
                    self._stop_now(heard)
                    return
                continue
            if isinstance(self.flow.local, ServerSTT):
                self.flow.local.followup = window
            t0 = self.now()
            mic_before = self.mic_gap  # 받아쓰기 전에 (그새 끊기면 움직이지 않게 · Codex 33 차 P1)
            # 이 말을 듣는 동안의 세대 (받아쓰기 전). execute 에서 다르면 정지 말고는 버린다.
            kind, audio = self.flow.step(utterance)
            self.wake_ms = round((self.now() - t0) * 1000)  # 로봇 안 받아쓰기 시간 (기록용)
            if kind == 'wake':
                self.log.append(('wake', self.flow.last))
                self.say('wake')
                return  # 대답 동안 들어온 나머지는 버림
            if kind == 'command':  # 서버 · 움직임은 다른 스레드에서: 그동안에도 마이크는 정지 말을 듣는다
                heard = (self.flow.last or {}).get('heard')
                span = [self.now(), None, 'busy']  # 명령이 도는 동안 받은 소리는 밀려 나중에 처리돼도 정지만 (Codex 14 차 P1)
                with self.pending_lock:
                    self.reply_spans.append(span)

                # 받은 시각이 없는 입력 (spool) 은 말 끝을 본 지금으로 기한을 잰다 (Codex 28 차 P2)
                def work(audio=audio, mark=mark[0], heard=heard, span=span, followup=window,
                         captured=at if at is not None else t0, mic=min(mic_before, mark[1])):  # 말의 세대로 (Codex 38 차 P1)
                    try:
                        self.handle(audio, mark, heard, followup=followup, captured_at=captured, mic=mic)
                    finally:
                        with self.pending_lock:
                            span[1] = max(self.now(), self.busy_until) - 0.3
                self.worker = threading.Thread(target=work, name='fh-voice-cmd', daemon=True)
                self.worker.start()
                return
            if kind == 'stop':  # 정지 말: 서버에 묻지 않고 바로
                self._stop_now((self.flow.last or {}).get('heard', ''))
                return

    ROLL_FRAMES, ROLL_EVERY = 67, 50  # 2 s 창을 1.5 s 마다 (30 ms 틀)

    def _rolling_stop(self):
        """말이 길게 이어지면 (소음이 바닥보다 커짐) 끝나기를 기다리지 않고 마지막 2 s 에서 정지 말만 본다 (Codex 14 차 P1).
        서버 받아쓰기에서는 하지 않는다 (깨우기 전 소리를 올리지 않게)."""
        seg = self.segmenter
        n = len(seg.frames) if seg.speaking else 0
        if n < self.roll_next:
            if not n:
                self.roll_next = self.ROLL_FRAMES
            return False
        self.roll_next = n + self.ROLL_EVERY
        if isinstance(self.flow.local, ServerSTT):
            return False
        heard = self.flow.local(sound.normalize(b''.join(f.tobytes() for f in seg.frames[-self.ROLL_FRAMES:])))
        awake = self.flow.until is not None and (self.now() < self.flow.until or self.now() < self.echo_until or self.replying())
        check = stop_in_follow_up if awake else stop_said  # 깨운 창이면 같은 규칙 (Codex 26 차 P2)
        if check(heard, self.flow.names, self.flow.threshold):
            seg.reset()
            self.roll_next = self.ROLL_FRAMES
            # 정지 대답의 메아리면 정지는 하되 대답은 다시 내지 않는다 (완성된 말과 같은 판정 · Codex 28 차 P2)
            now_echo = self.now() < self.echo_until or self.replying()
            kinds = self._overlaps_reply(self.seg_from, self.now())
            self._stop_now(heard, quiet=bool(kinds & {'stop'}) or (now_echo and self.last_reply == 'stop'))
            return True
        return False

    def _stop_now(self, heard, quiet=False):
        outcome = self._on_loop(self.actor.execute({'transcript': heard, 'command': 'stop'}))
        self.log.append(('command', outcome))
        if not quiet:
            self.say(outcome, REPLY.get(outcome, 'error'), kind='stop')

    def run(self):
        try:
            if hasattr(self.io, 'prepare'):  # 소리 길 고르기 (음성 스레드에서) · 고른 길의 말 자르기 기준으로
                self.io.prepare()
                self.segmenter = Segmenter(**getattr(self.io, 'segmenter_opts', {}))
            for chunk in self.io.chunks():
                if self.closed:
                    break
                self.feed(chunk)
        except Exception:
            log.exception('voice input stopped')
        finally:
            if getattr(self.io, 'eof_is_loss', True):
                self.mic_gap += 1  # 소리 입력이 끝남: 받아쓰는 중인 움직임은 하지 않는다 (worker 를 기다리기 전에 · Codex 31 차 P1)
                self._cut_drive()
            if self.worker is not None:
                self.worker.join(self.timeout_s + 5)
            if self.player is not None:
                self.play_q.put(None)
                self.player.join(self.timeout_s)
            self.io.close()

    def close(self):
        """기다리지 않는다: 종료 정지 (hub.close) 가 소리 정리 (WebRTC 끊기 최대 6 s) 를 기다리지 않게 (Codex 19 차 P1).
        소리가 끊겨 chunks() 가 다음 조각을 기다리는 중이어도 빠져나오게 io 를 따로 닫는다 (Codex 18 차 P2)."""
        self.closed = True

        def shut():
            try:
                self.io.close()
            except Exception:
                log.warning('voice io close failed', exc_info=True)
        self.closer = threading.Thread(target=shut, name='fh-voice-close', daemon=True)
        self.closer.start()

    def _mic_lost(self):
        with self.pending_lock:
            self.mic_gap += 1
        self._cut_drive()

    def _cut_drive(self):
        interrupt = getattr(self.actor, 'interrupt', None)
        if interrupt is not None:
            try:
                interrupt()  # 움직이는 중이면 0 을 내고 멈춤 (Codex 39 차 P1)
            except Exception:
                pass

    def wait_closed(self, timeout=7.0):
        """종료 정지 (hub.close) 뒤에 부른다: WebRTC 끊기를 기한 안에서 마치게 (순정 앱 자리를 놓음 · Codex 30 차 P2)."""
        if self.closer is not None:
            self.closer.join(timeout)


def make_io(env, report=lambda source, code: None):
    kind = env.get('FOOTHOLD_VOICE_IO', 'go2')
    if kind == 'go2' and (env.get('FOOTHOLD_VOICE_GO2_IP') or env.get('FOOTHOLD_GO2_AES_KEY_FILE')):
        kind = 'go2webrtc'  # 예전 go2 (WebRTC) 설정을 적어 둔 설치는 그대로 (Codex 31 차 P2)
    if kind == 'go2dds':  # 본체 DDS 만 (키 없음 · 11/29 실기 스피커 확인)
        from .go2_dds import Go2Dds
        return Go2Dds(env.get('FOOTHOLD_VOICE_NIC', 'enP8p1s0'), report=report)
    if kind == 'go2':  # 본체 DDS 먼저 · 소리가 안 오면 예전 WebRTC 로 (설정 없음 · 예전 go2 · Codex 34 · 36 차 P2)
        return AutoGo2(env, report)
    if kind == 'go2webrtc':
        from .go2_webrtc import Go2Voice
        return Go2Voice(env.get('FOOTHOLD_VOICE_GO2_IP', '192.168.123.161'),
                        key_file=env.get('FOOTHOLD_GO2_AES_KEY_FILE'), report=report)
    if kind == 'alsa':
        return sound.Alsa(env.get('FOOTHOLD_VOICE_CAPTURE', 'default'), env.get('FOOTHOLD_VOICE_PLAYBACK', 'default'))
    if kind == 'spool':
        return sound.Spool(env['FOOTHOLD_VOICE_SPOOL'])
    raise ValueError('FOOTHOLD_VOICE_IO must be go2, go2dds, go2webrtc, alsa or spool')


def probe_seconds(env):
    try:
        value = float(env.get('FOOTHOLD_VOICE_DDS_PROBE_S', '3'))
    except ValueError:
        return 3.0
    return value if 0 < value <= 30 else 3.0


class AutoGo2:
    """go2 소리 길 고르기: 본체 DDS 에서 잠깐 풀린 소리를 기다리고, 안 오면 WebRTC. 고르기는 prepare() 에서
    (Runner.run · 음성 스레드): 에이전트 이벤트 루프를 막지 않게 (Codex 36 차 P2)."""

    def __init__(self, env, report):
        from .go2_dds import Go2Dds
        self.env, self.report, self.inner = env, report, None
        self.probe_s = probe_seconds(env)  # DDS 를 열기 전에 (틀리면 기본 · Codex 37 차 P2)
        self.segmenter_opts = Go2Dds.segmenter_opts
        self.mark_fn = self.loss_fn = None
        self.last_marks = self.last_at = None
        self.closed = threading.Event()

    def prepare(self):
        from .go2_dds import Go2Dds
        dds = Go2Dds(self.env.get('FOOTHOLD_VOICE_NIC', 'enP8p1s0'))
        dds.mark_fn, dds.loss_fn = self.mark_fn, self.loss_fn
        deadline = time.monotonic() + self.probe_s
        while dds.sub is not None and not dds.packet_at_seen and time.monotonic() < deadline and not self.closed.is_set():
            time.sleep(0.05)
        if dds.sub is not None and dds.packet_at_seen:
            dds.report = self.report
            self.inner = dds
        else:
            dds.close(timeout=0.1)
            from .go2_webrtc import Go2Voice
            self.inner = Go2Voice('192.168.123.161', key_file=None, report=self.report)
            for name in ('mark_fn', 'loss_fn'):
                if hasattr(self.inner, name):
                    setattr(self.inner, name, getattr(self, name))
            self.segmenter_opts = getattr(self.inner, 'segmenter_opts', {})
        if self.closed.is_set():
            self.inner.close()

    def chunks(self):
        if self.inner is None:
            self.prepare()
        for chunk in self.inner.chunks():
            self.last_marks, self.last_at = getattr(self.inner, 'last_marks', None), getattr(self.inner, 'last_at', None)
            yield chunk

    def play(self, pcm):
        if self.inner is None:
            raise ConnectionError('voice io not ready')
        self.inner.play(pcm)

    def close(self):
        self.closed.set()
        if self.inner is not None:
            self.inner.close()


class ServerSTT:
    """로봇 안 받아쓰기 대신 서버 받아쓰기 (mai 11/29 21:55 · Jetson 에 faster-whisper 가 없을 때의 기본).
    한 말을 서버 /api/v1/agent/voice 로 한 번 보내 글을 받고 (깨움 · 정지 판정), 같은 말의 명령 처리 (Runner.handle)
    는 받아 둔 결과를 그대로 쓴다 (send). 서버에 못 닿으면 아무것도 못 들은 것으로 (움직이지 않음)."""

    def __init__(self, relay, keep=4, *, now=time.monotonic, fail_s=30.0):
        self.relay, self.keep, self.now, self.fail_s = relay, keep, now, fail_s
        self.followup = None  # Runner 가 받아쓰기 전에 넣음: 깨운 창 안의 말인지
        try:
            self.relay_followup = 'followup' in inspect.signature(relay).parameters
        except (TypeError, ValueError):
            self.relay_followup = False
        self.cache = {}
        self.lock = threading.Lock()

    def __call__(self, pcm):
        try:
            return str(self.send(sound.to_wav(pcm), keep=True, followup=self.followup).get('transcript', ''))
        except RelayError:
            return ''

    def send(self, wav, keep=False, followup=None):
        key = (hashlib.sha256(wav).digest(), followup)  # 같은 소리라도 말의 자리가 다르면 서버 해석이 다름 (Codex 16 차 P2)
        with self.lock:
            hit = self.cache.get(key)
            if isinstance(hit, tuple):  # 이미 실패한 말: 다시 올리지 않는다 (바쁜 서버 · 늦은 움직임 · Codex 13 차 P2)
                if self.now() - hit[1] < self.fail_s:
                    raise RelayError(hit[0].code)
                hit = None  # 그 말의 처리는 끝났음: 일부러 다시 튼 녹음은 올린다 (Codex 14 차 P2)
            self.cache.pop(key, None)
        if hit is not None:
            return hit
        try:
            result = self.relay(wav, followup=followup) if followup is not None and self.relay_followup else self.relay(wav)
        except RelayError as error:
            with self.lock:
                self.cache[key] = (error, self.now())
                while len(self.cache) > self.keep:
                    self.cache.pop(next(iter(self.cache)))
            raise
        if keep:
            with self.lock:
                self.cache[key] = result
                while len(self.cache) > self.keep:
                    self.cache.pop(next(iter(self.cache)))
        return result


MAX_NAMES, MAX_NAME_LEN = 8, 32  # 서버 /agent/voice 가 받는 한도 (X-FH-Voice-Names)


def voice_names(env):
    """FOOTHOLD_VOICE_NAME 의 이름들. 서버가 받지 않는 이름 (32 자 넘음 · 9 번째부터) 은 깨움에도 쓰지 않는다 (Codex 29 차 P2)."""
    raw = [n.strip() for n in env.get('FOOTHOLD_VOICE_NAME', '').split(',') if n.strip()]
    names = [n for n in raw if len(n) <= MAX_NAME_LEN][:MAX_NAMES]
    if len(names) < len(raw):
        log.warning('voice names over the server limit are ignored (%d of %d kept)', len(names), len(raw))
    return names


def voice_threshold(env):
    """깨움 문턱. 서버가 받는 범위 (0.5 ~ 0.95) 밖이면 기본 0.75 (로봇 · 서버 같은 값 · Codex 30 차 P2)."""
    try:
        value = float(env.get('FOOTHOLD_VOICE_THRESHOLD', '0.75'))
    except ValueError:
        return 0.75
    return value if 0.5 <= value <= 0.95 else 0.75


def attach(hub, env, *, token, ws_url, loop=None):
    """FOOTHOLD_VOICE_NAME 이 있으면 음성 스레드를 띄우고 Runner 를 돌려준다. 없으면 None."""
    names = voice_names(env)
    if not names:
        return None
    loop = loop or asyncio.get_running_loop()
    origin = env.get('FOOTHOLD_VOICE_ORIGIN') or origin_from_ws(ws_url)
    relay = Relay(origin, token, names=names, threshold=voice_threshold(env))
    mode = env.get('FOOTHOLD_VOICE_STT', 'auto')  # auto: 로봇 안 모델이 있으면 그것 (정지가 서버를 기다리지 않음 · Codex 7 차 P1)
    local = None
    if mode in ('auto', 'local'):
        try:
            local = Local(env.get('FOOTHOLD_VOICE_WAKE_MODEL', '/home/jay/data/models/faster-whisper-small'), names,
                          threads=int(env.get('FOOTHOLD_VOICE_THREADS', '2')))
        except (ImportError, FileNotFoundError):
            if mode == 'local':
                raise
    if local is None and mode != 'server':
        # 로봇 안 모델이 없음: 깨우기 전 말을 서버로 올리지 않는다 (개인 정보 · 설정에서 server 를 명시했을 때만 · mai 22:17).
        actor0 = Actor(hub)
        loop.call_soon_threadsafe(actor0.source, 'app', 'no_model')
        log.warning('voice off: no wake model (set FOOTHOLD_VOICE_STT=server to upload speech)')
        return None
    server_stt = local is None
    if server_stt:  # server 명시: 서버 받아쓰기 (한 말에 서버 한 번)
        local = ServerSTT(relay)
        relay = local.send
    actor = Actor(hub)

    def report(source, code):  # 소리 스레드 → Hub 루프 (본체 소리를 못 쓰면 앱에 까닭)
        loop.call_soon_threadsafe(actor.source, source, code)
    runner = Runner(make_io(env, report), Flow(local, names, now=time.monotonic,
                                               threshold=voice_threshold(env)),
                    relay, actor, loop, replies=sound.Replies(env.get('FOOTHOLD_VOICE_REPLIES')))
    runner.move_ok = not server_stt or env.get('FOOTHOLD_VOICE_SERVER_MOVE') == '1'
    if not runner.move_ok:
        log.warning('voice: server STT, stop and replies only (set FOOTHOLD_VOICE_SERVER_MOVE=1 to allow moves)')
    cpus, nice = env.get('FOOTHOLD_VOICE_CPUS'), env.get('FOOTHOLD_VOICE_NICE')

    def run():
        pin(cpus, nice)  # 받아쓰기 · 말 자르기 스레드만 (명령 스레드는 여기서 생겨 같은 묶음을 물려받음)
        try:
            getattr(local, 'load', lambda: None)()  # 묶인 스레드에서 모델을 올린다
        except Exception as error:  # 모델 파일이 깨짐 · 맞지 않음: 음성 끔 + 까닭 (Codex 10 차 P2)
            log.warning('voice off: wake model failed to load (%s)', type(error).__name__)
            report('app', 'no_model')
            runner.io.close()
            return
        runner.run()
    threading.Thread(target=run, name='fh-voice', daemon=True).start()
    log.info('voice listening for %d name(s) via %s', len(names), env.get('FOOTHOLD_VOICE_IO', 'go2'))
    return runner
