#!/bin/bash
# Point-LIO 지도 다듬기 (고리 닫기 · 부분 지도 바닥 · 벽 축 · 메시). slam_worker 의 FH_SLAM_REFINE_CMD 로 지정.
# 쓰는 법: run_refine.sh <Point-LIO 출력 폴더> <다듬기 출력 폴더>
#   FH_SLAM_REFINE_PYTHON  NumPy · SciPy · Open3D · small_gicp 가 깔린 python (필수, 예: /opt/foothold/refine-venv/bin/python)
#   깔기: python3 -m venv <곳> && <곳>/bin/pip install numpy scipy open3d small_gicp
# 결과가 Point-LIO 보다 나빠지면 refine.json accepted=false 만 쓰고, 서버는 Point-LIO 지도를 그대로 낸다.
set -eu
: "${FH_SLAM_REFINE_PYTHON:?Open3D · small_gicp 가 깔린 python 을 FH_SLAM_REFINE_PYTHON 에 적어 주세요}"
exec "$FH_SLAM_REFINE_PYTHON" "$(cd "$(dirname "$0")" && pwd)/refine/refine.py" "$1" "$2"
