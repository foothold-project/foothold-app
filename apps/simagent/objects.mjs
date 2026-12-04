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
    return v;
  });
}

/** 물체 → scene.xml 끝 worldbody (상자 반 크기 · 바닥 위 · yaw 돌림). 없으면 '' */
export function objectsXml(objects) {
  if (!objects.length) return '';
  const f = (n) => Number(n.toFixed(4));
  return '<worldbody>' + objects.map((o, i) => `<body name="${objectName(i)}" pos="${f(o.x)} ${f(o.y)} ${f(o.z + o.h / 2)}" euler="0 0 ${f(o.yaw)}">`
    + `<geom name="${objectName(i)}_box" type="box" size="${f(o.sx / 2)} ${f(o.sy / 2)} ${f(o.h / 2)}" rgba="0.55 0.6 0.66 1"/></body>`).join('') + '</worldbody>';
}
