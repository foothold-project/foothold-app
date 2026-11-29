FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /workspace
COPY apps/server/requirements.txt apps/server/requirements.txt
RUN pip install --no-cache-dir -r apps/server/requirements.txt
COPY apps/server apps/server
COPY apps/contracts apps/contracts
# 음성 깨우기 이름 판정 (agent_voice.py) 은 에이전트와 같은 함수를 쓴다: 표준 라이브러리만 쓰는 이 파일만 넣는다.
COPY apps/agent/foothold_agent/__init__.py apps/agent/foothold_agent/__init__.py
COPY apps/agent/foothold_agent/voice/__init__.py apps/agent/foothold_agent/voice/wake.py apps/agent/foothold_agent/voice/
# Migration 0028 and legacy warehouse registration read this static catalogue.
COPY apps/simmgr/worlds apps/simmgr/worlds
COPY docker/__init__.py docker/server.py docker/seed.py docker/
EXPOSE 8810
CMD ["python", "-m", "docker.server"]
