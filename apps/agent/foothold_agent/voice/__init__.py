"""A24 로봇 이름 부르기 음성: 「헤이 <이름>」 → 대답 → 한 마디 → 서버 받아쓰기 → 로봇 안 조종 규칙대로 실행."""
import collections

# 음성 목표 이동 (「N미터 전진」, frame body) 이 실패로 끝난 까닭. 목표 쪽 (mujoco_bridge · go2_direct goal.py) 이 넣고
# 음성 runner 알림 실이 꺼내 짧게 대답한다 (12/05 21:16 조정 「못 갈 때도 대답」). 같은 프로세스 안에서만.
GOAL_FAILS = collections.deque(maxlen=4)
