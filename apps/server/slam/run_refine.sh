#!/bin/bash
# Point-LIO 지도 다듬기 (고리 닫기 · 부분 지도 바닥 · 벽 축 · 메시). slam_worker 의 FH_SLAM_REFINE_CMD 로 지정.
# 쓰는 법: run_refine.sh <Point-LIO 출력 폴더> <다듬기 출력 폴더>
#   FH_SLAM_REFINE_PYTHON  NumPy · SciPy · Open3D · small_gicp 가 깔린 python (기본 /opt/foothold/refine-venv/bin/python)
#   깔기 · 설정 줄: deploy/setup_slam_refine.sh (멱등 · 기존 설정 보관)
# 결과가 Point-LIO 보다 나빠지면 refine.json accepted=false 만 쓰고, 서버는 Point-LIO 지도를 그대로 낸다.
set -eu
FH_SLAM_REFINE_PYTHON=${FH_SLAM_REFINE_PYTHON:-/opt/foothold/refine-venv/bin/python}
[ -x "$FH_SLAM_REFINE_PYTHON" ] || { echo "다듬기 python $FH_SLAM_REFINE_PYTHON 이 없습니다 · deploy/setup_slam_refine.sh 로 만드세요" >&2; exit 3; }
exec "$FH_SLAM_REFINE_PYTHON" "$(cd "$(dirname "$0")" && pwd)/refine/refine.py" "$1" "$2"
