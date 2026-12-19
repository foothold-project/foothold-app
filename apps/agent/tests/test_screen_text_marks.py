"""화면 규칙 C2: 안전 핵심이 서버 · 화면으로 올리는 글 (이벤트 · 거부 이유) · 음성 사건 글 (VOICE_COMMAND reason) 과 노트북 연결 프로그램 창 글에 « » 와 「」 가 없다.
docstring · 주석 · stderr 로만 가는 print 는 보지 않는다."""
import ast
import pathlib

import pytest

from foothold_agent.safety import core

MARKS = set('«»「」')
AGENT = pathlib.Path(core.__file__).resolve().parents[1]
FILES = [
    AGENT / 'safety' / 'core.py',
    AGENT / 'desktop' / '__main__.py',
    AGENT / 'setup' / '__main__.py',
    AGENT / 'setup' / 'view.py',
    AGENT / 'voice' / 'actor.py',
]


def _stderr_print(node):
    return (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'print'
            and any(k.arg == 'file' and ast.unparse(k.value) == 'sys.stderr' for k in node.keywords))


def _marked_lines(path):
    tree = ast.parse(path.read_text(encoding='utf-8'))
    skip = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)}
    for call in ast.walk(tree):
        if _stderr_print(call):
            skip.update(id(n) for n in ast.walk(call))
    return [n.lineno for n in ast.walk(tree)
            if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in skip and MARKS & set(n.value)]


@pytest.mark.parametrize('path', FILES, ids=lambda p: str(p.relative_to(AGENT)))
def test_screen_strings_have_no_marks(path):
    assert _marked_lines(path) == []
