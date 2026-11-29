const LIMIT = 100_000;
const AXES = ['x', 'y', 'z'] as const;
const TYPES = {
  char: 'i1', int8: 'i1', uchar: 'u1', uint8: 'u1',
  short: 'i2', int16: 'i2', ushort: 'u2', uint16: 'u2',
  int: 'i4', int32: 'i4', uint: 'u4', uint32: 'u4',
  float: 'f4', float32: 'f4', double: 'f8', float64: 'f8',
} as const;
type Scalar = typeof TYPES[keyof typeof TYPES];
type Field = { name: string; type: Scalar; count: number };

const bad = () => { throw new Error('Invalid point cloud preview'); };
const size = (field: Field) => Number(field.type[1]);
function sampleCount(n: number) {
  if (!Number.isInteger(n) || n < 1 || n > 5_000_000) bad();
  return Math.min(n, LIMIT);
}

function pcd(rows: string[][]) {
  const header = new Map(rows.map(([key, ...values]) => [key.toUpperCase(), values]));
  const names = header.get('FIELDS') ?? [], types = header.get('TYPE') ?? [], sizes = header.get('SIZE') ?? [];
  const counts = header.get('COUNT')?.map(Number) ?? names.map(() => 1);
  if (names.length < 3 || names.length > 64 || ![types, sizes, counts].every((l) => l.length === names.length)) bad();
  const fields = names.map((name, i): Field => {
    const kind = types[i].toLowerCase() + sizes[i];
    if (!/^(?:[iu][124]|f[48])$/.test(kind) || !Number.isInteger(counts[i]) || counts[i] < 1 || counts[i] > 16) bad();
    return { name, type: kind as Scalar, count: counts[i] };
  });
  return { fields, mode: header.get('DATA')?.[0], count: Number(header.get('POINTS')?.[0]), little: true };
}

function ply(rows: string[][]) {
  if (rows[0]?.[0] !== 'ply') bad();
  const format = rows.find(([key]) => key === 'format')?.[1];
  const elements = rows.filter(([key]) => key === 'element');
  if (elements.length !== 1 || elements[0][1] !== 'vertex') bad();
  const fields = rows.filter(([key]) => key === 'property').map(([, type, name]): Field => {
    if (!Object.prototype.hasOwnProperty.call(TYPES, type)) bad();
    return { name, type: TYPES[type as keyof typeof TYPES], count: 1 };
  });
  const binary = format === 'binary_little_endian' || format === 'binary_big_endian';
  return { fields, mode: binary ? 'binary' : format, count: Number(elements[0][2]), little: format !== 'binary_big_endian' };
}

function scalar(body: DataView, type: Scalar, offset: number, little: boolean) {
  switch (type) {
    case 'i1': return body.getInt8(offset);
    case 'u1': return body.getUint8(offset);
    case 'i2': return body.getInt16(offset, little);
    case 'u2': return body.getUint16(offset, little);
    case 'i4': return body.getInt32(offset, little);
    case 'u4': return body.getUint32(offset, little);
    case 'f4': return body.getFloat32(offset, little);
    case 'f8': return body.getFloat64(offset, little);
  }
}

async function parse(file: File, format: 'pcd' | 'ply') {
  const decoder = new TextDecoder();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = decoder.decode(bytes.subarray(0, 64 * 1024));
  const end = (format === 'pcd' ? /^[ \t]*DATA[ \t]+\S+[ \t]*\r?\n/im : /^[ \t]*end_header[ \t]*\r?\n/m).exec(header);
  if (!end) return bad();
  const start = end.index + end[0].length;
  if (bytes.subarray(0, start).some((n) => n > 127)) return bad();
  const rows = header.slice(0, start).split(/\r?\n/).map((line) => line.trim().split(/\s+/));
  const { fields, count, mode, little } = format === 'pcd' ? pcd(rows) : ply(rows);
  if (fields.length < 3 || fields.length > 64 || new Set(fields.map((field) => field.name)).size !== fields.length) bad();
  const steps = sampleCount(count);
  let stride = 0, columns = 0;
  const offsets = new Map(fields.map((field) => {
    const at = { field, byte: stride, column: columns };
    stride += size(field) * field.count;
    columns += field.count;
    return [field.name, at] as const;
  }));
  const axes = AXES.map((axis) => {
    const at = offsets.get(axis);
    return at?.field.count === 1 ? at : bad();
  });
  if (mode !== 'binary' && mode !== 'ascii') bad();
  const body = new DataView(bytes.buffer, start);
  if (mode === 'binary' && body.byteLength !== count * stride) bad();

  const points = new Float32Array(steps * 3);
  let line = 0, offset = start;
  for (let i = 0; i < steps; i++) {
    const row = Math.floor(i * count / steps);
    let xyz;
    if (mode === 'binary') {
      xyz = axes.map((at) => scalar(body, at.field.type, row * stride + at.byte, little));
    } else {
      while (line < row) {
        const next = bytes.indexOf(10, offset);
        if (next < 0) return bad();
        offset = next + 1; line++;
      }
      const end = bytes.indexOf(10, offset);
      const next = end < 0 ? bytes.length : end;
      if (next - offset > 8192) return bad();
      const values = decoder.decode(bytes.subarray(offset, next)).trim().split(/\s+/);
      if (values.length !== columns) bad();
      xyz = axes.map((at) => Number(values[at.column]));
    }
    if (xyz.some((n) => !Number.isFinite(n) || Math.abs(n) > 10_000)) bad();
    points.set(xyz, i * 3);
  }
  return { points, count };
}

self.onmessage = async ({ data: { file, format } }: MessageEvent<{ file: File; format: 'pcd' | 'ply' }>) => {
  try {
    const result = await parse(file, format);
    self.postMessage(result, { transfer: [result.points.buffer] });
  } catch {
    self.postMessage({ error: true });
  }
};
