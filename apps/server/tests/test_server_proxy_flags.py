"""docker/server.py uvicorn 프록시 플래그: 기본은 --no-proxy-headers, FH_FORWARDED_ALLOW_IPS 가 있으면 그 주소만 믿는다."""
import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def _module():
    spec = importlib.util.spec_from_file_location('fh_docker_server', ROOT / 'docker' / 'server.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_default_keeps_no_proxy_headers():
    assert _module().proxy_args({}) == ['--no-proxy-headers']


def test_allow_ips_turns_on_proxy_headers_for_listed_only():
    args = _module().proxy_args({'FH_FORWARDED_ALLOW_IPS': '10.0.0.9'})
    assert args == ['--proxy-headers', '--forwarded-allow-ips', '10.0.0.9']


def test_blank_or_wildcard_is_refused():
    module = _module()
    assert module.proxy_args({'FH_FORWARDED_ALLOW_IPS': '  '}) == ['--no-proxy-headers']
    for bad in ('*', '0.0.0.0/0', '::/0', '10.0.0.0/8', '10.0.0.9,0.0.0.0/0', 'gateway.local', '10.0.0.9,'):
        try:
            module.proxy_args({'FH_FORWARDED_ALLOW_IPS': bad})
        except SystemExit:
            continue
        raise AssertionError(f'{bad!r} 는 거절해야 한다')


def test_several_single_addresses_allowed():
    args = _module().proxy_args({'FH_FORWARDED_ALLOW_IPS': '10.0.0.9, ::1'})
    assert args == ['--proxy-headers', '--forwarded-allow-ips', '10.0.0.9,::1']
