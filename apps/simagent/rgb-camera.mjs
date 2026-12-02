// Front camera using the live MuJoCo geometry and body transform.
const WIDTH = 64, HEIGHT = 48, RANGE = 12;
const FOV = Math.tan(Math.PI / 6), PITCH = Math.PI / 12;
const GROUPS = [1, 1, 0, 0, 1, 0];

// A still is taken only while the body stands (child.mjs), but it runs on the step loop: keep it short.
export const CAPTURE_BUDGET_MS = 80;

export function rgbCaptureAvailable(world, clock = () => performance.now()) {
  const { mj, sim: { m } } = world;
  if (typeof mj.mj_multiRay !== 'function') return false;
  // Keep synchronous native rays bounded so a photograph cannot stall the state/STOP loop.
  // Primitive terrain is cheap. Triangle meshes and heightfields have a separate budget.
  let faces = 0, heightSamples = 0;
  for (let i = 0; i < m.ngeom; i++) {
    if (!GROUPS[m.geom_group[i]] || m.geom_rgba[4 * i + 3] === 0) continue;
    const data = m.geom_dataid[i];
    if (m.geom_type[i] === 7) faces += m.mesh_facenum[data];
    if (m.geom_type[i] === 1) heightSamples += m.hfield_nrow[data] * m.hfield_ncol[data];
  }
  if (faces > 8000 || heightSamples > 262144) return false;
  // Primitive-only sites can hold thousands of geoms (factory_site 6298). Time real captures
  // at load instead of a geom count; the faster of two absorbs the first-call warm-up.
  let best = Infinity;
  for (let i = 0; i < 2; i++) {
    const t0 = clock();
    captureRgb(world);
    best = Math.min(best, clock() - t0);
  }
  return best <= CAPTURE_BUDGET_MS;
}

export function captureRgb({ mj, sim: { m, d } }) {
  const q = d.qpos, [w, x, y, z] = q.slice(3, 7);
  const transform = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
  const origin = transform.map((r, i) => q[i] + .25 * r[0] + .12 * r[2]);
  const rays = new Float64Array(WIDTH * HEIGHT * 3);
  const c = Math.cos(PITCH), s = Math.sin(PITCH);
  for (let row = 0; row < HEIGHT; row++) {
    for (let col = 0; col < WIDTH; col++) {
      const horizontal = (1 - 2 * (col + .5) / WIDTH) * FOV;
      const vertical = (1 - 2 * (row + .5) / HEIGHT) * FOV * HEIGHT / WIDTH;
      const local = [c + s * vertical, horizontal, -s + c * vertical];
      const scale = 1 / Math.hypot(...local);
      const i = 3 * (row * WIDTH + col);
      for (let j = 0; j < 3; j++) {
        const r = transform[j];
        rays[i + j] = (r[0] * local[0] + r[1] * local[1] + r[2] * local[2]) * scale;
      }
    }
  }
  const count = WIDTH * HEIGHT;
  const geom = new mj.IntBuffer(count), distance = new mj.DoubleBuffer(count);
  try {
    // The same world geom groups as START depth. The robot body is excluded.
    mj.mj_multiRay(m, d, origin, rays, GROUPS, true, -1, geom, distance, null, count, RANGE);
    const hits = geom.GetView(), ranges = distance.GetView();
    const pixels = Buffer.alloc(count * 3), materials = m.geom_matid, colors = m.geom_rgba, palette = m.mat_rgba;
    const background = [175, 195, 216];
    for (let i = 0; i < count; i++) {
      const g = hits[i], material = materials[g];
      const rgba = material >= 0 ? palette : colors;
      const offset = 4 * (material >= 0 ? material : g);
      const shade = 1 - .42 * ranges[i] / RANGE;
      for (let channel = 0; channel < 3; channel++) {
        pixels[3 * i + channel] = g < 0 ? background[channel] :
          Math.round(255 * Math.max(0, Math.min(1, rgba[offset + channel] * shade)));
      }
    }
    return pixels.toString('base64');
  } finally {
    geom.delete();
    distance.delete();
  }
}
