#!/bin/bash
# 스캔 지도 메시 (Open3D TSDF) + MuJoCo 충돌 상자. slam_worker 의 FH_SLAM_MESH_CMD 로 지정 (없으면 이 파일).
# 쓰는 법: run_mesh.sh <Point-LIO 출력 폴더> <지도 폴더 (다듬기 판 또는 Point-LIO 판)> <메시 출력 폴더>
#   FH_SLAM_REFINE_PYTHON  NumPy · Open3D 가 깔린 python (다듬기와 같은 venv · 기본 /opt/foothold/refine-venv/bin/python)
# 실패 · 시간 초과면 서버는 다듬기 판 메시 (없으면 점만) 를 그대로 낸다. 일은 실패하지 않는다.
set -eu
FH_SLAM_REFINE_PYTHON=${FH_SLAM_REFINE_PYTHON:-/opt/foothold/refine-venv/bin/python}
[ -x "$FH_SLAM_REFINE_PYTHON" ] || { echo "메시 python $FH_SLAM_REFINE_PYTHON 이 없습니다 · deploy/setup_slam_refine.sh 로 만드세요" >&2; exit 3; }
exec "$FH_SLAM_REFINE_PYTHON" "$(cd "$(dirname "$0")" && pwd)/mesh/mesh.py" "$1" "$2" "$3"
