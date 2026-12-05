"""C++ 실행기 서비스가 옆 최솟값을 env 로 넘긴다 (21:27 mai: FH_RUNNER_LATERAL_MIN, 기본 0.15).

실기 느린 옆 ±0.10 이 실행기 옆 바닥 0.15 로 올려 나가지 않게 (runner_cpp core.hpp lateral_min · --lateral-min).
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SYSTEMD = ROOT / 'runner_cpp' / 'systemd'


def _service_lines(path):
    return [line.strip() for line in path.read_text().splitlines() if line.strip() and not line.lstrip().startswith('#')]


def test_service_passes_lateral_min_from_env_with_default():
    lines = _service_lines(SYSTEMD / 'foothold-policy-cpp.service')
    assert 'Environment=FH_RUNNER_LATERAL_MIN=0.15' in lines   # EnvironmentFile (runner.env) 가 덮는다
    starts = [line for line in lines if line.startswith('ExecStart=')]
    assert len(starts) == 1 and ' --lateral-min ${FH_RUNNER_LATERAL_MIN}' in starts[0]


def test_lateral_drop_in_sets_only_the_env():
    lines = _service_lines(SYSTEMD / 'lateral-min.conf')
    assert lines == ['[Service]', 'Environment=FH_RUNNER_LATERAL_MIN=0.10']


def test_runner_env_example_documents_the_value():
    text = (ROOT / 'installer' / 'policy-runner' / 'runner.env.example').read_text()
    assert re.search(r'^#\s*FH_RUNNER_LATERAL_MIN=0\.10$', text, re.M)


def test_runner_accepts_the_flag():
    main = (ROOT / 'runner_cpp' / 'src' / 'main.cpp').read_text()
    assert '"--lateral-min"' in main and '[--lateral-min 0-0.15]' in main
