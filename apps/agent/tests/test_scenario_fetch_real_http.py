"""계획 받기를 실제 HTTP 서버에 대고 (8830 12/03 21:12: 본문 끝에 닫힌 소켓 settimeout → OSError 9 → PLAN_UNAVAILABLE)."""
import contextlib
import json
import os
import threading
from concurrent.futures import Future
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from foothold_agent.executor.scenario import ScenarioSource
from test_scenario_run import r  # noqa: F401  (fixture)


def serve(body):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def test_fetch_reads_whole_body_from_real_http_server():
    for size in (10, 5700, 200_000):
        data = {'id': 'x', 'pad': 'a' * size}
        server = serve(json.dumps(data).encode())
        try:
            source = ScenarioSource(f'http://127.0.0.1:{server.server_address[1]}', 'test-token')
            got = source.fetch({'scenario_id': '8d443f9d-9e6f-40fb-b7db-27f6810b0810', 'scenario_version': 2}).result(timeout=40)
            assert got == data
        finally:
            server.shutdown()


def test_prepare_failed_log_has_no_exception_text_and_never_raises(capsys, monkeypatch):
    from urllib.error import HTTPError
    from foothold_agent.executor import scenario_run
    secret = 'Bearer sk-SECRET-TOKEN-VALUE'
    exc = HTTPError('http://127.0.0.1/x', 401, secret, {}, None)
    scenario_run.prepare_failed_log('r1', 'PLAN_UNAVAILABLE', exc, None, None).join(2)
    line = capsys.readouterr().err
    assert 'RUN_PREPARE_FAILED run=r1 code=PLAN_UNAVAILABLE exc=HTTPError status=401' in line
    assert 'SECRET' not in line and 'Bearer' not in line
    scenario_run.prepare_failed_log('r2', 'PLAN_UNAVAILABLE', OSError(9, 'Bad file descriptor ' + secret), None, None).join(2)
    line = capsys.readouterr().err
    assert 'exc=OSError status=None errno=9' in line and 'SECRET' not in line

    class Broken:
        def write(self, *_):
            raise OSError(5, 'stderr gone')
        def flush(self):
            raise OSError(5, 'stderr gone')
    monkeypatch.setattr(scenario_run.sys, 'stderr', Broken())
    scenario_run.prepare_failed_log('r3', 'PLAN_UNAVAILABLE', ValueError('x'), None, None).join(2)  # 예외 없이 돌아와야 FAILED 전환이 이어진다


def test_full_stderr_pipe_does_not_hold_preparing_or_run_lease(r):
    """Codex 12/03 반려: 가득 찬 stderr 파이프에서도 FAILED 전환 · RUN 권한 해제가 끝나고 허브 tick 이 돌아온다."""
    class FailedSource:
        def fetch(self, _request):
            failed = Future()
            failed.set_exception(OSError(9, 'synthetic read failure'))
            return failed
    r.runs.source = FailedSource()
    assert r.send(r.peer, 'run.start', **r.start)['ok']
    read_fd, write_fd = os.pipe()
    os.set_blocking(write_fd, False)
    fill = b'x' * os.fpathconf(write_fd, 'PC_PIPE_BUF')
    while True:
        try:
            os.write(write_fd, fill)
        except BlockingIOError:
            break
    os.set_blocking(write_fd, True)
    entered = threading.Event()
    stream = os.fdopen(write_fd, 'w', buffering=1)

    class PipeStderr:
        def write(self, value):
            entered.set()
            return stream.write(value)

        def flush(self):
            stream.flush()
    try:
        done = threading.Event()
        with contextlib.redirect_stderr(PipeStderr()):
            ticker = threading.Thread(target=lambda: (r.hub.tick(), done.set()), daemon=True)
            ticker.start()
            assert done.wait(2), 'hub tick blocked on a full stderr pipe'
        assert entered.wait(2)  # the log write really is stuck on the full pipe
        assert r.runs.snapshot()['status'] == 'FAILED'
        assert r.runs.snapshot()['fail_code'] == 'PLAN_UNAVAILABLE'
        assert r.hub.session.holder_type is None and not r.actions.goals
        got = b''
        while b'RUN_PREPARE_FAILED' not in got:  # drain: the stuck writer finishes
            got += os.read(read_fd, 65536)
    finally:
        os.close(read_fd)  # a still-stuck writer gets EPIPE instead of hanging the suite
        with contextlib.suppress(OSError):
            stream.close()
