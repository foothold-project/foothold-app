#!/bin/bash
# AME-2 다리를 저수준 AME-2 일 때만 켜기 (팀장 12/08 20:29 · 가지 fix/ame2-bridge-ondemand).
# Jetson 에서 돌림. 차례: demo1405b-pre.sh → demo1405b-install.sh → 이 파일 → demo1405b-post.sh
#   (post 의 덧붙임 비교는 foothold-robot 덧붙임 하나 (zzzz-ame2-bridge-ondemand-1208.conf) 가 더 있다고 나온다. 그것만이면 정상)
# 하는 일 (로봇 명령 · 서비스 끄기 · 켜기 없음, 파일과 daemon-reload 만):
#   1. 새 에이전트가 깔렸는지 본다 (ame2_bridge_service.py 없으면 멈춤: 옛 에이전트에 Wants 만 빼면 12/07 21:01 「AME-2 안 바뀜」 이 다시 남)
#   2. 12/07 21:39 덧붙임 foothold-policy-cpp.service.d/zzzz-ame2-bridge-wants-1207.conf 를 백업 폴더로 옮긴다 (실행기와 함께 늘 켜지던 것)
#   3. 에이전트 덧붙임 foothold-robot.service.d/zzzz-ame2-bridge-ondemand-1208.conf (FH_AME2_BRIDGE_SERVICE) 를 둔다
#   4. daemon-reload. 에이전트는 post.sh 가 켤 때 새 설정을 읽는다. 이미 켜진 다리는 새 에이전트가 AME-2 가 아니면 3 초 뒤 끈다.
# 되돌림: 백업의 zzzz-ame2-bridge-wants-1207.conf 를 제자리로, zzzz-ame2-bridge-ondemand-1208.conf 지우고 daemon-reload · restart foothold-robot
# 기록 ~/Downloads/demo1405b/ame2-ondemand.log
set -u; B=~/Downloads/demo1405b; mkdir -p $B; exec > >(tee -a $B/ame2-ondemand.log) 2>&1
U=~/.config/systemd/user
WANTS=$U/foothold-policy-cpp.service.d/zzzz-ame2-bridge-wants-1207.conf
ENVF=$U/foothold-robot.service.d/zzzz-ame2-bridge-ondemand-1208.conf
BRIDGE=foothold-ame2-bridge-1202
echo "ame2-ondemand $(date +%T)"
ls ~/foothold-robot/venv/lib/python3*/site-packages/foothold_agent/go2_direct/ame2_bridge_service.py >/dev/null 2>&1 \
  || { echo "STOP: 깔린 에이전트에 ame2_bridge_service.py 없음 (설치 먼저 · 덧붙임은 그대로 둠)"; exit 2; }
systemctl --user cat $BRIDGE.service >/dev/null 2>&1 || { echo "STOP: $BRIDGE 단위 없음"; exit 3; }
BK=$B/ame2-ondemand-backup-$(date -u +%Y%m%dT%H%M%SZ); mkdir -p $BK
if [ -f "$WANTS" ]; then cp -a "$WANTS" $BK/ && cmp "$WANTS" $BK/$(basename $WANTS) && rm "$WANTS" && echo "wants dropin moved -> $BK"; else echo "wants dropin already absent"; fi
mkdir -p $(dirname $ENVF)
cat > $ENVF <<EOF
# 12/08 20:29 팀장: AME-2 다리는 저수준 AME-2 일 때만 (에이전트가 켜고 끔 · go2_direct/ame2_bridge_service.py). 되돌림: ame2-ondemand-1208.sh 머리
[Service]
Environment=FH_AME2_BRIDGE_SERVICE=$BRIDGE
EOF
systemctl --user daemon-reload
echo "policy-cpp Wants: $(systemctl --user show foothold-policy-cpp -p Wants --value | tr ' ' '\n' | grep -c $BRIDGE) (0 이어야 함)"
echo "agent env: $(systemctl --user show foothold-robot -p Environment --value | tr ' ' '\n' | grep -c FH_AME2_BRIDGE_SERVICE=$BRIDGE) (1 이어야 함)"
echo "bridge now: $(systemctl --user is-active $BRIDGE) (새 에이전트가 뜬 뒤 AME-2 가 아니면 몇 초 안에 inactive)"
echo "ame2-ondemand-done $(date +%T)"
