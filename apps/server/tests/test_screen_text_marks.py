"""화면 규칙 C2: 서버가 화면으로 보내는 글 (fail 메시지 · 자세 안내) 에 « » 와 「」 가 없다."""
import ast
import pathlib

from fh_server import realtime

MARKS = set('«»「」')
PKG = pathlib.Path(realtime.__file__).parent


def test_sitting_text_has_no_marks():
    assert not MARKS & set(realtime.SITTING_TEXT)


def test_fail_messages_have_no_marks():
    bad = []
    for f in sorted(PKG.glob('*.py')):
        for n in ast.walk(ast.parse(f.read_text(encoding='utf-8'))):
            if isinstance(n, ast.Call) and getattr(n.func, 'id', None) == 'fail':
                for a in n.args:
                    if isinstance(a, ast.Constant) and isinstance(a.value, str) and MARKS & set(a.value):
                        bad.append(f'{f.name}:{n.lineno}')
    assert bad == []
