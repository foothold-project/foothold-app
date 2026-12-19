"""app-design-lx 12/01: 한국어 사건 글에 Go2 동작 영어 이름 · «STOP» 이 남지 않는다. 값 (message_params) 은 원래 코드 그대로."""
import re
from typing import get_args

from apps.contracts import models as C
from apps.server.fh_server import event_messages as messages

LATIN = re.compile(r'[A-Za-z]')


def test_every_go2_action_reads_in_korean():
    for action in get_args(C.Go2ActionName):
        text = messages.render_ko('GO2_ACTION', {'time': '14:02', 'person': '한별', 'robot': '나비', 'action': action})
        assert not LATIN.search(text), (action, text)
    text = messages.render_ko('GO2_ACTION', {'time': '14:02', 'person': '한별', 'robot': '나비', 'action': 'StandDown'})
    assert text == '14:02 한별님이 나비 동작 시험 엎드리기를 요청했습니다. 실제 동작 완료 확인 아님.'
    for action, ko in (('StandUp', '일어서기를'), ('Sit', '앉기를'), ('Damp', '힘 빼기를')):
        assert ko in messages.render_ko('GO2_ACTION', {'time': '14:02', 'person': '한별', 'robot': '나비', 'action': action})


def test_stop_reads_as_jeongji():
    for code in ('STOP', 'STOP_PRESSED'):
        text = messages.render_ko(code, {'time': '14:02', 'person': '한별', 'robot': '나비'})
        assert text == '14:02 한별님이 나비 정지를 눌렀습니다.', text
