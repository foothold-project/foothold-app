#!/bin/bash
# Point-LIO 지도 만들기 (slam_worker 의 FH_SLAM_POINTLIO_CMD 로 지정). 쓰는 법: run_pointlio.sh <bag 폴더> <설정 폴더> <출력 폴더> <l1l2|hesai>
#   설정 폴더 apps/server/slam/pointlio: v8_level.yaml (L1 · L2) · v8_hesai.yaml (HESAI XT16) · pointlio_post.py
#   FH_SLAM_POINTLIO_SETUP  point_lio 가 든 ROS 2 작업 공간의 setup.bash (기본 /opt/point_lio/install/setup.bash)
#   FH_SLAM_POINTLIO_PRE    그 앞에 source 할 환경 스크립트 (conda 활성화 등, 선택)
#   FH_SLAM_POINTLIO_DOMAIN ROS 도메인 (기본 84 · GLIM 83 과 따로). 로봇 · 서버 DDS 와 겹치지 않게 LOCALHOST_ONLY
# Jetson run-v8-level 과 같은 설정 (자이로만 · gravity_align 끔 · init_map_size 20000) 으로 1 배속 재생해
# Point-LIO 자세를 녹화하고, 원본 스캔 전부를 그 자세로 다시 놓아 <출력>/points.bin · traj.txt · place.json 을 쓴다.
set -eu
BAG=$1; CFG=$2; OUT=$3; SENSOR=$4
FH_SLAM_POINTLIO_SETUP=${FH_SLAM_POINTLIO_SETUP:-/opt/point_lio/install/setup.bash}
[ -f "$FH_SLAM_POINTLIO_SETUP" ] || { echo "point_lio 작업 공간 $FH_SLAM_POINTLIO_SETUP 이 없습니다 · FH_SLAM_POINTLIO_SETUP 에 적어 주세요" >&2; exit 3; }
case $SENSOR in l1l2) LID=/utlidar/cloud; PAR=$CFG/v8_level.yaml ;; hesai) LID=/lidar_points; PAR=$CFG/v8_hesai.yaml ;; *) echo "라이다 종류 $SENSOR 를 모릅니다" >&2; exit 2 ;; esac
IMU=/utlidar/imu
set +u
[ -n "${FH_SLAM_POINTLIO_PRE:-}" ] && source "$FH_SLAM_POINTLIO_PRE"
source "$FH_SLAM_POINTLIO_SETUP"
set -u
export ROS_LOCALHOST_ONLY=1 ROS_DOMAIN_ID=${FH_SLAM_POINTLIO_DOMAIN:-84}
mkdir -p "$OUT"; W=$OUT/work; rm -rf "$W"; mkdir -p "$W"
python3 "$CFG/pointlio_post.py" prep "$BAG" "$W/bag" "$SENSOR"
sed -e "s#lid_topic: .*#lid_topic: \"$LID\"#" -e "s#imu_topic: .*#imu_topic: \"$IMU\"#" "$PAR" > "$W/params.yaml"
PIDS=()
stop() { for p in "${PIDS[@]}"; do kill -INT "$p" 2>/dev/null || true; done; pkill -INT -f "params-file $W/params.yaml" || true; sleep 3; for p in "${PIDS[@]}"; do kill -KILL "$p" 2>/dev/null || true; done; pkill -KILL -f "params-file $W/params.yaml" || true; }
trap stop EXIT
ros2 run point_lio pointlio_mapping --ros-args --params-file "$W/params.yaml" > "$W/node.log" 2>&1 & PIDS+=($!)
sleep 3
ros2 bag record -o "$W/rec" /aft_mapped_to_init > "$W/rec.log" 2>&1 & REC=$!; PIDS+=($REC)
sleep 3
ros2 bag play "$W/bag" --topics "$LID" "$IMU" --rate 1.0 > "$W/play.log" 2>&1
sleep 4
kill -INT "$REC" || true; wait "$REC" || true
stop; trap - EXIT
python3 "$CFG/pointlio_post.py" place "$W/bag" "$W/rec" "$OUT" "$SENSOR" "$PAR"
rm -rf "$W/bag"
