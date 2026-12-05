분류: 웹 계약 메모 (app-design 전달용)
작성: Claude 세션 (오흥재 지시, app-lx 하위 작업자) · 2026-11-30
근거: lead 12:32 결정 「로봇 위치를 등록 지도에 맞추는 재위치 추정을 오늘 만든다」 · 정본 apps/contracts/models.py (MapAlignmentSet · MapAlignment · AgentMapAlignment)
요지: 「지도 위치 맞추기」 화면이 부를 HTTP 경로 셋, 결과 확인 방법, 오류 코드. 웹은 이 메모만 보고 만들 수 있게 적는다
상태: 1 단계 (손으로 찍기) · 2 단계 (점군 다듬기 · confidence) 서버 · 에이전트 구현과 합성 시험 통과 (가지 local/reloc-1130). 실기 Jetson · 8830 미반영 · 미검증

# 지도 위치 맞추기 (재위치 추정) 웹 계약

실기 Go2 X 는 Point-LIO 로 자기 위치를 낸다. 그 원점은 서비스를 켠 자리라서 승인 지도와 맞지 않는다.
운영자가 지도 위에 「로봇이 지금 여기, 이 방향」을 한 번 찍으면 그때부터 로봇 위치가 그 지도 판 좌표로 오고
`location.floor_id` · `location.map_version_id` 가 채워진다. 기존 지도 위 로봇 그리기는 그대로 쓴다.

## 화면 흐름

1. 실기 로봇 (`simulation=false`) 의 지도 화면에서 「지도 위치 맞추기」.
2. 층을 고르면 그 층의 승인 판 (`floor.approved_version_id`) 을 띄운다. 다른 판은 고를 수 없다.
3. 운영자가 로봇이 실제로 서 있는 자리를 누르고, 끌어서 머리 방향을 정한다. 이때 로봇은 멈춰 서 있어야 한다.
   에이전트는 요청을 받는 순간의 Point-LIO 위치와 짝짓기 때문이다.
4. `PUT` 을 보낸다. 답이 200 이면 저장과 전송까지 끝난 것이다. 로봇이 실제로 맞췄는지는 아래 「결과 확인」 으로 본다.

권한: 담당 운영자 또는 총괄 (`ROBOT_WRITE`, 로봇 설정과 같음). 읽기는 그 로봇을 보는 누구나.

## 경로

좌표는 그 지도 판의 틀이다 (m · rad, `charge_pose` 와 같은 틀). 지도 그림 픽셀이 아니다.
픽셀 → 좌표는 판의 `resolution` · `origin_x` · `origin_y` · `origin_yaw` 로 바꾼다 (충전 자리 찍기와 같은 변환).

### PUT /api/v1/robots/{robot_id}/map-alignment

본문 `MapAlignmentSet`:

```json
{"floor_id": "uuid", "map_version_id": "uuid", "x": 1.5, "y": -2.0, "yaw": 0.5}
```

- `x`, `y`: -10000 ~ 10000, 유한수. `yaw`: -π ~ π (라디안, 지도 +x 축에서 반시계).
- 답 200 `MapAlignment`: 본문 + `alignment_id` (찍을 때마다 새 값) · `set_by` (사용자 id) · `set_at`.

### GET /api/v1/robots/{robot_id}/map-alignment

답 200 `MapAlignment` 또는 `null`. 저장된 판이 더는 그 층의 승인 판이 아니면 (새 판 승인) `null` 이다. 다시 찍어야 한다.

### DELETE /api/v1/robots/{robot_id}/map-alignment

답 204. 로봇 위치는 다시 맞추지 않은 상태 (floor 없음) 로 돌아간다.

### 오류

| 상태 | code | 뜻 |
|---|---|---|
| 400 | `VALIDATION` | 칸 형식 · 범위 밖 |
| 403 | `FORBIDDEN` | 담당 · 총괄이 아님 |
| 404 | `NOT_FOUND` | 로봇 없음 · 다른 조직 |
| 409 | `MAP_VERSION_NOT_APPROVED` | 그 층의 지금 승인 판이 아님 (층 · 판 짝이 틀림 포함) |
| 409 | `MAP_ALIGNMENT_REAL_ONLY` | 시뮬 로봇. 시뮬은 시뮬이 위치를 준다 |

## 결과 확인

`GET /api/v1/robots/{id}` (또는 실시간 state) 의 `location` 을 본다.

- 맞춤 성공: `location.map_version_id == alignment.map_version_id` 이고 `floor_id` 도 같다. `x · y · yaw` 는 그 판 좌표.
- 아직 · 실패: `floor_id` · `map_version_id` 가 `null`. `x · y · yaw` 가 있으면 Point-LIO 자기 좌표라 지도에 그리지 않는다.
  PUT 뒤 2 초 안에 바뀌지 않으면 「로봇이 위치를 맞추지 못했습니다. 로봇 위치 자료 (Point-LIO) 가 들어오는지 보고 다시 찍으세요」.
- 맞춤이 풀리는 때 (에이전트가 스스로 지움): Point-LIO 가 2 초 넘게 끊김 · 다시 켜짐, 위치가 한 번에 튐
  (0.5 m + 2 m/s × 간격, 또는 0.5 rad + 3 rad/s × 간격 넘게), 관측 멈춤, 에이전트 재시작, 새로 찍음, DELETE.
  그때 `location.floor_id` 가 다시 `null` 이 된다. 화면은 「지도 위치를 다시 맞추세요」 를 보인다.
- 다시 붙음 (링크 끊김 뒤): 에이전트가 같은 `alignment_id` 를 쥐고 있으면 그대로 이어진다. 에이전트가 재시작했으면 풀린다.
- `location.confidence` (2 단계, 점군 · 지도 대조):
  - `null`: 아직 대 보지 않음 (찍은 직후 첫 몇 초, 또는 점군 · 지도 격자를 못 받음). 찍은 자리 그대로.
  - `0.5` 이상: 최근 Point-LIO 점군이 지도 벽과 맞는 비율. 에이전트가 3 초마다 찍은 자리 둘레 ±0.3 m · ±3° 안에서
    가장 잘 맞는 자리로 위치를 고친다. 「지도와 맞춤 85 %」 처럼 보이면 된다.
  - `0.5` 미만: 점군이 지도와 맞지 않는다. 에이전트는 위치를 고치지 않고 찍은 변환을 그대로 쓰며 낮은 값을 알린다.
    화면은 경고 「로봇 주변이 지도와 맞지 않습니다. 위치를 다시 맞추거나 지도를 확인하세요」. 로봇 아이콘은 흐리게.
  - 찍은 자리가 0.3 m · 3° 보다 크게 틀리면 다듬기가 잡지 못한다 (낮은 값). 다시 찍게 안내한다.
  - 다듬기 누적 상한: 찍은 변환에서 모두 합쳐 1 m 또는 10° 를 넘게 옮기려 하면 (로봇 지금 자리에서 잼) 에이전트는
    그 맞추기 동안 더는 위치를 고치지 않고 `confidence` 를 `0` 으로 낸다. 위치는 상한 안의 마지막 값에 머문다.
    화면은 0.5 미만과 같은 경고를 보이고 다시 찍게 한다. 새로 찍으면 상한이 처음부터 다시 잰다.

## 에이전트 쪽 (참고, 웹은 쓰지 않음)

서버 → 실기 에이전트 `t='map.align'` (`AgentMapAlignment`):

```json
{"t": "map.align", "anchor": true,
 "alignment": {"alignment_id": "uuid", "floor_id": "uuid", "map_version_id": "uuid", "x": 1.5, "y": -2.0, "yaw": 0.5,
               "raster": {"image_sha256": "hex64", "resolution": 0.05, "origin_x": 0.0, "origin_y": 0.0,
                          "origin_yaw": 0.0, "width": 400, "height": 300}}}
```

`raster` 는 그 판 격자의 정체다. 에이전트는 `GET /api/v1/agent/map-alignment/image?map_version_id=` (에이전트 키,
자기 로봇의 지금 맞추기 판만 · 아니면 403) 로 PNG 를 받아 sha256 을 맞춰 본 뒤 점군과 대 본다.

`anchor=true` 는 PUT 직후, `anchor=false` 는 다시 붙을 때, `alignment=null` 은 DELETE · 판이 바뀐 뒤 다시 붙을 때 ·
붙어 있는 동안 그 층에 새 판이 승인됐을 때 (아래).
서버는 floor_context 없는 실기 pose 의 `floor_id` · `map_version_id` 가 저장된 맞추기와 다르면 위치 칸을 비운다.

## 남은 것

- 붙어 있는 동안 그 층에 새 판이 승인되면 (어느 승인 길이든) 서버가 그 로봇의 맞추기 캐시를 비우고 에이전트에
  `alignment=null` 을 보낸다. 그 뒤 `location.floor_id` · `map_version_id` 는 `null` (옛 판 ids 를 단 pose 는 location 에
  남지 않는다), `GET map-alignment` 은 `null`. 웹은 승인 뒤 맞추기를 다시 읽고 「지도 판이 바뀌었습니다. 위치를 다시
  맞추세요」 를 보인다. DB 저장값은 지우지 않으며 (`ROBOT_UPDATED` 사건 없음) 읽을 때 판이 달라 `null` 로 읽힌다.
- 실기 Jetson 의 Point-LIO 주기 · 좌표계 이름은 확인 전 (에이전트 시험은 합성 자료).
