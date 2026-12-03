"""음성 QR 등록 대기 설명이 지금 동작과 맞는지 (6e0fd39c 화면 글: QR 은 앱 로봇 추가 화면에서 읽기)."""
import json
from pathlib import Path

from apps.contracts.models import PairingQrWait

SCHEMA = Path(__file__).resolve().parents[1] / 'schema' / 'PairingQrWait.json'


def test_qr_wait_description_points_to_app_add_robot_screen():
    for text in (PairingQrWait.__doc__, json.loads(SCHEMA.read_text())['description']):
        assert '아직 없' not in text
        assert '로봇 추가 화면' in text
