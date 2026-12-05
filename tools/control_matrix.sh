#!/bin/bash
# 분류 · 조종 · 에이전트 변수 시험 행렬 다시 돌리기 (배포 전 · 뒤에 mai 가 돌림)
# 작성 · 2026-12-06 05:47~ Claude 작업자 (task_d0fb192236f0) · 가지 fix/control-matrix-0547
# 근거 · 팀장 12/06 05:46 「조종 관련쪽은 다양한 변수로 테스트 다 돌려서 절대 문제 없게. 에이전트도 마찬가지」
# 요지 · ① 에이전트 행렬 (모드 4 × 변수, go2_direct 가짜 SDK · 가짜 실행기) ② 기존 조종 · 리모컨 · 행동 · 모드 · 음성 시험
#        ③ 웹 자세 단추 규칙 ④ (고른 때만) 떠 있는 스택의 PC 로봇 탭을 Playwright 로 실제로 누름. 결과는 표 (md) 하나
# 상태 · 무거운 것은 bg.slice 로. 8830 · 5195 · 실기에는 아무것도 보내지 않는다 (④ 는 BASE 로 준 스택에만)
#
# 쓰기:
#   tools/control_matrix.sh [결과폴더]
#   UI=1 BASE=http://127.0.0.1:19732 ACCOUNTS=<계정 env 파일> tools/control_matrix.sh [결과폴더]
#     ④ 는 시뮬 로봇이 하나 떠 있는 스택에서만. 계정 값은 파일에서 읽고 출력하지 않는다.
# 환경: AGENT_PY (에이전트 시험 python) · SERVER_PY (서버 시험 python) · NODE_PW (playwright-core index.mjs 자리)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-/home/jay/data/foothold/control-matrix-$(date +%m%d-%H%M)}
mkdir -p "$OUT"
AGENT_PY=${AGENT_PY:-/home/jay/mai/wt/foothold-app/barracuda/apps/agent/.venv/bin/python}
SERVER_PY=${SERVER_PY:-/home/jay/mai/wt/foothold-app/app-lx-localstack-1121/apps/server/.venv/bin/python}
RUN="systemd-run --user --slice=bg.slice --scope -q --"
command -v systemd-run >/dev/null || RUN=""

# ① ② 에이전트: 칸 이름은 시험 이름 · 매개 (모드 · 변수)
AGENT_TESTS=(
  tests/test_control_matrix_0547.py            # 모드 4 × 정상 · 앱 STOP · 끊김 3 · 30 s · 서버 · 에이전트 재시작 · 3104 · 1 s 지연 · 다른 사용자 · 두 입력
  tests/test_no_auto_latch_1206.py             # 사람 STOP 만 잠금 · 켜짐 · 서버 재시작 자동 풀림 · 리모컨 쥔 동안
  tests/test_go2_nonhuman_stop_flood_1206.py   # StopMove 폭주 없음 · 첫 3104 에서 멈춤
  tests/test_go2_reconnect_scene_0100.py       # 끊김 0.5~60 s · 다른 조종권자 · 사람 STOP 뒤 끊김
  tests/test_go2_input_gap.py                  # 입력 공백 · 링크 시간 초과 잠금 없음
  tests/test_go2_remote_priority.py            # 손 리모컨이 이김 (앱 STOP 중에도)
  tests/test_go2_remote_yield.py tests/test_go2_remote_quiet.py
  tests/test_remote_control_notice.py          # 「리모컨을 사용하여 조종 중입니다」 처음 한 번
  tests/test_go2_chain.py                      # 행동 일곱 (순정 · START · AME-2) · 앉음 · 엎드림에서 먼저 일어서기
  tests/test_go2_actions.py tests/test_go2_posture.py tests/test_go2x_sitting.py tests/test_go2x_lying.py
  tests/test_go2_gait.py tests/test_go2_gait_ame2.py   # 모드 전환 (앱 · 리모컨)
  tests/test_go2_start_input.py                # START 키보드 · 실행기
  tests/test_go2_allowed_states.py             # 순정 Classic 2010 · Sports 100 상태값에서 걸음
  tests/test_go2_stop_confirm.py tests/test_go2_standing_stop.py tests/test_go2_resting_stop.py
  tests/test_go2_goal.py tests/test_mujoco_goal.py      # 「X 로 가」 목표 (go2 · MuJoCo)
  tests/test_teleop_sim.py tests/test_phone_drive_modes.py   # 시뮬 손 조종 · 폰 조이스틱
  tests/test_voice_go2.py tests/test_voice_wire.py tests/test_voice_cues.py tests/test_voice_gait_cues.py
)
( cd "$ROOT/apps/agent" && PYTHONPATH="$ROOT" $RUN "$AGENT_PY" -m pytest -q -p no:cacheprovider \
    --junitxml="$OUT/agent.xml" "${AGENT_TESTS[@]}" > "$OUT/agent.log" 2>&1 ) &
A=$!

# ② 서버: 음성 STOP · 음성 자세 · 음성 이동 · 조종권 (서버 시험은 자체 DB 고정물)
SERVER_TESTS=(tests/test_agent_voice.py tests/test_voice.py)
( cd "$ROOT/apps/server" && PYTHONPATH="$ROOT" $RUN "$SERVER_PY" -m pytest -q -p no:cacheprovider \
    --junitxml="$OUT/server.xml" "${SERVER_TESTS[@]}" > "$OUT/server.log" 2>&1 ) &
S=$!

# ③ 웹: 자세 단추 (앉은 채 앉기 = 일어섬 · 엎드림 토글) · 폰 · PC 조종 화면
( cd "$ROOT/apps/web" && $RUN npx vitest run src/tests/situnknown.test.tsx src/tests/drive.test.tsx \
    src/tests/control.test.tsx src/tests/controls.test.tsx src/tests/cmdpump.test.ts --reporter=junit \
    --outputFile="$OUT/web.xml" > "$OUT/web.log" 2>&1 ) &
W=$!
wait $A $S $W

# ④ PC 로봇 탭 실제 누름 (고른 때만)
if [ "${UI:-0}" = 1 ]; then
  BASE=${BASE:?BASE 필요} ACCOUNTS=${ACCOUNTS:?ACCOUNTS 필요} OUTDIR="$OUT" NODE_PW=${NODE_PW:-} \
    timeout 600 node "$ROOT/tools/control_matrix_ui.mjs" > "$OUT/ui.log" 2>&1
  echo "EXIT|$?" >> "$OUT/ui.log"   # 12/06 Codex 검수: 시작 실패 (계정 · 브라우저 · 스택) 도 끝 결과 실패로
fi

# 표
python3 - "$OUT" <<'PY'
import sys, pathlib, xml.etree.ElementTree as ET
out = pathlib.Path(sys.argv[1]); lines = ['# 조종 행렬 결과', '', '| 묶음 | 칸 (시험) | 결과 |', '|---|---|---|']
total = {'PASS': 0, 'FAIL': 0, 'SKIP': 0}
for part in ('agent', 'server', 'web'):
    f = out / f'{part}.xml'
    if not f.exists():
        lines.append(f'| {part} | (결과 파일 없음 · {part}.log 를 볼 것) | FAIL |'); total['FAIL'] += 1; continue
    for case in ET.parse(f).iter('testcase'):
        state = 'FAIL' if case.find('failure') is not None or case.find('error') is not None else 'SKIP' if case.find('skipped') is not None else 'PASS'
        total[state] += 1
        if part != 'web' or state != 'PASS':   # 웹은 수백 칸이라 통과는 수만
            lines.append(f"| {part} | {case.get('classname','').split('.')[-1]}::{case.get('name')} | {state} |")
ui = out / 'ui.log'
if ui.exists():
    rows, code = 0, None
    for row in ui.read_text().splitlines():
        if row.startswith('ROW|'):
            _, cell, expect, got, state = row.split('|', 4)
            rows += 1
            total['PASS' if state == 'PASS' else 'FAIL'] += 1
            lines.append(f'| PC 로봇 탭 | {cell} (기대: {expect}) → {got} | {state} |')
        elif row.startswith('EXIT|'):
            code = row[5:]
    if code != '0' or rows == 0:   # 시작 실패 · 중간 죽음 · 칸 0 은 통과가 아님
        total['FAIL'] += 1
        lines.append(f'| PC 로봇 탭 | 검사 실행 (끝 코드 {code} · 칸 {rows}) · ui.log 를 볼 것 | FAIL |')
lines[1] = f"통과 {total['PASS']} · 실패 {total['FAIL']} · 건너뜀 {total['SKIP']}"
(out / 'MATRIX.md').write_text('\n'.join(lines) + '\n')
print(lines[1]); print(out / 'MATRIX.md')
sys.exit(1 if total['FAIL'] else 0)
PY
