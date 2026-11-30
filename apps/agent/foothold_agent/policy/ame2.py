"""AME-2 student 정책 모델의 자리와 준비 검사 (걷기 모드 ame2 · 실기 go2_direct.gait · 시뮬 mujoco_bridge.gait 공통).

자리: 설정 하나 FH_AME2_MODEL (ONNX 파일 경로). 없으면 DEFAULT_PATH (~/foothold-policy/ame2/ame2-student.onnx).
준비: 그 자리에 파일이 있고, 그래프 입력 · 출력의 이름 · 순서 · 형 · 꼴이 START 계약과 같을 때만.
  아니면 걷기 모드 ame2 는 GAIT_NOT_READY (사람에게는 NOT_READY_TEXT 「AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.」) 로 거절된다.
모델 바꾸기: 파일만 그 자리에 둔다 (다른 이름으로 복사한 뒤 mv 로 한 번에 바꾼다). 파일 상태 (inode · 크기 · mtime) 가
  바뀌면 다음 상태 보고 때 다시 읽으므로 연결 프로그램을 다시 띄우지 않아도 된다.

가정 (student 관측 · 행동 꼴은 아직 모름, 팀장 11/30 16:10): student 는 START 와 같은 입력 9 개 · 출력 4 개를 쓴다고
  가정한다 (runner_cpp/src/ort_policy.cpp inputs · outputs (기록용 아님), policy/start.py StartPolicy.inputs · run).
  관측 조립 · 행동 크기 · PD 값도 START 와 같다고 가정한다. 꼴이 다르면 받는 자리에서 바로 MISMATCH 로 드러난다
  (지어낸 꼴로 띄우지 않는다). 꼴이 START 와 다르게 정해지면 START_INPUTS · START_OUTPUTS 대신 student 표를 둔다.
SHA-256 고정 (START 의 MODEL_SHA256) 은 student 파일이 아직 없어 두지 않았다. 파일이 오면 값을 정해 넣는다.

onnxruntime 없이 ONNX protobuf 의 그래프 입력 · 출력 칸만 읽는다: 연결 프로그램 환경에는 onnxruntime 이 없다.
이 모듈은 모델을 실행하지 않고 로봇 명령도 보내지 않는다.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path

log = logging.getLogger(__name__)

MODEL_ENV = 'FH_AME2_MODEL'
DEFAULT_PATH = Path.home() / 'foothold-policy' / 'ame2' / 'ame2-student.onnx'
NOT_READY_TEXT = 'AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.'   # 정본 문구 (app-lx 11/30 16:31, 서버 일정 거절과 같은 글자)
MAX_BYTES = 512 << 20

FLOAT, BOOL = 1, 9   # onnx TensorProto.DataType
# START 계약 (runner_cpp/src/ort_policy.cpp inputs · outputs 앞 4 개, 같은 순서). student 도 같다고 가정.
START_INPUTS = (('obs45', FLOAT, (1, 45)), ('hist', FLOAT, (1, 10, 45)), ('depth2', FLOAT, (1, 2, 60, 60)),
                ('h_prop', FLOAT, (1, 128)), ('h_terr', FLOAT, (1, 128)), ('depth_tick', BOOL, (1,)),
                ('first_after_reset', BOOL, (1,)), ('use_gt', BOOL, (1,)), ('gt_map', FLOAT, (1, 32, 16)))
START_OUTPUTS = (('action', FLOAT, (1, 12)), ('h_prop_next', FLOAT, (1, 128)), ('h_terr_next', FLOAT, (1, 128)),
                 ('recon_map', FLOAT, (1, 32, 16)))


def _varint(buf, i):
    value = shift = 0
    while True:
        if i >= len(buf) or shift > 63:
            raise ValueError('truncated varint')
        b = buf[i]
        i += 1
        value |= (b & 0x7f) << shift
        if not b & 0x80:
            return value, i
        shift += 7


def _fields(buf):
    """protobuf 칸 (번호, 값). 길이 칸은 memoryview (복사 없음), 정수 칸은 int."""
    i = 0
    while i < len(buf):
        key, i = _varint(buf, i)
        num, wire = key >> 3, key & 7
        if wire == 0:
            value, i = _varint(buf, i)
        elif wire == 2:
            size, i = _varint(buf, i)
            value, i = buf[i:i + size], i + size
        elif wire in (1, 5):
            value, i = None, i + (8 if wire == 1 else 4)
        else:
            raise ValueError(f'wire type {wire}')
        if num == 0 or i > len(buf):
            raise ValueError('truncated field')
        yield num, value


def _value_info(buf):
    """ValueInfoProto -> (이름, 형, 꼴). 꼴의 정해지지 않은 칸 (dim_param) 은 문자열."""
    name, elem, shape = None, None, None
    for num, value in _fields(buf):
        if num == 1:
            name = bytes(value).decode()
        elif num == 2:
            for tnum, tensor in _fields(value):
                if tnum != 1:
                    continue   # tensor_type 만 (sequence · map 은 계약 밖)
                for knum, kval in _fields(tensor):
                    if knum == 1:
                        elem = kval
                    elif knum == 2:
                        shape = []
                        for dnum, dim in _fields(kval):
                            if dnum == 1:
                                size = None
                                for vnum, v in _fields(dim):
                                    if vnum == 1:
                                        size = v - (1 << 64) if v >= 1 << 63 else v
                                    elif vnum == 2:
                                        size = bytes(v).decode()
                                shape.append(size)
    return name, elem, tuple(shape) if shape is not None else None


def graph_io(data):
    """ONNX ModelProto 바이트 -> (입력, 출력) 목록. 가중치 (initializer) 이름이 입력에 적힌 옛 IR 은 그 칸을 뺀다."""
    graph = None
    for num, value in _fields(memoryview(data)):
        if num == 7:
            graph = value
    if graph is None:
        raise ValueError('no graph')
    inputs, outputs, weights = [], [], set()
    for num, value in _fields(graph):
        if num == 11:
            inputs.append(_value_info(value))
        elif num == 12:
            outputs.append(_value_info(value))
        elif num == 5:
            weights.update(bytes(v).decode() for n, v in _fields(value) if n == 8)
    return [i for i in inputs if i[0] not in weights], outputs


def _differs(kind, got, want):
    if len(got) != len(want):
        return f'{kind} {len(got)} 개 (START {len(want)} 개)'
    for g, w in zip(got, want):
        if tuple(g) != w:
            return f'{kind} {g[0]} {g[2]} 형 {g[1]} (START {w[0]} {w[2]} 형 {w[1]})'
    return ''


class Ame2Model:
    """정해진 자리의 student ONNX 하나. status() 는 파일 상태가 바뀔 때만 다시 읽는다."""

    def __init__(self, path):
        self.path = Path(path)
        self._key = None
        self._status = None

    @classmethod
    def from_env(cls, env=os.environ):
        return cls(env.get(MODEL_ENV) or DEFAULT_PATH)

    def status(self):
        """('READY', '') · ('MISSING' | 'MISMATCH' | 'UNREADABLE', 까닭)."""
        try:
            st = os.stat(self.path)
        except OSError:
            self._key = None
            return 'MISSING', '모델 파일 없음'
        key = (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns)
        if key != self._key:
            self._key, self._status = key, self._inspect(st.st_size)
            if self._status[0] != 'READY':
                log.warning('AME2_MODEL_NOT_READY %s: %s', self._status[0], self._status[1])
        return self._status

    def _inspect(self, size):
        if size > MAX_BYTES:
            return 'UNREADABLE', f'모델 파일이 {MAX_BYTES >> 20} MB 보다 큼'
        try:
            inputs, outputs = graph_io(self.path.read_bytes())
        except (OSError, ValueError, UnicodeDecodeError) as error:
            return 'UNREADABLE', f'ONNX 로 읽을 수 없음 ({type(error).__name__})'
        detail = _differs('입력', inputs, START_INPUTS) or _differs('출력', outputs, START_OUTPUTS)
        return ('MISMATCH', '입력 · 출력 꼴이 START 와 다름: ' + detail) if detail else ('READY', '')

    @property
    def ready(self):
        return self.status()[0] == 'READY'

    def reason(self):
        """사람에게 보이는 거절 문구 (NOT_READY_TEXT 그대로). 준비되어 있으면 빈 문자열. 기술 까닭은 status()[1]."""
        return '' if self.ready else NOT_READY_TEXT
