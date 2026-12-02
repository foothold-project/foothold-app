import assert from 'node:assert/strict';
import test from 'node:test';
import { loadWorld } from '../world.mjs';
import { CAPTURE_BUDGET_MS, captureRgb, rgbCaptureAvailable } from '../rgb-camera.mjs';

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

test('measured capture time, not geom count, decides RGB availability', { skip }, async () => {
  const empty = await loadWorld({ simSrc, mapId: 'sim-empty', ortNode });
  try {
    let t = 0;
    assert.equal(rgbCaptureAvailable(empty, () => (t += CAPTURE_BUDGET_MS / 2)), true);
    assert.equal(rgbCaptureAvailable(empty, () => (t += CAPTURE_BUDGET_MS + 1)), false);
  } finally {
    empty.dispose();
  }
});

test('factory-site (6000+ primitive geoms) takes RGB stills', { skip: skip || !process.env.FH_SIM_POLICY_DIR }, async () => {
  const site = await loadWorld({ simSrc, mapId: 'factory-site', ortNode, policyDir: process.env.FH_SIM_POLICY_DIR, startMap: 'off' });
  try {
    assert.ok(site.sim.m.ngeom > 512);
    assert.equal(rgbCaptureAvailable(site), true);
    assert.ok(new Set(Buffer.from(captureRgb(site), 'base64')).size > 10);
  } finally {
    site.dispose();
  }
});
