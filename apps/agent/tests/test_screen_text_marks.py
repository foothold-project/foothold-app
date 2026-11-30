"""화면 규칙 C2: 안전 핵심이 서버 · 화면으로 올리는 글 (이벤트 · 거부 이유) 에 « » 와 「」 가 없다."""
import ast
import pathlib

from foothold_agent.safety import core

MARKS = set('«»「」')


def test_core_screen_strings_have_no_marks():
    tree = ast.parse(pathlib.Path(core.__file__).read_text(encoding='utf-8'))
    docs = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)}
    bad = [n.lineno for n in ast.walk(tree)
           if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in docs and MARKS & set(n.value)]
    assert bad == []
