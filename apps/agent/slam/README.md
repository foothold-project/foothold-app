- 분류: 로봇 쪽 SLAM 설정 (Point-LIO 실시간 · Go2 X 내장 L2)
- 작성: Claude 세션 (오흥재 지시, app-lx) · 2026-11-29
- 근거: 11/19 Go2 X 녹화 `go2x_raw/20261119-0520-room-walk-full` 재생 · `slam_poc` 보정 (11/19~11/20) · `research_notes/Go2 순정 L2 SLAM 방법/`
- 요지: `/utlidar/cloud` + `/utlidar/imu` 로 Point-LIO 를 돌리는 설정 한 벌. 실행 값까지 YAML 하나에 담았고 녹화 재생으로만 확인했다
- 상태: 녹화 재생 확인 · 실기 (Jetson) 실행 미확인

# Point-LIO 설정 (Go2 X 내장 L2)

| 파일 | 내용 |
|---|---|
| `point_lio/go2_l2_utlidar.yaml` | Point-LIO 전체 값. 토픽 `/utlidar/cloud` · `/utlidar/imu`, 출력 frame `pointlio_odom` / `pointlio_body` |
| `point_lio/go2_l2.launch.py` | 위 YAML 만 읽어 `point_lio/pointlio_mapping` 하나를 띄운다. 로봇 명령은 내지 않는다 |

Point-LIO 패키지는 [dfloreaa/point_lio_ros2](https://github.com/dfloreaa/point_lio_ros2) `a8e2d0d` (ROS 2 이식판) 를 썼다. 로컬 빌드: `/home/jay/data/slam_poc/ws_pl`.

## 축 · 외부 보정 (extrinsic)

- L2 는 머리 아래에 뒤집혀 달렸다. `extrinsic_R` 은 라이다 점을 IMU 틀로 옮기는 회전 (Point-LIO 의 R_L_I) 이고 11/19 녹화로 잰 값이다 (`slam_poc/tools/calib_imu_lidar.py`): 선 자세 정지 구간의 IMU 중력 방향과 라이다 바닥 법선으로 roll·pitch 를, 걷는 구간 ICP 이동 방향과 Go2 odom 이동 방향으로 yaw 를 맞췄다. 결과는 회전축 (0.999, −0.002, 0.051) 둘레 171.0° (거의 x 축 둘레 뒤집기, 행렬은 YAML).
- `extrinsic_T` 는 Unitree 표준 L1/L2 설정의 IMU-라이다 거리 `[0.007698, 0.014655, -0.00667]` 를 그대로 썼다 (L2 실측 아님 · 미확인).
- CMU `transform_everything.py` 의 Rx(π)+15.1° 변환과 가속도 지우기는 쓰지 않는다. 11/19 녹화에서 IMU 는 위가 +z 로 나온다 (아래 표).
- GLIM 쪽 `T_lidar_imu` (apps/server/slam/glim_go2_l2/config_sensors.json) 도 같은 보정에서 나온 값이다.

## 11/19 녹화 재생으로 잰 값 (2026-11-29)

녹화 `20261119-0520-room-walk-full` (330 s, `/utlidar/cloud` 2,169 · `/utlidar/imu` 35,191 메시지). 처음 62 초는 Go2 odom 이동 0.1 mm 인 정지 구간이다.

| 항목 | 값 |
|---|---|
| IMU 정지 평균 가속도 (0~62 s) | (0.365, 0.001, **+9.806**) m/s², 크기 9.813 → 위가 +z, 부호 뒤집기 불필요 |
| IMU 자이로 정지 바이어스 | (0.441, 0.031, −0.029) °/s |
| IMU 수신율 | 238 Hz (`imu_time_inte: 0.004` 와 맞음) |
| 시간 · `/utlidar/imu` 머리 시각 − bag 수신 시각 | 로봇 시계가 Jetson 보다 0.0885 s 앞섬 (p5~p95 0.0876~0.0886) |
| 시간 · `/utlidar/cloud` | 머리 시각 = 스캔 시작. 수신 − 머리 = −0.0205 s → 같은 로봇 시계 |
| Point-LIO 정지 62 s 동안 위치 변화 | 끝 5.2 cm · 최대 13.1 cm (발산 없음) |
| Point-LIO 전체 140.7 s | 시작-끝 5.06 m (Go2 odom 1.145 m), 길이 28.4 m (Go2 odom 5.22 m) → 걷는 구간 표류 큼 |
| GLIM (같은 녹화, 후처리) | 시작-끝 1.43 m (Go2 odom 1.148 m), 정지 62 s 동안 끝 2.1 cm · 최대 7.2 cm, 단 64~101 s 정지 구간에서 1.35 m 튐 |
| Point-LIO CPU · 메모리 (이 PC i7 재생) | CPU 33.9 s / 140 s, 최대 RSS 255 MB |

`use_imu_as_input` 를 기본값 (true) 으로 두면 같은 녹화에서 64 초 만에 8.7 km 로 발산했다. 그래서 예제 launch 가 덮어쓰던 실행 값을 YAML 에 고정했다. `init_map_size 20000` 은 첫 50 초 출력이 없어 걷기 구간을 놓쳤고 나아지지 않아 10 으로 둔다.

## 로봇에서 녹화 · 올리기

- 원본 녹화: `FH_MAPPING_RAW_RECORD_ENABLED=true` (raw_recording.py). 3DGS 를 만들려면 `FH_MAPPING_RAW_EXTRA_TOPICS=/camera/camera/color/image_raw/compressed,/camera/camera/color/camera_info` 를 더한다 (최대 4 개).
- 저장 뒤 올리기: `python -m foothold_agent.mapping.raw_upload <session_id>` (FH_SERVER_URL · FH_ROBOT_ID · FH_AGENT_TOKEN). 끊기면 다시 실행하면 이어 올린다. 서버 처리는 `apps/server/SLAM-CONTRACT.md` 의 «후처리».
- 저장 버튼에서 자동으로 올리는 연결은 아직 없다 (미구현).
