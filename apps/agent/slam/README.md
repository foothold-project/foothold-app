- 분류: 로봇 쪽 SLAM 설정 (Point-LIO 실시간 · Go2 X 내장 L2)
- 작성: Claude 세션 (오흥재 지시, app-lx) · 2026-11-29
- 근거: 11/19 Go2 X 녹화 `go2x_raw/20261119-0520-room-walk-full` 재생 · `slam_poc` 보정 (11/19~11/20) · `research_notes/Go2 순정 L2 SLAM 방법/`
- 요지: `/utlidar/cloud` + `/utlidar/imu` 로 Point-LIO 를 돌리는 설정 한 벌. 실행 값까지 YAML 하나에 담았고 녹화 재생으로만 확인했다
- 상태: 녹화 재생 확인 · Jetson 앉은 자세 녹화 재생 확인 · 실기 걷기 미확인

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
| GLIM (같은 녹화, 후처리) | 시작-끝 1.43 m (Go2 odom 1.148 m), 정지 62 s 동안 끝 2.1 cm · 최대 7.2 cm, 단 64~101 s 정지 구간에서 0.5~1.9 m 흐름 (63 s 에 일어선 직후 과도 상태 · 서버가 일어선 뒤 1.5 s 부터 자르면 0.12 m) |
| Point-LIO CPU · 메모리 (이 PC i7 재생) | CPU 33.9 s / 140 s, 최대 RSS 255 MB |

`use_imu_as_input` 를 기본값 (true) 으로 두면 같은 녹화에서 64 초 만에 8.7 km 로 발산했다. 그래서 예제 launch 가 덮어쓰던 실행 값을 YAML 에 고정했다. `init_map_size 20000` 은 첫 50 초 출력이 없어 걷기 구간을 놓쳤고 나아지지 않아 10 으로 둔다.

## 11/29 설정 비교 (녹화 재생, 0.5 배속 · 같은 설정 두 번이 소수 셋째 자리까지 같음)

1 배속으로 10 개를 동시에 돌린 값은 부하로 메시지가 빠져 흔들렸으므로 (base 5.05 → 6.97 m) 버렸다. 아래는 0.5 배속 값이다.

| 설정 (나머지는 이 YAML) | 0520 걷기 끝점 (odom 1.14 m) | ATE RMSE | 0520 앉음 62 s 최대 이동 | Jetson 앉음 179 s 최대 이동 |
|---|---|---|---|---|
| Jetson 서비스 voxel10.yaml (extrinsic_R 단위 행렬, 나머지 같음) | 51.57 m | 11.11 m | 0.13 m | 0.097 m |
| 우리 R · lidar_meas_cov 0.01 | 5.05 m | 1.18 m | 0.13 m | 0.096 m |
| 우리 R · lidar_meas_cov 0.005 | 6.78 m | 1.43 m | 0.14 m | 0.14 m |
| **우리 R · lidar_meas_cov 0.003 (채택)** | **3.85 m** | **0.86 m** | **0.13 m** | **0.15 m** |
| 우리 R · lidar_meas_cov 0.001 | 1.95 m | 0.43 m | 0.24 m | 0.27 m |
| 우리 R · extrinsic_T 0 | 5.90 m | 1.39 m | 0.13 m | 미측정 |
| 우리 R · time_lag_imu_to_lidar +0.0885 | 96.8 m | 12.9 m | 0.12 m | 미측정 |
| 우리 R · time_lag_imu_to_lidar −0.0885 | 25.4 m | 4.59 m | 0.10 m | 미측정 |
| 우리 R · imu_meas_acc_cov 2.0 | 4.77 m | 1.12 m | 0.13 m | 미측정 |
| 우리 R · imu_meas_omg_cov 0.01 | 11.4 m | 2.66 m | 0.14 m | 미측정 |
| 우리 R · satu_acc 60 | 4.84 m | 1.17 m | 0.13 m | 미측정 |
| 우리 R · blind 0.8 | 4.77 m | 1.14 m | 0.13 m | 미측정 |

- R: 걷기에서 단위 행렬은 발산하고 우리 R 은 아니다. 앉은 자세는 회전이 없어 두 R 이 구분되지 않는다. 근거는 걷기 녹화 **하나** (0520) 뿐이다.
- lidar_meas_cov: 기준은 «걷기 끝점이 줄고 앉은 자세 흔들림 0.15 m 이하». 0.003 은 0520 앉음 0.127 m, Jetson 앉음 녹화 0.154 m (20 개마다 뽑으면 0.146 m) 로 경계에 걸친다. 0.005 는 흔들림은 0.14 m 로 통과하지만 걷기가 0.01 보다 나빠 버렸다. 값 사이가 단조롭지 않아 (0.01 → 5.05, 0.005 → 6.78, 0.003 → 3.85, 0.001 → 1.95 m) 녹화 하나로는 잡음이 크다. 사람이 있을 때 걷는 녹화로 다시 고른다.
- 시각 보정은 0 이 맞다 (±0.0885 둘 다 크게 나빠짐). 포화 · 가속도 잡음 · blind 는 거의 영향이 없다.
- Jetson 의 지금 서비스 (`foothold-pointlio`, voxel10.yaml) 는 R 이 단위 행렬이다. 앉은 자세에서는 문제가 보이지 않지만 걸으면 이 녹화 기준으로 발산한다. 서비스 교체는 실기 작업이라 하지 않았다.

## 로봇에서 녹화 · 올리기

- 원본 녹화: `FH_MAPPING_RAW_RECORD_ENABLED=true` (raw_recording.py). 기본으로 `/utlidar/cloud` · `/utlidar/imu` · `/utlidar/robot_odom` 에 앞 카메라(D435i 컬러) `/camera/camera/color/image_raw/compressed` · `/camera/camera/color/camera_info`, 그 시각 로봇 Point-LIO 자세 `/aft_mapped_to_init` 를 함께 녹화한다 (3DGS 입력). 컬러는 depth.sh 가 앱 스캔 녹화 중 (`/tmp/foothold-scan-active`) 에만 켠다: USB3 1280x720x15 · USB2 640x480x15, 컬러가 안 오거나 깊이가 끊기면 그 스캔 동안 깊이 단독 (`FH_D435I_COLOR_PROFILE=` 빈 값이면 컬러 안 씀). `FH_MAPPING_RAW_EXTRA_TOPICS` 로 카메라 토픽을 바꾸고 (최대 4 개), 빈 값이면 카메라를 녹화하지 않는다. 카메라 노드가 컬러를 내지 않으면 (`enable_color:=false`) 그 토픽은 비어 있다.
- 저장 뒤 자동 올리기: `FH_MAPPING_RAW_UPLOAD_ENABLED=true` 이면 저장 요청 뒤 bag 이 닫히는 대로 올린다 (3 번 재시도, 실패해도 bag 은 남는다). 기본 녹화 토픽에 `/utlidar/robot_odom` 이 들어 있어 서버가 일어선 순간을 찾아 GLIM 입력을 그 뒤 1.5 s 부터 자른다.
- 손으로 올리기: `python -m foothold_agent.mapping.raw_upload <session_id>`. 에이전트와 같은 설정 (FOOTHOLD_AGENT_WS_URL · FOOTHOLD_AGENT_TOKEN · FOOTHOLD_ROBOT_ID) 을 쓴다. 끊기면 다시 실행하면 이어 올린다. 서버 처리는 `apps/server/SLAM-CONTRACT.md` 의 «후처리».
