"""FOOTHOLD robot agent components (offline skeleton)."""

AGENT_VERSION = '0.2.0'
# 현민 실기 12/04 19:41: 공개 주소 앞 Cloudflare 가 기본 UA Python-urllib/3.10 을 1010 · 403 으로 막는다.
# 서버로 가는 모든 urllib Request 에 이 UA 를 넣는다.
USER_AGENT = 'FootholdAgent/' + AGENT_VERSION
