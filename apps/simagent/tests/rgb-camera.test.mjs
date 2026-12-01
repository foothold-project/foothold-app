import assert from 'node:assert/strict';
import test from 'node:test';
import { loadWorld } from '../world.mjs';
import { captureRgb, rgbCaptureAvailable } from '../rgb-camera.mjs';

const { FH_SIM_SRC: simSrc, FH_SIM_ORT_NODE: ortNode } = process.env;
const skip = !(simSrc && ortNode);

test('MuJoCo RGB returns varying scene pixels and rejects the slow mesh world', { skip }, async () => {
  const empty = await loadWorld({ simSrc, mapId: 'sim-empty', ortNode });
  try {
    assert.equal(rgbCaptureAvailable(empty), true);
    const pixels = Buffer.from(captureRgb(empty), 'base64');
    assert.equal(pixels.length, 64 * 48 * 3);
    assert.ok(new Set(pixels).size > 10);
  } finally {
    empty.dispose();
  }
  const mesh = await loadWorld({ simSrc, mapId: 'collapsed-house-v2', ortNode });
  try {
    assert.equal(rgbCaptureAvailable(mesh), false);
  } finally {
    mesh.dispose();
  }
});
