# 지도 만들기 계약 (fh-agent/2, REST fh-api/1)

화면 문구는 «지도 만들기», «지도 저장», «취소». API의 slam 이름은 화면에 표시하지 않는다.
타입 정본은 apps/contracts/models.py (MappingStart/Action/Progress/Preview), 생성 TS를 사용한다.

## 화면 REST

모든 경로 앞에 `/api/v1`. 기존 로그인/CSRF 사용. 요청자는 같은 조직의 **총괄(ORG_ADMIN) 또는 운영자(OPERATOR)**
누구나다. 로봇 담당이 아니어도 시작 · 저장 · 취소 · 다시 처리를 할 수 있다(팀장 2026-11-30 13:22). 잠긴 · 보관된
계정, 다른 조직은 403 `FORBIDDEN`. 시작한 사람과 로봇은 `mapping_sessions.owner_id` · `robot_id` 에 남는다.
실기 로봇, REAL 장소·HUMAN 층만 가능 (422 MAPPING_REAL_ONLY), 휴지통 자원 거부(409 RESOURCE_ARCHIVED).
시작 거부: 연결 없음 409 `ROBOT_OFFLINE`, 임무 중 409 `RUN_ACTIVE`(끝나지 않은 run 또는 로봇이 알린 reported_run),
이미 스캔 중 409 `MAPPING_ACTIVE`.

- `POST /robots/{id}/slam/start` body `{floor_id}` → 202 MappingProgress.
- `POST /robots/{id}/slam/save` body `{session_id}` → 202 MappingProgress.
- `POST /robots/{id}/slam/cancel` body `{session_id}` → 200 MappingProgress.
- `GET /robots/{id}/slam` → MappingProgress 또는 null. **화면은 1초 간격으로 조회**한다.
  담당자만 조회 가능하며 응답은 Cache-Control: private, no-store.

start/save는 연결된 agent 필요(409 ROBOT_OFFLINE). 로봇당 RUNNING/SAVING/FAILED 세션 하나.
중복 start는 409 MAPPING_ACTIVE. save는 RUNNING/FAILED에서 허용하며 SAVING/SAVED 중복은
현재 응답 반환(재업로드 없음). 세션 불일치 409 MAPPING_SESSION_MISMATCH.
담당자가 바뀌면 새 담당자는 이전 작업을 취소한 뒤 새로 시작할 수 있다.
cancel은 SAVED이면 409 MAPPING_STATE_CONFLICT, CANCELLED 재요청은 같은 결과.
SAVING 중 취소는 허용하며 이후 업로드는 거부한다. 점군 수신·변환은 조종권과 무관하다.

## agent 프레임 및 저장

서버 → agent: `{t:'slam',op:'start'|'save'|'cancel',session_id,floor_id}`.
REST에서 권한·연결·세션을 검증한 프레임만 송신한다. 일반 agent 제어 제한을 해제하지 않는다.
agent → 서버: `AgentMappingUpdate` = `{t:'slam.update', ...MappingProgress}`.
전송은 agent Bearer 토큰으로 `POST /agent/robots/{id}/slam/{session_id}/progress` (202).
기존 제어 WS/배포의 4096-byte 제한을 늘리지 않기 위해 별도 bounded HTTP로 보낸다.
WS slam.update도 4096 byte 이하인 경우 수용하지만 기본 agent는 HTTP를 사용한다.
RUNNING/SAVING/FAILED/CANCELLED 보고만 반영하며 SAVED는 서버 저장 트랜잭션만 결정한다.
현재 세션·층과 일치해야 한다. 1초 간격, JSON UTF-8 **64 KiB 이하**.
모든 agent WS 메시지의 4096 byte 상한은 유지한다. 서버 진행 보고는 지도 생성·명령 실행 권한을 주지 않는다.

미리보기: `{resolution,cells:[[ix,iy],...],robot:[x,y,yaw]|null,path:[[x,y],...]}`.
미터·라디안, XY 위에서 보기, cells는 resolution 단위 격자 인덱스.
이번 작업의 odometry 좌표계이며 저장된 층 지도 위에 곧바로 겹치지 않는다.
저장할 때의 좌표 이동은 VoxelMapSummary.source_translation에 기록된다(이후 위치 찾기는 별도 단계).
최대 2000칸/256경로점. 넓어지면 해상도를 낮추며 경로를 균등 추출한다.
벽 높이의 점을 위에서 투영한다. free/unknown 판정 없는 관측점 그림이며 주행 가능 판정이 아니다.
`distance_m`, `point_count`, `elapsed_s`, `error_code`, 쉬운 한국어 `reason` 포함.
`map_version_id`/`terrain_id`는 SAVED에서 새 지도/연결 지형을 가리킨다.
SAVED의 point_count는 저장한 PCD의 실제 점 수다(계약 최대 500만, 현재 agent 누적 한도 200만).

agent는 Bearer **agent 토큰**으로
`POST /agent/robots/{id}/slam/{session_id}/point-cloud` 에 binary XYZ PCD raw body를 전송한다.
50 MiB 제한(기존 voxel-maps 동일), SAVING 세션·robot·floor·시작 당시 담당자와 지도 기준 판에 묶인다.
성공 201 VoxelMapImport, 이미 SAVED이면 저장된 같은 응답(지도 중복 생성 없음).
변환/저장 실패 → FAILED + 이유, 로컬 누적 및 PCD 유지, 다시 지도 저장 가능.
승인 지도 판이 시작 후 바뀌면 409 STALE: 취소 후 다시 시작한다.
새 판은 HUMAN/APPROVED/source=SLAM, 기존 판과 #333의 연결 증명은 보존한다.
원본·raster·voxel·연결 지형 저장은 기존 voxel_maps 파이프라인을 공유한다.

## 연결 끊김과 장비 입력

연결 끊김/서버 liveness 상실 시 누적을 멈추고 FAILED/LINK_LOST.
재연결 시 자동 재개하지 않는다. 같은 프로세스의 누적을 **저장하거나 취소**할 수 있다.
프로세스 재시작 후 자동 복구는 이번 범위 밖이며 로컬 PCD는 저장 실패 시 남는다.
늦은 보고로 SAVING/SAVED/CANCELLED를 되돌리지 않는다. 서버 재시작 뒤 RUNNING은
agent 재접속의 LINK_LOST 보고 또는 다음 저장 요청으로 정리한다.

방식: 로봇 odometry(position + IMU quaternion)로 좌표 변환 후 5 cm voxel 누적.
각 스트림 timestamp는 독립적으로 단조 증가를 확인하고, 서로 다른 시계 원점을 가정해
노트북 수신 시각이 250ms 이내인 최신 위치와 점군을 맞춘다(원천 시각 동일 원점 추정 안 함).
루프 닫기/ICP/scan deskew 없음. 장거리 드리프트·빠른 회전·시각 불일치가 품질을 제한한다.
선택 이유는 기존 go2-readonly와 같은 NumPy 고정판만으로 구성해 별도 정합기 빌드 없이
x86_64 cp310 wheel을 오프라인 설치 파일에 넣을 수 있기 때문이다.
새 optional `slam = [numpy==1.26.4]`: cp310 manylinux x86_64 wheel 다운로드 확인.
**설치 파일 작업자는 slam 묶음을 포함할 것.** 이 작업은 설치 파일을 수정하지 않는다.

SDK 정본 커밋 `unitree_sdk2_python@814556d15970dd2ecf1c9984e845ca02ab07e206`:
- 이 저장소 `apps/agent/foothold_agent/go2_readonly/sdk.py`: 기존 `rt/sportmodestate` 구독을 공유.
  고정 SDK Go2 예제에는 해당 토픽 문자열이 없으므로 SDK에서 확인했다고 주장하지 않는다.
- `unitree_sdk2py/idl/unitree_go/msg/dds_/_SportModeState_.py`: position, imu_state quaternion, stamp.
- `unitree_sdk2py/idl/sensor_msgs/msg/dds_/_PointCloud2_.py` 및 `_PointField_.py`: binary 레이아웃.
**이 고정 SDK에는 라이다 점군 topic 이름 예제가 없다.** 이름을 기억으로 기본 설정하지 않는다.
기준 커밋 `83dafea`의 `apps/agent/foothold_agent/go2_direct/sdk.py:103` 관측 경로의
`rt/utlidar/cloud` / PointCloud2_를 기본으로 재사용한다.
`FH_MAPPING_LIDAR_TOPIC` 하나로 topic을 덮어쓴다(L1/L2 교체).
Unitree 공식 `unitree_ros2@668d1ec5a05d1c38d3306bdca7d59f2ba3581a88/README.md:343-366`
에는 ROS 표시명 `utlidar/cloud`, frame `utlidar_lidar`가 확인된다(참고 소스만, ROS 실행/설치 없음).
같은 고정 ROS 소스 `example/src/src/read_low_state.cpp:47-50`은 IMU quaternion 순서를 qw/qx/qy/qz로 명시한다.
기본 허용 frame은 기존 관측 경로와 같은 utlidar_lidar/lidar_link.
다른 센서 frame은 `FH_MAPPING_LIDAR_FRAME`으로 덮어쓴다.
`FH_MAPPING_LIDAR_TO_BODY`(x,y,z,roll,pitch,yaw; m/rad)는 보정 덮어쓰기이며
기본은 영 변환이다. 센서 장착 오프셋/각도에 따른 벽 겹침은 실기 첫 검증 항목이다.
잘못된 frame은 FAILED/SENSOR_FRAME.
같은 초기화 DDS participant/NIC에서 ChannelSubscriber만 추가하며 publisher/RPC/이동 명령은 없다.


## 실기 첫 확인 (이번 작업에서 실행하지 않음)

1. 같은 전용 NIC에서 점군 topic/PointCloud2 frame, odometry 시각의 각자 단조 증가·노트북 수신 시차 확인.
2. 설치 파일의 slam extra 포함과 cp310 NumPy wheel 오프라인 설치 확인.
3. 담당 운영자 폰 조종 중 지도 만들기·미리보기 1초 갱신·벽 겹침/센서 장착 보정 확인.
4. STOP의 기존 경로/정지 지연이 그대로인지, 지도 작업의 SDK publisher/RPC가 없는지 확인.
5. 연결 단절 후 누적 정지, 재연결 후 저장 재시도·취소, 새 지도 판/연결 지형과 이전 판 보존 확인.
6. 긴 경로/회전 중 odometry 드리프트·deskew 미적용에 따른 실제 품질 확인 (루프 닫기 없음).

## 오류 코드 보충

화면은 서버/진행 보고의 한국어 `message`/`reason`을 표시하고, FAILED에서는 저장 재시도·취소를 제공한다.

| 코드 | 의미/처리 |
|---|---|
| MAPPING_CONFIG_REQUIRED, SENSOR_FRAME | topic/frame/보정 설정 또는 구독 실패. 연결 프로그램 설정 확인 후 취소/재시작 |
| MAPPING_DEPENDENCY | slam optional 묶음 미설치. 설치 파일에 포함 후 다시 연결 |
| SENSOR_UNAVAILABLE | 3초간 시각이 맞는 라이다·위치를 받지 못함. 기존 점은 보존 |
| LINK_LOST | 서버 연결 끊김. 같은 프로세스 재연결 뒤 저장/취소 |
| MAPPING_LIMIT, ODOMETRY_JUMP | 점 수 상한 또는 한 스캔 사이 2m 초과 위치 점프. 새 점 누적 중지, 보존한 지도 저장/취소 |
| MAPPING_EMPTY | 저장할 점 없음. 취소 후 새로 시작 |
| MAPPING_SESSION_LOST | 프로그램 재시작으로 메모리 누적 없음. 취소 후 새로 시작 (디스크 PCD 자동 재수입 없음) |
| STALE | 지도 기준 판 변경. 서버의 한국어 이유를 전달하며 취소 후 새로 시작 |
| MAPPING_FAILED, MAPPING_SAVE_FAILED | 누적/저장 실패. 만든 점은 보존, 저장 재시도/취소 |
| MAPPING_REPORT_TOO_LARGE | 진행 보고 64KiB 초과, agent가 축소해야 함 |
| INVALID_POINT_CLOUD, UPLOAD_TOO_LARGE, UPLOAD_TIMEOUT, UPLOAD_BUSY, FILE_STORAGE_ERROR, FILE_STORAGE_FULL | 기존 점 지도 형식·50MiB 상한·수신·변환·저장 오류, 원본 점은 노트북에 보존 |

실기 품질과 CPython 3.10에서의 실제 구동은 미검증이다. 자동 시험은 CPython 3.12에서
합성 자료·가짜 DDS/가짜 연결만 사용했다. x86_64 cp310 NumPy wheel은 내려받아 존재만 확인했다.

지도 만들기 중에는 층 휴지통 이동/완전 삭제를 거부한다(RESOURCE_IN_USE).
저장/취소 뒤 층을 완전 삭제하면 해당 지도 만들기 세션 기록도 함께 정리한다.

## 자동 검증 기록 (2026-11-12)

검증 환경은 CPython 3.12.3 / NumPy 1.26.4. 모든 DDS·로봇 출력은 fake이며
서버 시험은 private PostgreSQL·합성 파일만 사용했다. 실기/시뮬/데모/운영 배포는 실행하지 않았다.
`<python>`은 시험 가상환경의 Python이다. Orca가 상속한 loader 경로가 실기 입력 검증에
영향을 주지 않도록 agent 시험은 `env -u LD_LIBRARY_PATH -u CYCLONEDDS_URI -u CYCLONEDDS_HOME`으로 실행했다.

- 최종 agent 관련 221 PASS (지도 9 포함):
  `PYTHONPATH=apps/agent:. FH_TEST_PORT_RANGE=23000:23499 <python> -m pytest apps/agent/tests/test_mapping.py apps/agent/tests/test_go2_readonly.py apps/agent/tests/test_go2_drive_media.py apps/agent/tests/test_go2_server_drive.py apps/agent/tests/test_go2_direct.py apps/agent/tests/test_original_core.py apps/agent/tests/test_core_boundaries.py -q`
- 최종 server 지도/계약 20 PASS:
  `FH_TEST_PORT_RANGE=27000:27499 <python> -m pytest apps/server/tests/test_mapping.py apps/server/tests/test_contracts.py -q`
- 최종 server 수명·마이그레이션·연결 63 PASS:
  `FH_TEST_PORT_RANGE=24500:24999 <python> -m pytest apps/server/tests/test_mapping.py apps/server/tests/test_migrations.py apps/server/tests/test_resource_archive.py apps/server/tests/test_trash.py apps/server/tests/test_voxel_annotations.py -q`
- 앞선 voxel/권한/계약/왕복 영향 묶음 114 PASS:
  `FH_TEST_PORT_RANGE=24000:24499 <python> -m pytest apps/server/tests/test_mapping.py apps/server/tests/test_voxel_maps.py apps/server/tests/test_contracts.py apps/server/tests/test_migrations.py apps/server/tests/test_server_drive_blocked.py apps/server/tests/test_admin_no_real_control.py -q`
- `<python> apps/contracts/generate.py --check`: 생성물 289개 일치.
- 최종 agent 전체: `PYTHONPATH=apps/agent:. FH_TEST_PORT_RANGE=34000:34999 <python> -m pytest apps/agent/tests -q` → 2302 PASS, 20 FAIL, 1 SKIP.
  20개는 test_phone_policy_compat / test_phone_proportional / test_speed_1p5의 Node TS 추출 실패다.
  기준 83dafea의 세 파일에서도 동일한 20 FAIL, 115 PASS를 확인했으며 화면 소스·안전 기대값은 수정하지 않았다.
- Server ACK 단독 재실행: `test_phone_pass.py::test_real_ws_full_ack_queue_replays_and_switch_opens_only_after_atomic_commit`은 현재 코드/기준 83dafea에서 각각 1 PASS.


### 전체 서버 회귀 — 미통과

당시 코드(7a38541)를 고정하고 아래처럼 실행했다.
무작위 UUID를 매번 새로 생성하는 robot summary 두 사례는 병렬 수집 ID가 달라 별도 직렬 실행했다.

- `PYTHONPATH=/tmp:. FH_TEST_PORT_RANGE=30000:33999 <python> -m pytest apps/server/tests -q -n 4 -p rb_slam_test_ports --deselect=apps/server/tests/test_robots.py::test_rest_summaries_reflect_state_and_mask_other_owner`: **1536 PASS, 12 FAIL** (1548개).
- `FH_TEST_PORT_RANGE=35000:35499 <python> -m pytest apps/server/tests/test_robots.py::test_rest_summaries_reflect_state_and_mask_other_owner -q`: **2 PASS**.
- 합계 1550개를 실행했으며 **전체 통과라고 보고하지 않는다**. 보완 중 비고정 실행 결과는 최종 결과에 사용하지 않는다.

`rb_slam_test_ports`는 임시 시험 훅으로, 프로세스별 허용 loopback 범위만 나눴다(제품 코드/검사 기대값 변경 없음).
재현할 때 `/tmp/rb_slam_test_ports.py`에 아래 내용을 두면 된다.

```python
import os

def pytest_configure(config):
    worker = os.environ.get('PYTEST_XDIST_WORKER', '')
    if worker.startswith('gw'):
        first = 30000 + 1000 * int(worker[2:])
        os.environ['FH_TEST_PORT_RANGE'] = f'{first}:{first + 999}'
```

기준 83dafea 사본에서 `test_sim_orphan_worlds.py test_sim_pairs.py test_site_purpose.py -q`를
별도로 실행해 **4 FAIL, 27 PASS**를 재현했다. 근본 실패는 다음 네 사례다.

- test_sim_orphan_worlds::test_removed_world_archive_preserves_pairs_usage_history_and_is_repeatable (migration/sync 두 사례)
- test_sim_pairs::test_0027_pairs_repair_archive_preserve_and_audit
- test_site_purpose::test_purpose_migration_roundtrip_preserves_existing_assignment

`scenario_versions.auto_map_from_number`가 없는 과거 스키마에서 현재 ORM을 사용하는 문제가 보인다.
특히 마지막 사례는 낮춘 스키마에서 HTTP 요청 실패 시 최신 스키마 복구까지 도달하지 않아
후속 시험을 오염시킬 수 있다. 이 기존 이력/시험 문제 수정은 이번 지도 만들기 구현과 분리해야 한다.

나머지 실패의 재검사:

- 미디어 두 채널 사례는 현재 코드/기준 커밋에서 각각 단독 **1 PASS**.
- terrain 1·voxel annotation 2·zone 3 사례는 새 private DB에서 재실행 **6 PASS**.
- 창고 manager relay 사례는 `PYTHONPATH=apps/agent:.`를 보완한 재실행 **1 PASS**.
  전체 명령의 agent 경로 누락은 시험 환경 문제이며 제품 코드를 바꾸지 않았다.
- 위 여덟 사례 재검사는 통과했으나, 전체 회귀의 12개 실패 기록을 지우거나 PASS로 바꾸지 않는다.

결론: 새 기능 관련 묶음은 통과했으나 **기존 회귀 게이트는 미통과**다. 기준 실패 정리와
통합 재검증·다른 모델 안전 검토 후 합쳐야 하며, 실기 첫 확인은 별도로 남아 있다.


## dev f2628b4 병합 검증 (2026-11-12)

`git merge origin/dev`로 f2628b4를 합쳤다(rebase/force push 없음).
관측 전용 실행기에서 지도·뎁스 두 백그라운드 작업을 모두 시작하고 함께 취소·회수한 뒤
DDS 구독을 닫도록 충돌을 해결했으며, 가짜 작업으로 동시 수명을 확인하는 시험을 추가했다.

- agent: test_mapping / test_depth / test_depth_wire / test_go2_readonly /
  test_go2_drive_media / test_go2_server_drive / test_go2_direct / test_desktop_installer → **259 PASS, 2 SKIP**.
  선택적 ROS/Cyclone wire 비교 두 건은 환경 미구성으로 미실행했다. 합성 자료·가짜 DDS만 사용했다.
  임시 pytest socket 훅으로 loopback 동적 포트를 38000:38499로 제한하고 금지 포트 bind/connect를 차단했다.
- server: test_mapping / test_drive_media / test_contracts / test_robot_installer /
  test_robot_installer_build / test_voxel_maps / test_voxel_annotations /
  test_server_drive_blocked / test_admin_no_real_control → **173 PASS** (private PostgreSQL, 38500:38999).
- 추가 mapping 단독 재확인 **10 PASS**, `generate.py --check` **292개 일치**, staged diff 공백 검사 통과.
- 설치 포함 확인: `installer/build.py::project_groups`가 실제 pyproject의 `slam=[numpy==1.26.4]`를 읽고
  잠금 wheel의 같은 NumPy를 설치하며, `robot_installer.py::build_once`도 해당 pyproject를 포함한
  agent 디렉터리를 복사해 같은 빌더를 실행한다. 실제 설치 파일 빌드/배포는 이번에 실행하지 않았다.

이번 결과는 충돌 해소의 변경 영향 검사이며, 앞 절에 기록한 전체 회귀 실패를 삭제하거나
전체 회귀 통과로 바꾸지 않는다. 실기·실제 DDS·Gazebo·운영 서버 접촉은 하지 않았다.

## 현장 · 층 추가와 후처리 결과 게시 (A1, 2026-11-29)

- `POST /api/v1/sites` body `{name, region?, scan_plan?, sort_order?}` → 201 MapSite (기존). 현장 «추가».
- `POST /api/v1/sites/{site_id}/floors` body `{name, level}` → 201 MapFloor. 현장 «층 추가» 한 번 호출:
  현장의 첫 건물에 넣고, 건물이 없으면 현장 이름으로 만든다. 같은 건물에 같은 `level` 이 있으면
  409 `FLOOR_LEVEL_EXISTS`. SIM 현장은 409 `SIM_PLACE_BY_TERRAIN`.
- 지도 스캔은 기존 `POST /robots/{id}/slam/start` `{floor_id, name, source:'point_lio'}` · `save` · `cancel`.
  요청자는 같은 조직의 총괄 · 운영자 누구나(위 «화면 REST» 참조).
- «잠시 멈춤» `POST /robots/{id}/slam/pause` · «이어 하기» `POST /robots/{id}/slam/resume` body `{session_id}`
  → 200 MappingProgress (`paused` true/false). Point-LIO 세션(STARTING · RUNNING · UNKNOWN)만, 그 밖은 409
  `MAPPING_STATE_CONFLICT`, legacy 는 409 `MAPPING_PAUSE_UNSUPPORTED`, 연결 없으면 409 `ROBOT_OFFLINE`.
  같은 요청 반복은 같은 응답(새 명령 없음). 에이전트는 멈춤 동안 점을 더하지 않고 위치와 원본 녹화는 계속한다
  (서버 GLIM 이 끊기지 않은 bag 을 받도록). 저장 · 취소는 멈춤을 푼다.
- 후처리 job 이 DONE 이 되면 서버가 그 층의 **승인 지도 판**을 새로 만든다: 2D = `topview.png`
  (5 cm, ROS trinary 0/254/205, origin 은 `topview.json`), 3D = `points.glb` 를 판의 모형으로 붙인다.
  source `SLAM`, status `APPROVED`, `origin_kind` `FIELD_SCAN`, `point_count` = GLIM 원 점 수,
  `area_m2` = 빈 곳 + 벽 칸 면적. 층의 `approved_version_id` 가 바뀌고 `MAP_VERSION_APPROVED` 이벤트.
- 게시는 API 수명 동안 5 초마다 도는 감시기와 `GET /robots/{id}/slam/{sid}/post` 가 같이 한다
  (창을 닫아도 지도에 올라감). 한 시도에 한 판: 업로드 metadata `slam_post.key = <session>:<attempt>`
  로 이미 만든 판을 다시 찾는다. 다시 처리(retry)하면 새 시도로 새 판.
- `GET .../post` 응답 `map_version_id`: 게시된 판 id (없으면 null). 웹 지도 탭은 이 판을
  `GET /map-versions/{id}` · `/image` · `/model` 로 연다.
- 로봇 쪽 bundle(Point-LIO 실시간 판)은 기존대로 먼저 올라간다(GLIM 미확인이면 RECEIVED_ONLY · 승인 대기 판).
  서버 GLIM 이 끝나면 그 뒤 판이 승인 판이 된다. GLIM 이 실패하면 Point-LIO 판이 남는다.

게시 조건 (Codex 검토 2204b8b9 반영): 작업기 감독이 그 시도를 확인(`confirmed_attempt`)한 DONE 만,
세션이 취소되지 않았고 시작 당시 담당자가 지금도 그 로봇 · 층의 담당 OPERATOR 일 때만,
층의 지금 승인 판이 스캔 시작 때의 판(`base_version_id`) 이거나 이 세션이 만든 판일 때만 올린다.
아니면 job 은 DONE 그대로 두고 `error_code` `SLAM_POST_NOT_PUBLISHED_STALE` · `_CANCELLED` · `_OWNER_CHANGED`
와 쉬운 이유를 보인다 (결과 파일은 남음). job.json 의 읽기-쓰기는 `.job.lock` 으로 재시도와 직렬화한다.
pause · resume 는 세션 command_id 를 바꾸지 않고 따로 `pause_command_id` 로 보내며, 같은 요청을 다시 하면
같은 프레임을 다시 보낸다 (끊긴 연결 뒤 전달). 저장을 요청한 뒤(`save_requested_at`)에는 상태가 UNKNOWN 이어도 409.
에이전트 보고의 `paused` 는 무시한다 (서버가 주인).

## 3DGS 를 지도 판에 붙이기 (A18, 2026-11-29)

- 후처리 SPLAT 단계 (`FH_SLAM_SPLAT_CMD`, 틀 `apps/server/slam/train_splat.py`) 가 DONE 이면 학습 PLY 를
  웹용 `splat.splat` 으로 바꿔 같은 승인 지도 판에 붙인다. 좌표는 `points.glb` 와 같은 수평 맞춘 지도 세계
  (z 위, glTF 축 바꿈 없음). 가우시안 하나 32 B: float32 x,y,z · float32 크기 x,y,z (m) · uint8 r,g,b,a
  (a = 불투명도) · uint8 w,x,y,z 회전 (round(q*128+128)). 크고 진한 것부터. 64 MiB 넘으면 3DGS 없이 게시.
- `GET /api/v1/map-versions/{id}` 의 `splat_sha256` (없으면 null) · `GET /api/v1/map-versions/{id}/splat`
  (ETag = sha256, 없으면 404 `SPLAT_NOT_FOUND`). 파일 자리와 학습 수치는 업로드 metadata `slam_post.splat`.
- 로봇 녹화에 카메라가 있어야 한다: 에이전트 `FH_MAPPING_RAW_EXTRA_TOPICS=/camera/camera/color/image_raw/compressed,/camera/camera/color/camera_info`
  (D435i 노드가 떠 있어야 함). 없으면 학습기가 `no ... in bag` 으로 끝나 SPLAT FAILED, 지도 판은 그대로 게시.
- 학습기 기본값 (11/19 0520 bag 에서 잰 결과): 카메라 자세 = Go2 odom 을 GLIM 경로에 맞춤
  (`FH_SPLAT_POSE_SOURCE=odom`, GLIM 은 서 있는 동안 0.5 m 흔들림), 시작점 = GLIM 점 (깊이 영상은 선택
  `FH_SPLAT_DEPTH_TOPIC`), 15000 걸음, 240 장, 반 해상도, 카메라가 못 본 가우시안 지움. GPU 는
  `FH_SPLAT_MAX_GPU_MIB` (기본 1500) 보다 빈 메모리가 적으면 시작하지 않는다 (같은 GPU 학습을 밀어내지 않음).
- 카메라 장착 자세 (`FH_SPLAT_T_IMU_CAM`) 는 재지 않았다 (짐작값, splat.json `extrinsic: guess`).
