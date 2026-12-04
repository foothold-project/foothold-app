// Run this expression in the authenticated web app. It creates catalog entries
// for the eight reviewed map images. It never assigns or schedules a robot.
(async () => {
  const routes = [
    ['큰 공장', '1층 · 마당과 배관', '03d855d8ac26d610de1357bb0b7b44b3a4dec501e5654912e3a755a06ecaa727',
      '큰 공장 · 마당 통로 순찰', [
        [350, -284.5, '마당 집결점'], [364.2857, -284.5, '마당 통로 표지'],
        [392, -284.5, '배관 구역 진입 전 사진', 'photo'],
      ]],
    ['큰 공장', '2층 · 공정동 안', '84736a23805274cf81ce774186c5fccb17445084cdc3bda07e89dbf675ec076c',
      '큰 공장 · 2층 출입 통로 점검', [
        [4.75, -86, '2층 출발 자리', 'wait', 'spawn'], [12, -86, '출입구 안쪽'],
        [18, -86, '공정동 주 통로 사진', 'photo'],
      ]],
    ['큰 공장', '지붕 배관층', '942451a704643ef87f410cbdc45edef230a2d1d5b90e5be8f6a21db510949692',
      '큰 공장 · 지붕 배관층 점검', [
        [12, -101, '지붕 출발 자리', 'wait', 'spawn'], [18, -101, '배관층 출입 통로'],
        [24, -101, '지붕 배관층 사진', 'photo'],
      ]],
    ['지하 공동구', '구간 A', 'e1d66e96eb2c42a54e9d076ce68b96a30bd30f3d63b2d809ea595b9508e28096',
      '지하 공동구 A · 케이블 통로 점검', [
        [10.828, 13.006, '구간 A 출발', 'wait', 's01-start'], [24.83, 13.786, '케이블 20 m 지점', 'photo', 's01-p-c20'],
        [44.816, 14.775, '케이블 40 m 지점', 'photo', 's01-p-c40'],
      ]],
    ['지하 공동구', '구간 B', 'd13214c777b1eeabac7bd555ac07f46755a4c8be7e67d9cd17d553e6cda27e57',
      '지하 공동구 B · 방화문 앞 점검', [
        [18.66, 16.891, '구간 B 출발', 'wait', 's07-start'], [24.403, 18.746, '케이블 1220 m 지점', 'photo', 's07-p-c1220'],
        [41.775, 23.85, '전력실 방화문 F-05 앞', 'photo', 's07-p-F-05a'],
      ]],
    ['해외 플랜트', '1층 공정 구역', 'f03a772d85c4c44770e36f6e51ceadf62f897af3b197cbdb9767a2ccd6c1064c',
      '해외 플랜트 · 서문과 공장 11 외곽', [
        [340, -720, '서쪽 정문 안 출발', 'wait', 'po-start'], [375, -720, '서문 진입로'],
        [458, -727, '공장 11 외곽 사진', 'photo', 'po-12'],
      ]],
    ['해외 플랜트', '배관 층', '5eabb4ba5be8c4b5ac69d208705a6defef71fcddbabad6e3165131aa4d942186',
      '해외 플랜트 · 배관층 출입 지점 확인', [
        [323.75, -62.82, '배관층 계단 쉼판 출발', 'wait', 'spawn'],
        [325, -62.82, '쉼판 끝에서 배관층 사진', 'photo'],
      ]],
    ['장애물 경기장', '경기장 전체', '1f97d84a158c375e417574569c6802f14faa772c4c935ed157c3388eb1e006d9',
      '장애물 경기장 · 출발 구간 확인', [
        [63.5, -83, '경기장 출발 자리', 'wait', 'spawn'], [68, -83, '출발 구역 경계'],
        [70, -81, '첫 진입 구간 사진', 'photo'],
      ]],
  ];
  const call = async (path, body, csrf) => {
    const options = body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-FH-CSRF': csrf }, body: JSON.stringify(body),
    };
    const response = await fetch('/api/v1' + path, options);
    const value = await response.json();
    if (!response.ok) throw new Error(`${path} ${response.status} ${JSON.stringify(value.error ?? value)}`);
    return value;
  };
  const all = async (path) => {
    const items = [];
    let cursor = null;
    do {
      const result = await call(`${path}?limit=100${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
      items.push(...result.items);
      cursor = result.next_cursor;
    } while (cursor);
    return items;
  };
  const { csrf_token: csrf } = await call('/auth/session');
  const { items: sites } = await call('/sites');
  const plans = await all('/scenarios');
  const jobs = await all('/missions');
  const mapRoutes = [];
  for (const [siteName, floorName, digest, name, points] of routes) {
    const floors = sites.filter((s) => s.purpose === 'REAL' && s.name === siteName)
      .flatMap((s) => s.buildings.flatMap((b) => b.floors))
      .filter((f) => f.name === floorName && f.approved_version_id);
    if (floors.length !== 1) throw new Error(`${siteName} · ${floorName}: 승인 층을 하나로 찾을 수 없습니다.`);
    const floor = floors[0];
    const version = await call(`/map-versions/${floor.approved_version_id}`);
    if (version.image_sha256 !== digest) throw new Error(`${name}: 지도 이미지가 바뀌었습니다. 새 좌표를 검토하세요.`);
    mapRoutes.push({ floor, version, name, points });
  }
  const definitions = {
    move: { name: '지도 순찰 · 지점 통과', steps: [] },
    wait: { name: '지도 순찰 · 출발 전 2초', steps: [{ action: 'WAIT', params: { seconds: 2 } }] },
    photo: { name: '지도 순찰 · 현장 사진', steps: [{ action: 'PHOTO', params: { camera: 'rgb' } }] },
  };
  const task = {};
  for (const [key, body] of Object.entries(definitions)) {
    const matches = jobs.filter((job) => job.name === body.name);
    if (matches.length > 1 || (matches.length && JSON.stringify(matches[0].steps) !== JSON.stringify(body.steps))) {
      throw new Error(`${body.name}: 기존 작업 정의를 확인하세요.`);
    }
    task[key] = matches[0] ?? await call('/missions', body, csrf);
  }
  const report = [];
  for (const { floor, version, name, points } of mapRoutes) {
    const waypoints = points.map(([x, y, label, action = 'move', ref], i) => {
      const next = points[(i + 1) % points.length];
      return { floor_id: floor.id, map_version_id: version.id, x, y,
        yaw: Math.atan2(next[1] - y, next[0] - x), name: label,
        mission_id: task[action].id, mission_version: task[action].number,
        ...(ref && { waypoint_ref: ref }) };
    });
    const body = { name, waypoints, finish: { mode: 'RETURN_TO_START' },
      notes: '승인 지도 위 사전 점검용 시나리오. 현장 투입 전 통행 가능 구간과 로봇 장치를 확인합니다.' };
    const check = await call('/scenarios/preview', body, csrf);
    if (!check.reachable) throw new Error(`${name}: ${JSON.stringify(check.points.filter((p) => !p.reachable))}`);
    const matches = plans.filter((plan) => plan.name === name);
    if (matches.length > 1 || (matches.length && (matches[0].map_version_ids.length !== 1
      || matches[0].map_version_ids[0] !== version.id))) throw new Error(`${name}: 기존 시나리오와 지도 버전을 확인하세요.`);
    const plan = matches[0] ?? await call('/scenarios', body, csrf);
    report.push({ name, id: plan.id, map: version.id, points: waypoints.length,
      distance_m: Math.round(check.est_distance_m), created: !matches.length });
  }
  return report;
})()
