// Front camera using the live MuJoCo geometry and body transform.
const WIDTH = 64, HEIGHT = 48, RANGE = 12;
const FOV = Math.tan(Math.PI / 6), PITCH = Math.PI / 12;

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
  const n = WIDTH * HEIGHT, geom = new Int32Array(n), distance = new Float64Array(n);
  // The same world geom groups as START depth. The robot body is excluded.
  mj.mj_multiRay(m, d, origin, rays, [1, 1, 0, 0, 1, 0], true, -1, geom, distance, null, n, RANGE);
  const pixels = Buffer.alloc(n * 3), materials = m.geom_matid, colors = m.geom_rgba, palette = m.mat_rgba;
  for (let i = 0; i < n; i++) {
    const g = geom[i], material = materials[g];
    const rgba = material >= 0 ? palette : colors;
    const offset = 4 * (material >= 0 ? material : g);
    const shade = 1 - .42 * distance[i] / RANGE;
    for (let channel = 0; channel < 3; channel++) {
      pixels[3 * i + channel] = g < 0 ? [175, 195, 216][channel] :
        Math.round(255 * Math.max(0, Math.min(1, rgba[offset + channel] * shade)));
    }
  }
  return pixels.toString('base64');
}
