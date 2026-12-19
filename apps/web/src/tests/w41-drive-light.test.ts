import { EquirectangularReflectionMapping, SRGBColorSpace } from 'three';
import { expect, it } from 'vitest';
import { driveEnvironment } from '../proto/tileview';

it('조종 전체 뷰가 요청한 밝은 판에서만 반사광을 쓴다', () => {
  expect(driveEnvironment(false, true)).toBeNull();
  expect(driveEnvironment(true)).toBeNull();
  expect(driveEnvironment(true, false)).toBeNull();

  const environment = driveEnvironment(true, true);
  expect(environment?.mapping).toBe(EquirectangularReflectionMapping);
  expect(environment?.colorSpace).toBe(SRGBColorSpace);
  expect(driveEnvironment(true, true)).toBe(environment);
});
