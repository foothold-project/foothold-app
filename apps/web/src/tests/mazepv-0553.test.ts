// 팀장 12/08 05:53 「지도 퍼스펙 이렇게 당장 반영해」(img4 · img5): 테스트 현장 미로 세 층(Go2 X-L2 · EDU L1 · EDU HESAI) 지도 탭 큰 칸 첫 시점 =
// 팀장 그림과 같은 구도(판 동쪽(+x)에서 서쪽을 봄 · 횡단보도가 오른쪽) · 세 층이 같은 값 · 편집으로 생긴 판도 앞 판 값을 이어 씀
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PV_AZ, PV_AZ_OF, pvKey, pvShot } from '../screens/map3d';

const L2 = '4434ba65-2a07-4ec9-b5ca-33fe06755c08', L1 = '2987c054-7286-41ec-a863-35bf2558d9f8', HESAI = '1c897c19-ff23-47ba-8ae1-96cb8d391329';

describe('미로 세 층 미리 보기 첫 시점', () => {
  it('세 층이 같은 방위 줄(az 270) · 다른 판은 기본(PV_AZ)', () => {
    for (const id of [L2, L1, HESAI]) expect(PV_AZ_OF[id]).toEqual(PV_AZ_OF[L2]);
    expect(PV_AZ_OF[L2].az).toBe(270);
    expect(pvKey({ id: 'other' })).toBe('other'); expect(PV_AZ_OF.other).toBeUndefined(); expect(PV_AZ).toBe(16);
  });
  it('편집 저장 · 되돌리기 판 = 앞 판(copied_from_id · base_version_id)의 줄', () => {
    expect(pvKey({ id: 'edit-1', base_version_id: L1 })).toBe(L1);
    expect(pvKey({ id: 'copy-1', copied_from_id: HESAI, base_version_id: 'x' })).toBe(HESAI);
  });
  it('카메라는 판 동쪽(+x)에서 서쪽(−x)을 봄', () => {
    const box = new THREE.Box3(new THREE.Vector3(-5, -4.2, 0), new THREE.Vector3(1.4, 4, 0.9));
    const s = pvShot(L2, box, 0, 1);
    expect(s.position.x).toBeGreaterThan(box.max.x);
    expect(Math.abs(s.position.y - s.target.y)).toBeLessThan(1e-6);
    expect(s.target.x).toBeLessThan(s.position.x);
  });
});
