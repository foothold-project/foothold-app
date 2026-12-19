#!/bin/bash
# GLIM 후처리 실행기 (slam_worker 의 FH_SLAM_GLIM_CMD 로 지정). 쓰는 법: run_glim.sh <bag 폴더> <config 폴더> <dump 폴더>
#   FH_SLAM_GLIM_SETUP  GLIM(glim_ros) 이 든 ROS 2 작업 공간의 setup.bash (필수)
#   FH_SLAM_GLIM_PRE    그 앞에 source 할 환경 스크립트 (conda 활성화 · LD_LIBRARY_PATH 등, 선택)
#   FH_SLAM_GLIM_GPU    GLIM GPU 판이 쓸 GPU 번호 (기본 0). 학습이 도는 GPU 를 피해서 고른다
# glim_rosbag 은 녹화를 최대 속도로 읽고 끝나면 dump_path 에 submap · traj_imu.txt 를 쓴다 (auto_quit).
set -eu
BAG=$1; CFG=$2; DUMP=$3
: "${FH_SLAM_GLIM_SETUP:?GLIM 작업 공간 setup.bash 를 FH_SLAM_GLIM_SETUP 에 적어 주세요}"
set +u
[ -n "${FH_SLAM_GLIM_PRE:-}" ] && source "$FH_SLAM_GLIM_PRE"
source "$FH_SLAM_GLIM_SETUP"
set -u
export ROS_LOCALHOST_ONLY=1 ROS_DOMAIN_ID=${FH_SLAM_GLIM_DOMAIN:-83} CUDA_VISIBLE_DEVICES=${FH_SLAM_GLIM_GPU:-0}
exec nice -n 10 ros2 run glim_ros glim_rosbag "$BAG" --ros-args -p config_path:="$CFG" -p dump_path:="$DUMP" -p auto_quit:=true
