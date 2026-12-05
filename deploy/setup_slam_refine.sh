#!/bin/bash
# 분류 · 배포 스크립트 (SLAM 후처리 작업기 · foothold-slam-worker.service)
# 작성 · 2026-12-06 · Codex final5 막음 2 고침
# 근거 · VERIFY-FINAL5-CODEX 막음 2 · apps/server/fh_server/slam_worker.py (pointlio_command · refine_command) · apps/server/slam/run_refine.sh
# 요지 · 새 Go2 X L2 스캔이 모두 Point-LIO → 다듬기(refine)를 거치게: 다듬기 Python(NumPy · SciPy · Open3D · small_gicp)을 만들고,
#        작업기가 읽는 설정 파일에 FH_SLAM_POINTLIO_CMD · FH_SLAM_REFINE_CMD · FH_SLAM_REFINE_PYTHON 줄을 넣는다. 멱등 · 바꾸기 전 설정은 보관
# 상태 · ai-lx01 에서 venv 생성 · 녹화 다듬기 확인 (운영 /etc 는 이 스크립트를 mai 가 돌릴 때만 바뀜)
#
# 쓰는 법 (root 또는 그 파일을 쓸 수 있는 사용자):
#   deploy/setup_slam_refine.sh                 venv + 설정 줄 (기본 자리)
#   deploy/setup_slam_refine.sh --venv-only     venv 만 (설정 파일 안 건드림)
#   deploy/setup_slam_refine.sh --check         아무것도 바꾸지 않고 지금 상태만 알림 (빠진 것 있으면 종료 1)
#   deploy/setup_slam_refine.sh --smoke <Point-LIO 출력 폴더> <다듬기 출력 폴더>   만든 venv 로 run_refine.sh 한 번
# 자리 바꾸기 (환경 변수): REFINE_VENV (기본 /opt/foothold/refine-venv) · SLAM_ENV (기본 /etc/foothold/slam-worker.env)
#   APP_DIR (기본 /opt/foothold/current) · POINTLIO_SETUP (기본 /opt/point_lio/install/setup.bash) · PYTHON (기본 python3)
# 설정 파일에 이미 같은 값이 있으면 쓰지 않는다. 다른 값이면 <파일>.bak-<시각> 으로 통째로 보관한 뒤 그 줄만 바꾼다.
# FH_SLAM_GLIM_* 줄은 지우지 않는다 (HESAI 녹화 · FH_SLAM_MAP_TOOL=glim 일 때만 쓰임).
set -euo pipefail

REFINE_VENV=${REFINE_VENV:-/opt/foothold/refine-venv}
SLAM_ENV=${SLAM_ENV:-/etc/foothold/slam-worker.env}
APP_DIR=${APP_DIR:-/opt/foothold/current}
POINTLIO_SETUP=${POINTLIO_SETUP:-/opt/point_lio/install/setup.bash}
PYTHON=${PYTHON:-python3}
# 이 호스트(ai-lx01 · Python 3.12)에서 깔아 refine.py 를 실제 녹화로 돌린 판
PINS=(numpy==2.5.5 scipy==1.18.1 open3d==0.20.0 small_gicp==1.0.1)
HERE=$(cd "$(dirname "$0")/.." && pwd)

say() { printf '%s\n' "$*"; }
venv_ok() { [ -x "$REFINE_VENV/bin/python" ] && "$REFINE_VENV/bin/python" -c 'import numpy, scipy, open3d, small_gicp' >/dev/null 2>&1; }

make_venv() {
  if venv_ok; then say "venv 그대로: $REFINE_VENV"; return; fi
  [ -x "$REFINE_VENV/bin/python" ] || "$PYTHON" -m venv "$REFINE_VENV"
  "$REFINE_VENV/bin/pip" install --disable-pip-version-check -q "${PINS[@]}"
  venv_ok || { say "venv 를 만들었지만 import 가 실패합니다: $REFINE_VENV" >&2; exit 1; }
  say "venv 만듦: $REFINE_VENV ($("$REFINE_VENV/bin/python" -c 'import open3d, small_gicp, scipy, numpy; print("open3d", open3d.__version__, "scipy", scipy.__version__, "numpy", numpy.__version__)'))"
}

# 원하는 줄 (이름 값). 값은 따옴표 없이 (systemd EnvironmentFile · slam_worker 의 shlex 둘 다 읽는 꼴)
want_lines() {
  printf 'FH_SLAM_POINTLIO_CMD %s\n' "$APP_DIR/apps/server/slam/run_pointlio.sh"
  printf 'FH_SLAM_POINTLIO_SETUP %s\n' "$POINTLIO_SETUP"
  printf 'FH_SLAM_REFINE_CMD %s\n' "$APP_DIR/apps/server/slam/run_refine.sh"
  printf 'FH_SLAM_REFINE_PYTHON %s\n' "$REFINE_VENV/bin/python"
}
current() { [ -f "$SLAM_ENV" ] && sed -n "s/^[[:space:]]*$1=//p" "$SLAM_ENV" | tail -1 || true; }

check_env() {
  local miss=0 name val now
  while read -r name val; do
    now=$(current "$name")
    if [ "$now" = "$val" ]; then say "  ok  $name=$val"; else say "  다름 $name: 지금 '${now}' → '$val'"; miss=1; fi
  done < <(want_lines)
  return $miss
}

write_env() {
  if check_env >/dev/null; then say "설정 그대로: $SLAM_ENV"; return; fi
  mkdir -p "$(dirname "$SLAM_ENV")"   # 새 기기: 설정 폴더가 없을 수 있음(mktemp 보다 먼저 · Codex final5b)
  local tmp; tmp=$(mktemp "${SLAM_ENV}.new.XXXXXX")
  if [ -f "$SLAM_ENV" ]; then
    local bak="$SLAM_ENV.bak-$(date +%Y%m%d-%H%M%S)"
    cp -p "$SLAM_ENV" "$bak"; say "보관: $bak"
    cp -p "$SLAM_ENV" "$tmp"
  else
    : > "$tmp"
    printf 'FH_SLAM_PYTHON=/opt/foothold/slam-venv/bin/python\n' >> "$tmp"
  fi
  local name val
  while read -r name val; do
    if grep -qE "^[[:space:]]*$name=" "$tmp"; then
      sed -i -E "s#^[[:space:]]*$name=.*#$name=$val#" "$tmp"
    else
      printf '%s=%s\n' "$name" "$val" >> "$tmp"
    fi
  done < <(want_lines)
  chmod --reference="$SLAM_ENV" "$tmp" 2>/dev/null || chmod 0640 "$tmp"
  mv "$tmp" "$SLAM_ENV"
  say "설정 씀: $SLAM_ENV"; check_env
}

case "${1:-}" in
  --check)
    rc=0
    if venv_ok; then say "venv ok: $REFINE_VENV"; else say "venv 없음 · 모자람: $REFINE_VENV"; rc=1; fi
    say "설정 $SLAM_ENV:"; check_env || rc=1
    [ -f "$POINTLIO_SETUP" ] || { say "  point_lio 작업 공간 없음: $POINTLIO_SETUP (Point-LIO 는 따로 깔아야 함)"; rc=1; }
    exit $rc ;;
  --venv-only) make_venv ;;
  --smoke)
    [ $# -eq 3 ] || { say "쓰는 법: $0 --smoke <Point-LIO 출력> <다듬기 출력>" >&2; exit 2; }
    venv_ok || { say "venv 가 없습니다. 먼저 $0 --venv-only" >&2; exit 1; }
    FH_SLAM_REFINE_PYTHON="$REFINE_VENV/bin/python" exec "$HERE/apps/server/slam/run_refine.sh" "$2" "$3" ;;
  '') make_venv; write_env
      [ -f "$POINTLIO_SETUP" ] || say "주의: point_lio 작업 공간이 없습니다 ($POINTLIO_SETUP). L2 스캔은 Point-LIO 단계에서 실패합니다 (GLIM 으로 가지 않음)." ;;
  *) say "모르는 인자: $1 (--check · --venv-only · --smoke)" >&2; exit 2 ;;
esac
