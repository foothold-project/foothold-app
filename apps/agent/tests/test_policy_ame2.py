"""AME-2 student 모델 자리와 준비 검사 (foothold_agent.policy.ame2). 가짜 ONNX 는 시험 임시 폴더에만 만든다.

준비 = 정해진 자리 (FH_AME2_MODEL, 없으면 DEFAULT_PATH) 에 파일이 있고, 그래프 입력 · 출력 이름 · 형 · 꼴이
START 계약 (runner_cpp ort_policy.cpp · policy/start.py) 과 같음. 다르면 준비 안 됨 (GAIT_NOT_READY).
"""
import os

from foothold_agent.policy import ame2

FLOAT, BOOL = 1, 9
TEXT = 'AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.'   # app-lx 11/30 16:31 정본 문구 (한 글자도 바꾸지 않음)


def _varint(n):
    out = bytearray()
    n &= (1 << 64) - 1
    while True:
        b = n & 0x7f
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def _len(num, payload):
    return _varint(num << 3 | 2) + _varint(len(payload)) + payload


def _int(num, value):
    return _varint(num << 3) + _varint(value)


def _value_info(name, elem, shape):
    dims = b''.join(_len(1, _int(1, d) if isinstance(d, int) else _len(2, d.encode())) for d in shape)
    tensor = _int(1, elem) + _len(2, dims)
    return _len(1, name.encode()) + _len(2, _len(1, tensor))


START_INPUTS = [('obs45', FLOAT, (1, 45)), ('hist', FLOAT, (1, 10, 45)), ('depth2', FLOAT, (1, 2, 60, 60)),
                ('h_prop', FLOAT, (1, 128)), ('h_terr', FLOAT, (1, 128)), ('depth_tick', BOOL, (1,)),
                ('first_after_reset', BOOL, (1,)), ('use_gt', BOOL, (1,)), ('gt_map', FLOAT, (1, 32, 16))]
START_OUTPUTS = [('action', FLOAT, (1, 12)), ('h_prop_next', FLOAT, (1, 128)), ('h_terr_next', FLOAT, (1, 128)),
                 ('recon_map', FLOAT, (1, 32, 16))]


def fake_onnx(path, inputs=START_INPUTS, outputs=START_OUTPUTS):
    """작은 ONNX ModelProto (protobuf) 를 손으로 쓴다: 노드 · 가중치 칸도 넣어 건너뛰기를 시험한다."""
    initializer = _len(8, b'w0') + _len(9, b'\0' * 64)   # TensorProto name=8 raw_data=9 (입력 목록에도 있음)
    graph = (_len(1, _len(4, b'Gemm')) + _len(2, b'student') + _len(5, initializer)
             + b''.join(_len(11, _value_info(*i)) for i in inputs)
             + _len(11, _value_info('w0', FLOAT, (4, 4)))   # 옛 IR: 가중치가 입력에도 적힌다
             + b''.join(_len(12, _value_info(*o)) for o in outputs))
    path.write_bytes(_int(1, 8) + _len(2, b'pytorch') + _len(7, graph) + _len(8, _int(2, 17)))
    return path


def test_missing_file_is_not_ready_with_model_pending_text(tmp_path):
    model = ame2.Ame2Model(tmp_path / 'ame2-student.onnx')
    assert not model.ready
    assert model.status()[0] == 'MISSING'
    assert model.reason() == TEXT


def test_start_shaped_fake_is_ready_and_a_new_file_needs_no_restart(tmp_path):
    path = tmp_path / 'ame2-student.onnx'
    model = ame2.Ame2Model(path)
    assert not model.ready
    fake_onnx(path)
    assert model.ready and model.status() == ('READY', '') and model.reason() == ''
    # 꼴이 다른 파일로 바꾸면 (같은 이름) 다시 읽어 준비 안 됨
    wrong = fake_onnx(tmp_path / 'next.onnx', outputs=[('action', FLOAT, (1, 16))] + START_OUTPUTS[1:])
    os.replace(wrong, path)
    assert not model.ready
    kind, detail = model.status()
    assert kind == 'MISMATCH' and 'action' in detail
    assert model.reason() == TEXT


def test_mismatched_shapes_names_types_and_counts_are_not_ready(tmp_path):
    cases = {
        'obs': [('obs48', FLOAT, (1, 48))] + START_INPUTS[1:],
        'dim': [('obs45', FLOAT, (1, 48))] + START_INPUTS[1:],
        'dynamic': [('obs45', FLOAT, ('batch', 45))] + START_INPUTS[1:],
        'type': START_INPUTS[:5] + [('depth_tick', FLOAT, (1,))] + START_INPUTS[6:],
        'fewer': START_INPUTS[:8],
    }
    for name, inputs in cases.items():
        model = ame2.Ame2Model(fake_onnx(tmp_path / f'{name}.onnx', inputs=inputs))
        assert model.status()[0] == 'MISMATCH', name
        assert not model.ready, name
    extra = ame2.Ame2Model(fake_onnx(tmp_path / 'extra.onnx', outputs=START_OUTPUTS + [('est', FLOAT, (1, 51))]))
    assert extra.status()[0] == 'MISMATCH'


def test_garbage_or_empty_file_is_not_ready(tmp_path):
    for name, data in (('empty', b''), ('text', b'not an onnx model'), ('cut', fake_onnx(tmp_path / 'x.onnx').read_bytes()[:-9])):
        path = tmp_path / f'{name}.onnx'
        path.write_bytes(data)
        model = ame2.Ame2Model(path)
        assert not model.ready, name
        assert model.status()[0] in ('MISMATCH', 'UNREADABLE'), name


def test_place_comes_from_one_setting(tmp_path):
    assert ame2.Ame2Model.from_env({'FH_AME2_MODEL': str(tmp_path / 'a.onnx')}).path == tmp_path / 'a.onnx'
    assert ame2.Ame2Model.from_env({}).path == ame2.DEFAULT_PATH
