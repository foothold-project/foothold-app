"""계획 받기를 실제 HTTP 서버에 대고 (8830 12/03 21:12: 본문 끝에 닫힌 소켓 settimeout → OSError 9 → PLAN_UNAVAILABLE)."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from foothold_agent.executor.scenario import ScenarioSource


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
