#!/bin/bash
# D435i 깊이 켜기 + 끊김 기록 (팀장 11/23 11:23). ROS_LOCALHOST_ONLY=1 로 영상이 로봇 유선 랜에 나가지 않게.
# 11/24: (1) 부팅 직후 시계 맞춤 (NTP) 을 최대 90 초 기다린 뒤 켬. 카메라가 먼저 켜지면 시계가 뒤에 바뀌어
#            깊이 지연 값이 -1276 ms 처럼 어긋났음 (12:18 재부팅). 인터넷이 없으면 90 초 뒤 그대로 켬.
#        (3) 지연이 음수거나 0.5 초를 5 초 이어 넘으면 (시계 어긋남) 다시 켬 · START 중에는 안 함.
#        (2) 깊이가 들어오다가 10 초 이어 0 장이면 (11:37 VIDIOC_QBUF 오류 뒤 40 분 0 장) 실패로 끝내
#            systemd 가 10 초 뒤 다시 켬 (Restart=on-failure). 켠 뒤 90 초 안에 한 장도 없어도 같음.
TRACE="$HOME/foothold-policy-1122/trace"
POLL_S=${FH_DEPTH_DEVICE_POLL_S:-2}
depth_status() {
  python3 -c "import json,sys,time;d=json.load(open(sys.argv[1]));ok=0<=time.time()-d['wall']<3;l=d.get('lat_ms_p50');print((d.get('frames') or 0) if ok else 0, int(ok and l is not None and (l<0 or l>500)), (d.get('paused') or '-') if ok else '-')" "$TRACE/depth-health-status.json" 2>/dev/null || echo "0 0 -"
}
if [ "${1:-}" = --wait-for-frame ]; then
  # The bridge may be queued while the camera is absent or still initializing.
  # 스캔 중에는 건강 기록이 구독을 쉬어 frames=null (paused=scan) 이다. 그때는 깊이 주제를 직접 한 장 들어 본다:
  # 스캔 중 컬러 끄기 실패로 카메라가 깊이 단독으로 다시 켜져도 다리가 스캔 끝까지 start-pre 에 머물지 않게 (Codex 4 차).
  while read -r n _ paused < <(depth_status); do
    [ "$n" -gt 0 ] && exit 0
    if [ "$paused" = scan ] && (source "${FH_ROS_SETUP:-/opt/ros/humble/setup.bash}" && export ROS_LOCALHOST_ONLY=1 &&
        timeout "${FH_ROS_ECHO_S:-4}" ros2 topic echo --once "${FH_D435I_NODE:-/camera/camera}/depth/camera_info" >/dev/null 2>&1); then
      echo "depth: 스캔 중 · 깊이 주제가 들림 → 다리 시작"
      exit 0
    fi
    sleep "$POLL_S"
  done
  exit 1
fi

trap 'exit 0' INT TERM
source "${FH_ROS_SETUP:-/opt/ros/humble/setup.bash}"
export ROS_LOCALHOST_ONLY=1
for _ in $(seq 90); do
  [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] && break
  sleep 1
done
FIRST_FRAME_S=${FH_DEPTH_FIRST_FRAME_S:-90}
STOP_GRACE_S=${FH_DEPTH_STOP_GRACE_S:-20}   # 11/30: INT 뒤 카메라 노드를 이만큼 기다림 (초기화 · USB 리셋 중 KILL 하면 D435i 가 -71 로 굳음 · 12:15)
TERM_GRACE_S=${FH_DEPTH_TERM_GRACE_S:-5}
# 11/30: D435i 가 USB 에 없으면 노드를 띄우지 않고 기다림 (12:15 뒤 빠른 재시작 19 번이 장치를 더 흔들지 않게).
waited=0
until lsusb 2>/dev/null | grep -qi '8086:0b3a'; do
  [ $waited = 0 ] && echo "depth: 카메라가 USB 에 없음 → 나타날 때까지 기다림 (선 확인)"
  waited=1; sleep "$POLL_S"
done
[ $waited = 1 ] && echo "depth: 카메라가 USB 에 다시 보임 → 켬"
rm -f "$TRACE/depth-health-status.json"   # 앞 실행의 상태 파일을 「이미 들어옴」 으로 잘못 읽지 않게 (12:24:44 실행이 13 초 만에 다시 켜짐)
# 끝낼 때: INT → STOP_GRACE_S 기다림 → TERM → TERM_GRACE_S → 그래도 살아 있으면 마지막에만 KILL
# (11/24 16:27 죽은 카메라가 INT 에 안 끝나 멈춘 일 · 11/30 12:15 5 초 만의 KILL 이 초기화 중 D435i 를 굳힘)
CAM= HEALTH=
alive() {
  { [ -n "$HEALTH" ] && kill -0 "$HEALTH" 2>/dev/null; } ||
    { [ -n "$CAM" ] && { kill -0 "$CAM" 2>/dev/null || pgrep -P "$CAM" >/dev/null 2>&1; }; }
}
wait_gone() { local end=$(( $(date +%s%N) + ${1%.*}000000000 )); while alive; do [ $(date +%s%N) -ge $end ] && return 1; sleep 0.2; done; return 0; }
stop_children() {
  trap '' INT TERM
  # 건강 기록은 & 뒤라 INT 가 무시된 채 시작해 INT 로는 안 끝남 (그래서 매번 STOP_GRACE_S 를 다 기다렸음) → 바로 TERM.
  # 카메라: 실기 launch 부모도 INT 를 무시하므로 INT 는 자식 (카메라 노드) 에게 직접 보냄.
  [ -z "$HEALTH" ] || kill -TERM "$HEALTH" 2>/dev/null
  [ -z "$CAM" ] || { kill -INT "$CAM" 2>/dev/null; pkill -INT -P "$CAM" 2>/dev/null; }
  wait_gone "$STOP_GRACE_S" && return 0
  echo "depth: 카메라가 INT 뒤 ${STOP_GRACE_S} 초에도 안 끝남 → TERM"
  [ -z "$CAM" ] || { pkill -TERM -P "$CAM" 2>/dev/null; kill -TERM "$CAM" 2>/dev/null; }
  wait_gone "$TERM_GRACE_S" && return 0
  echo "depth: TERM 뒤에도 남음 → KILL (마지막 수단)"
  [ -z "$CAM" ] || { pkill -KILL -P "$CAM" 2>/dev/null; kill -KILL "$CAM" 2>/dev/null; }
  [ -z "$HEALTH" ] || kill -KILL "$HEALTH" 2>/dev/null
  return 0
}
trap stop_children EXIT
# 컬러는 앱 스캔 녹화 중에만 (Codex 19:17 3 · 조정 19:38). 카메라는 늘 깊이 단독으로 띄우고, 스캔 표시 파일이 살아 있을 때만
# 같은 노드에 enable_color 를 켠다 (realsense2_camera 4.x 실행 중 센서 켜고 끄기). 컬러가 안 오거나 깊이가 끊기면 바로 끄고
# 그 스캔 동안 다시 켜지 않는다 (COLOR_FAILED). 켜는 중 노드가 죽어도 표시가 남아 systemd 재시작 뒤 깊이 단독.
# 프로필: USB3 1280x720x15 · USB2 640x480x15 (USB2 · 3 이 오가는 기체). FH_D435I_COLOR_PROFILE= (빈 값) 이면 컬러를 아예 안 씀.
SCAN_FILE=${FH_SCAN_ACTIVE_FILE:-/tmp/foothold-scan-active}
COLOR_FAILED=${FH_D435I_COLOR_FAILED_FILE:-/tmp/foothold-d435i-color-failed}
COLOR_START_S=${FH_D435I_COLOR_START_S:-10}
COLOR_CHECK_S=${FH_D435I_COLOR_CHECK_S:-5}
NODE=${FH_D435I_NODE:-/camera/camera}
usb_speed() {
  local d
  for d in "${FH_USB_SYSFS:-/sys/bus/usb/devices}"/*; do
    [ "$(cat "$d/idVendor" 2>/dev/null):$(cat "$d/idProduct" 2>/dev/null)" = 8086:0b3a ] && { cat "$d/speed" 2>/dev/null || echo 0; return; }
  done
  echo 0
}
SPEED=$(usb_speed)
if [ "${SPEED%%.*}" -ge 5000 ] 2>/dev/null; then COLOR=${FH_D435I_COLOR_PROFILE-1280x720x15}; else COLOR=${FH_D435I_COLOR_PROFILE-640x480x15}; fi
PROFILE_ARGS=; [ -n "$COLOR" ] && PROFILE_ARGS="rgb_camera.color_profile:=$COLOR"
heard() { timeout "${FH_ROS_ECHO_S:-4}" ros2 topic echo --once "$1" >/dev/null 2>&1; }
color_set() { timeout 15 ros2 param set "$NODE" enable_color "$1" >/dev/null 2>&1; }
# 끄기는 종료값을 믿지 않는다 (Humble ros2 param set 은 거부돼도 0 · Codex 3 차). 값이 False 이고 깊이가 다시 들리는지 보고,
# 아니면 스크립트를 끝내 systemd 가 카메라를 깊이 단독 (enable_color:=false) 으로 다시 띄우게 한다.
color_is_off() { timeout 10 ros2 param get "$NODE" enable_color 2>/dev/null | grep -qi false; }
color_check_off() {
  local i
  color_set false
  for i in 1 2 3; do
    color_is_off && heard "$NODE/depth/camera_info" && return 0
    sleep 1
  done
  echo "depth: 컬러 끄기 뒤 깊이가 안 돌아옴 → 카메라 다시 켬 (깊이 단독)"
  exit 1
}
color_off() { touch "$COLOR_FAILED"; color_check_off; color_on=0; echo "depth: $1 → 컬러 끔 · 이 스캔 동안 깊이 단독"; }
color_on=0; color_t=0; color_seen=0
taskset -c 5 ros2 launch realsense2_camera rs_launch.py enable_color:=false $PROFILE_ARGS enable_infra1:=false enable_infra2:=false \
  depth_module.depth_profile:=640x480x30 initial_reset:=false > "$TRACE/depth-camera-$(date +%Y%m%d-%H%M%S).log" 2>&1 &
CAM=$!
cd "$HOME/foothold-policy-1122/run"
PYTHONPATH="$HOME/foothold-policy-1122/run:$PYTHONPATH" nice -n 5 python3 -m foothold_agent.policy.depth_health --out ../trace &
HEALTH=$!
seen=0; zero=0; t=0
while kill -0 $HEALTH 2>/dev/null && kill -0 $CAM 2>/dev/null; do
  sleep 1; t=$((t + 1))
  read -r n badlat _ < <(depth_status)   # 세 번째 칸 (paused) 은 버림 · 두 칸만 받으면 badlat 이 「1 -」 가 됨 (Codex 5 차)
  # 12/04 팀장: 스캔 중에는 건강 기록이 깊이를 받지 않는다 (/tmp/foothold-scan-active, 에이전트가 5 초마다 새로 찍음).
  # 그동안 0 장 · 첫 장 기다림 · 지연을 카메라 고장으로 세지 않는다. 30 초 넘은 파일은 무시 (에이전트가 죽은 경우).
  scan_at=$(stat -c %Y "$SCAN_FILE" 2>/dev/null || echo 0); scan_age=$(( $(date +%s) - scan_at ))
  if [ "$scan_age" -ge -5 ] && [ "$scan_age" -le 30 ]; then
    if [ -n "$COLOR" ] && [ $color_on = 0 ] && [ ! -e "$COLOR_FAILED" ]; then
      echo "depth: 앱 스캔 녹화 → 컬러 켬 ($COLOR · USB ${SPEED})"
      touch "$COLOR_FAILED"   # 확인 전까지는 실패로 둔다: 켜다 노드가 죽으면 재시작 뒤 다시 켜지 않음
      color_on=1; color_t=0; color_seen=0
      color_set true || color_off "컬러 켜기 거부"
    elif [ $color_on = 1 ]; then
      color_t=$((color_t + 1))
      if [ $((color_t % COLOR_CHECK_S)) = 0 ]; then
        if ! heard "$NODE/depth/camera_info"; then color_off "깊이 끊김"
        elif heard "$NODE/color/camera_info"; then color_seen=1; rm -f "$COLOR_FAILED"
        elif [ $color_seen = 1 ] || [ $color_t -ge "$COLOR_START_S" ]; then color_off "컬러 안 옴"
        fi
      fi
    fi
    zero=0; badn=0; t=0; continue
  fi
  rm -f "$COLOR_FAILED"
  if [ $color_on = 1 ]; then color_check_off; color_on=0; echo "depth: 스캔 끝 → 컬러 끔 (깊이 단독)"; fi
  if [ "$n" -gt 0 ]; then seen=1; zero=0; else zero=$((zero + 1)); fi
  # 11/24 팀장: 시계가 카메라보다 늦게 맞춰져 지연이 터무니없으면 (음수 · 0.5 초 넘음) 5 초 이어질 때 카메라를 다시 켬.
  # START (우리 모드) 중에는 다시 켜지 않음 (걷는 중 깊이가 몇 초 끊기지 않게 · 기록만 남음).
  if [ "${badlat:-0}" = 1 ] && [ ! -e /tmp/foothold-start-active ]; then badn=$((${badn:-0} + 1)); else badn=0; fi
  if [ "${badn:-0}" -ge 5 ]; then echo "depth: 지연 값이 5 초 이어 터무니없음 (시계 어긋남) → 다시 켬"; exit 1; fi
  if [ $seen = 1 ] && [ $zero -ge 10 ]; then echo "depth: 10 초 이어 0 장 → 다시 켬"; exit 1; fi
  if [ $seen = 0 ] && [ $t -ge $FIRST_FRAME_S ]; then echo "depth: ${FIRST_FRAME_S} 초 동안 한 장도 없음 → 다시 켬"; exit 1; fi
done
echo "depth: 카메라 또는 기록이 끝남 → 다시 켬"; exit 1
