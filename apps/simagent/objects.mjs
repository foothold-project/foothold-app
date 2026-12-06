// 지도 편집 3D 물체 (P1 23 · 시안 u7_5 「새 펌프 · 가로 · 세로 · 높이 · 돌림」 · 조정 12/05 00:27): 시뮬에만 있는 상자.
// 서버가 짝 현장 판의 features.objects 를 simmgr 로 넘기고, simmgr 가 FH_SIM_OBJECTS (JSON) 로 자식에게 준다.
// 장면 끝(Go2 · 월드 · peer 몸 뒤)에 정적 몸으로 붙어 기존 몸 · geom 번호를 바꾸지 않는다. 바닥 z 위에 높이 h 로 선다.
export const OBJECT_MAX = 64;
export const objectName = (i) => `fh_obj_${i}`;

/** FH_SIM_OBJECTS 문자열 → [{x, y, yaw, sx, sy, h, z}] · 없음 = [] · 틀리면 던짐(세계를 열기 전에) */
export function parseObjects(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  const list = JSON.parse(raw);
  if (!Array.isArray(list) || list.length > OBJECT_MAX) throw new Error(`FH_SIM_OBJECTS 는 ${OBJECT_MAX} 개 이하 목록`);
  return list.map((o, i) => {
    const v = { x: o?.x, y: o?.y, yaw: o?.yaw ?? 0, sx: o?.sx, sy: o?.sy, h: o?.h, z: o?.z ?? 0 };
    if (!Object.values(v).every((n) => typeof n === 'number' && Number.isFinite(n)) || !(v.sx > 0 && v.sx <= 20 && v.sy > 0 && v.sy <= 20 && v.h > 0 && v.h <= 5)) {
      throw new Error(`FH_SIM_OBJECTS ${i} 번 물체 값`);
    }
    return o?.kind === 'stairs' || o?.kind === 'ramp' ? { ...v, kind: o.kind } : v;
  });
}
/** 계단 한 단 높이 · 너비(웹 지형 편집기 KIND.stairs 처음 값 rise 0.12 · run 0.3 m · foothold-lab rough6 ROUGH_TERRAINS 단 0.05~0.23 · 너비 0.3) · 위 평판 길이 */
export const STAIR_RISE = 0.12, STAIR_RUN = 0.3, TERRAIN_TOP = 1;
/** 계단 · 경사의 꼴(팀장 12/07 01:4x 「오르고 평판 내려감」): 긴 쪽 sx 를 따라 오르막 slope · 위 평판 top · 내리막 slope.
 * 웹 apps/web/src/screens/mapbase.tsx terrainProfile 과 같은 식(바꾸면 둘 다). 저장 값(sx · h)만으로 정해 이미 놓은 지형도 새 꼴 */
export function terrainProfile(kind, sx, h) {
  if (kind === 'stairs') { const n = Math.max(1, Math.round(h / STAIR_RISE)), run = Math.min(STAIR_RUN, sx / (2 * n + 1)); return { n, run, top: sx - 2 * n * run, slope: n * run }; }
  const top = Math.min(TERRAIN_TOP, sx / 5), slope = (sx - top) / 2; return { n: 1, run: slope, top, slope };
}

/** 물체 → scene.xml 끝 worldbody (상자 반 크기 · 바닥 위 · yaw 돌림). 없으면 '' */
export function objectsXml(objects) {
  if (!objects.length) return '';
  const f = (n) => Number(n.toFixed(4));
  const rgba = 'rgba="0.55 0.6 0.66 1"';
  return '<worldbody>' + objects.map((o, i) => {
    // 지형 추가의 계단 · 경사(팀장 12/06 23:56 「시뮬에서도 그 모양」): 긴 쪽(sx, 몸 x 축) 으로 + 쪽이 높다. 몸 자리 = 바닥 가운데
    // 지형 추가의 계단 · 경사(팀장 12/06 23:56 「시뮬에서도 그 모양」 · 12/07 01:4x 「오르고 평판 내려감」): 몸 x 축(sx)으로 오르막 → 위 평판 → 내리막. 몸 자리 = 바닥 가운데
    if (o.kind === 'stairs' || o.kind === 'ramp') {
      const p = terrainProfile(o.kind, o.sx, o.h), sy2 = f(o.sy / 2), geoms = [];
      const box = (name, cx, w, top) => geoms.push(`<geom name="${objectName(i)}_${name}" type="box" pos="${f(cx)} 0 ${f(top / 2)}" size="${f(w / 2)} ${sy2} ${f(top / 2)}" ${rgba}/>`);
      if (o.kind === 'stairs') {
        for (let k = 0; k < p.n; k++) box(`step${k}`, -o.sx / 2 + p.run * (k + 0.5), p.run, (o.h * (k + 1)) / p.n);
        if (p.top > 1e-6) box('top', 0, p.top, o.h);
        for (let k = 0; k < p.n; k++) box(`down${k}`, o.sx / 2 - p.run * (k + 0.5), p.run, (o.h * (k + 1)) / p.n);
      } else {
        // 비탈 = 두께 t 기운 판(윗면이 바닥 → 높이 h) · 위 평판 = 바닥부터 h 상자
        const a = Math.atan2(o.h, p.slope), t = 0.04, L = Math.hypot(p.slope, o.h), z = o.h / 2 - t / 2 / Math.cos(a), cx = o.sx / 2 - p.slope / 2;
        geoms.push(`<geom name="${objectName(i)}_ramp" type="box" pos="${f(-cx)} 0 ${f(z)}" euler="0 ${f(-a)} 0" size="${f(L / 2)} ${sy2} ${f(t / 2)}" ${rgba}/>`);
        box('top', 0, p.top, o.h);
        geoms.push(`<geom name="${objectName(i)}_down" type="box" pos="${f(cx)} 0 ${f(z)}" euler="0 ${f(a)} 0" size="${f(L / 2)} ${sy2} ${f(t / 2)}" ${rgba}/>`);
      }
      return `<body name="${objectName(i)}" pos="${f(o.x)} ${f(o.y)} ${f(o.z)}" euler="0 0 ${f(o.yaw)}">` + geoms.join('') + '</body>';
    }
    return `<body name="${objectName(i)}" pos="${f(o.x)} ${f(o.y)} ${f(o.z + o.h / 2)}" euler="0 0 ${f(o.yaw)}">`
      + `<geom name="${objectName(i)}_box" type="box" size="${f(o.sx / 2)} ${f(o.sy / 2)} ${f(o.h / 2)}" ${rgba}/></body>`;
  }).join('') + '</worldbody>';
}
