// Compact Nanite model format (.wgnm v1): a coarse copy's DAG first, then the full DAG, with 14-bit quantized
// positions relative to shared bounds, octahedral int16 normals and half-float UVs. Records and metadata stay
// raw float32/uint32 so the runtime can upload them directly. (Block compression and worker streaming build
// on this container in a later stage.)
import type { NaniteBounds, NaniteDag, NaniteDagStats } from './types';
import { NANITE_VERTEX_FLOATS } from './types';

export const NANITE_MODEL_MAGIC = 'WGNM';
export const NANITE_MODEL_VERSION = 1;
export const NANITE_MODEL_PREFIX_BYTES = 16;
export const NANITE_POSITION_BITS = 14;
const POSITION_LEVELS = (1 << NANITE_POSITION_BITS) - 1;

export interface NaniteModelDagSection {
  vertexCount: number;
  indexCount: number;
  clusterCount: number;
  indexBits: 16 | 32;
  /** Byte offsets relative to the start of the data section (after the header). */
  positionOffset: number;
  normalOffset: number;
  uvOffset: number;
  indexOffset: number;
  recordOffset: number;
  metaOffset: number;
  positionBytes: number;
  normalBytes: number;
  uvBytes: number;
  indexBytes: number;
  recordBytes: number;
  metaBytes: number;
  /** Total size of this DAG's chunks. */
  bytes: number;
  stats: NaniteDagStats;
}

export interface NaniteModelHeader {
  format: 'wgnm';
  version: number;
  name?: string;
  bounds: NaniteBounds;
  /** Offsets of both sections are relative to the data section start. */
  coarse: NaniteModelDagSection;
  full: NaniteModelDagSection;
}

export interface NaniteModelOptions {
  name?: string;
  bounds?: NaniteBounds;
}

export interface DecodedNaniteModel {
  header: NaniteModelHeader;
  coarse: NaniteDag;
  full: NaniteDag;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

export function floatToHalf(value: number): number {
  f32Scratch[0] = value;
  const x = u32Scratch[0];
  let bits = (x >> 16) & 0x8000;
  let m = (x >> 12) & 0x07ff;
  const e = (x >> 23) & 0xff;
  if (e < 103) return bits;
  if (e > 142) {
    bits |= 0x7c00;
    bits |= e === 255 && (x & 0x007fffff) !== 0 ? 0x0200 : 0;
    return bits;
  }
  if (e < 113) {
    m |= 0x0800;
    bits |= (m >> (114 - e)) + ((m >> (113 - e)) & 1);
    return bits;
  }
  bits |= ((e - 112) << 10) | (m >> 1);
  bits += m & 1;
  return bits;
}

export function halfToFloat(half: number): number {
  const s = (half & 0x8000) >> 15;
  const e = (half & 0x7c00) >> 10;
  const f = half & 0x03ff;
  if (e === 0) {
    if (f === 0) {
      u32Scratch[0] = s << 31;
    } else {
      let m = f;
      let exp = -14;
      while ((m & 0x0400) === 0) {
        m <<= 1;
        exp--;
      }
      m &= 0x03ff;
      u32Scratch[0] = (s << 31) | ((exp + 127) << 23) | (m << 13);
    }
    return f32Scratch[0];
  }
  if (e === 0x1f) {
    u32Scratch[0] = (s << 31) | (0xff << 23) | (f << 13);
    return f32Scratch[0];
  }
  u32Scratch[0] = (s << 31) | ((e + 112) << 23) | (f << 13);
  return f32Scratch[0];
}

function octEncode(x: number, y: number, z: number): [number, number] {
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (l1 < 1e-8) return [0, 0];
  let px = x / l1;
  let py = y / l1;
  const pz = z / l1;
  if (pz < 0) {
    const ox = (1 - Math.abs(py)) * (px >= 0 ? 1 : -1);
    const oy = (1 - Math.abs(px)) * (py >= 0 ? 1 : -1);
    px = ox;
    py = oy;
  }
  return [px, py];
}

function octDecode(ex: number, ey: number): [number, number, number] {
  const x = ex;
  const y = ey;
  const z = 1 - Math.abs(x) - Math.abs(y);
  let nx = x;
  let ny = y;
  if (z < 0) {
    nx = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
    ny = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
  }
  const len = Math.hypot(nx, ny, z);
  if (len < 1e-8) return [0, 1, 0];
  return [nx / len, ny / len, z / len];
}

function computeDagBounds(dags: readonly NaniteDag[]): NaniteBounds {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const dag of dags) {
    const nv = dag.vtx.length / NANITE_VERTEX_FLOATS;
    for (let i = 0; i < nv; i++) {
      const o = i * 8;
      const x = dag.vtx[o], y = dag.vtx[o + 1], z = dag.vtx[o + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

interface EncodedSection {
  section: NaniteModelDagSection;
  bytes: Uint8Array;
}

function encodeDagSection(dag: NaniteDag, bounds: NaniteBounds): EncodedSection {
  const nv = dag.vtx.length / NANITE_VERTEX_FLOATS;
  const indexCount = dag.idx.length;
  const clusterCount = dag.rec.length / 16;
  if (dag.meta.length !== clusterCount * 4) {
    throw new Error(`[wgsl-engine] Nanite DAG meta length ${dag.meta.length} does not match cluster count ${clusterCount}.`);
  }
  let maxIndex = 0;
  for (let i = 0; i < indexCount; i++) if (dag.idx[i] > maxIndex) maxIndex = dag.idx[i];
  const indexBits: 16 | 32 = maxIndex <= 0xffff && nv <= 0x10000 ? 16 : 32;

  const positionBytes = nv * 6;
  const normalBytes = nv * 4;
  const uvBytes = nv * 4;
  const indexBytes = indexCount * (indexBits / 8);
  const recordBytes = clusterCount * 64;
  const metaBytes = clusterCount * 16;

  let cursor = 0;
  const take = (size: number): number => {
    cursor = align4(cursor);
    const off = cursor;
    cursor += size;
    return off;
  };
  const positionOffset = take(positionBytes);
  const normalOffset = take(normalBytes);
  const uvOffset = take(uvBytes);
  const indexOffset = take(indexBytes);
  const recordOffset = take(recordBytes);
  const metaOffset = take(metaBytes);
  const total = align4(cursor);

  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const minX = bounds.min[0], minY = bounds.min[1], minZ = bounds.min[2];
  const extX = bounds.max[0] - minX, extY = bounds.max[1] - minY, extZ = bounds.max[2] - minZ;
  const quant = (v: number, min: number, ext: number): number => {
    if (!(ext > 1e-12)) return 0;
    const q = Math.round(((v - min) / ext) * POSITION_LEVELS);
    return Math.max(0, Math.min(POSITION_LEVELS, q));
  };
  for (let i = 0; i < nv; i++) {
    const o = i * 8;
    const x = dag.vtx[o], y = dag.vtx[o + 1], z = dag.vtx[o + 2];
    const nx = dag.vtx[o + 4], ny = dag.vtx[o + 5], nz = dag.vtx[o + 6];
    const u = dag.vtx[o + 3], v = dag.vtx[o + 7];
    dv.setUint16(positionOffset + i * 6, quant(x, minX, extX), true);
    dv.setUint16(positionOffset + i * 6 + 2, quant(y, minY, extY), true);
    dv.setUint16(positionOffset + i * 6 + 4, quant(z, minZ, extZ), true);
    const [ox, oy] = octEncode(nx, ny, nz);
    dv.setInt16(normalOffset + i * 4, Math.round(ox * 32767), true);
    dv.setInt16(normalOffset + i * 4 + 2, Math.round(oy * 32767), true);
    dv.setUint16(uvOffset + i * 4, floatToHalf(u), true);
    dv.setUint16(uvOffset + i * 4 + 2, floatToHalf(v), true);
  }
  for (let i = 0; i < indexCount; i++) {
    if (indexBits === 16) dv.setUint16(indexOffset + i * 2, dag.idx[i], true);
    else dv.setUint32(indexOffset + i * 4, dag.idx[i], true);
  }
  for (let c = 0; c < clusterCount; c++) {
    for (let k = 0; k < 16; k++) {
      dv.setFloat32(recordOffset + (c * 16 + k) * 4, dag.rec[c * 16 + k], true);
    }
    for (let k = 0; k < 4; k++) {
      dv.setUint32(metaOffset + (c * 4 + k) * 4, dag.meta[c * 4 + k], true);
    }
  }
  // Build timing is non-deterministic; keep encoded model bytes content-addressable.
  const stats: NaniteDagStats = { ...dag.stats, leafGrowth: [...dag.stats.leafGrowth], ms: 0 };
  const section: NaniteModelDagSection = {
    vertexCount: nv,
    indexCount,
    clusterCount,
    indexBits,
    positionOffset,
    normalOffset,
    uvOffset,
    indexOffset,
    recordOffset,
    metaOffset,
    positionBytes,
    normalBytes,
    uvBytes,
    indexBytes,
    recordBytes,
    metaBytes,
    bytes: total,
    stats,
  };
  return { section, bytes: out };
}

function shiftSection(section: NaniteModelDagSection, delta: number): void {
  section.positionOffset += delta;
  section.normalOffset += delta;
  section.uvOffset += delta;
  section.indexOffset += delta;
  section.recordOffset += delta;
  section.metaOffset += delta;
}

/** Encodes a full Nanite DAG plus its coarse copy into the .wgnm v1 container. */
export function encodeNaniteModel(full: NaniteDag, coarse: NaniteDag, options: NaniteModelOptions = {}): Uint8Array {
  const bounds = options.bounds ?? computeDagBounds([full, coarse]);
  const encodedCoarse = encodeDagSection(coarse, bounds);
  const encodedFull = encodeDagSection(full, bounds);
  const coarseSection = encodedCoarse.section;
  const fullSection = encodedFull.section;
  shiftSection(fullSection, encodedCoarse.bytes.length);
  const header: NaniteModelHeader = {
    format: 'wgnm',
    version: NANITE_MODEL_VERSION,
    ...(options.name !== undefined ? { name: options.name } : {}),
    bounds,
    coarse: coarseSection,
    full: fullSection,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const dataStart = NANITE_MODEL_PREFIX_BYTES + align4(headerBytes.length);
  const file = new Uint8Array(dataStart + encodedCoarse.bytes.length + encodedFull.bytes.length);
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  for (let i = 0; i < 4; i++) file[i] = NANITE_MODEL_MAGIC.charCodeAt(i);
  dv.setUint32(4, NANITE_MODEL_VERSION, true);
  dv.setUint32(8, headerBytes.length, true);
  dv.setUint32(12, 0, true);
  file.set(headerBytes, NANITE_MODEL_PREFIX_BYTES);
  file.set(encodedCoarse.bytes, dataStart);
  file.set(encodedFull.bytes, dataStart + encodedCoarse.bytes.length);
  return file;
}

function isNaniteModelBytes(bytes: Uint8Array): boolean {
  if (bytes.length < NANITE_MODEL_PREFIX_BYTES) return false;
  for (let i = 0; i < 4; i++) if (bytes[i] !== NANITE_MODEL_MAGIC.charCodeAt(i)) return false;
  return true;
}

/** Decodes just the JSON header (the prefix and header bytes must be present in `bytes`). */
export function decodeNaniteModelHeader(bytes: Uint8Array): { header: NaniteModelHeader; dataStart: number } {
  if (!isNaniteModelBytes(bytes)) {
    throw new Error('[wgsl-engine] Not a .wgnm Nanite model (bad magic).');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  if (version !== NANITE_MODEL_VERSION) {
    throw new Error(`[wgsl-engine] Unsupported .wgnm version ${version}; expected ${NANITE_MODEL_VERSION}.`);
  }
  const headerLength = dv.getUint32(8, true);
  if (NANITE_MODEL_PREFIX_BYTES + headerLength > bytes.length) {
    throw new Error('[wgsl-engine] .wgnm header is truncated.');
  }
  const headerText = new TextDecoder().decode(bytes.subarray(NANITE_MODEL_PREFIX_BYTES, NANITE_MODEL_PREFIX_BYTES + headerLength));
  const header = JSON.parse(headerText) as NaniteModelHeader;
  if (header.format !== 'wgnm') {
    throw new Error(`[wgsl-engine] Unexpected .wgnm header format "${String(header.format)}".`);
  }
  return { header, dataStart: NANITE_MODEL_PREFIX_BYTES + align4(headerLength) };
}

function decodeDagSectionWithBounds(
  section: NaniteModelDagSection,
  bytes: Uint8Array,
  dataStart: number,
  bounds: NaniteBounds,
): NaniteDag {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nv = section.vertexCount;
  const vtx = new Float32Array(nv * NANITE_VERTEX_FLOATS);
  const minX = bounds.min[0], minY = bounds.min[1], minZ = bounds.min[2];
  const extX = bounds.max[0] - minX, extY = bounds.max[1] - minY, extZ = bounds.max[2] - minZ;
  for (let i = 0; i < nv; i++) {
    const o = i * 8;
    const px = dataStart + section.positionOffset + i * 6;
    const qx = dv.getUint16(px, true), qy = dv.getUint16(px + 2, true), qz = dv.getUint16(px + 4, true);
    vtx[o] = minX + (qx / POSITION_LEVELS) * extX;
    vtx[o + 1] = minY + (qy / POSITION_LEVELS) * extY;
    vtx[o + 2] = minZ + (qz / POSITION_LEVELS) * extZ;
    const no = dataStart + section.normalOffset + i * 4;
    const [nx, ny, nz] = octDecode(dv.getInt16(no, true) / 32767, dv.getInt16(no + 2, true) / 32767);
    vtx[o + 4] = nx;
    vtx[o + 5] = ny;
    vtx[o + 6] = nz;
    const uo = dataStart + section.uvOffset + i * 4;
    vtx[o + 3] = halfToFloat(dv.getUint16(uo, true));
    vtx[o + 7] = halfToFloat(dv.getUint16(uo + 2, true));
  }
  const idx = new Uint32Array(section.indexCount);
  const io = dataStart + section.indexOffset;
  for (let i = 0; i < section.indexCount; i++) {
    idx[i] = section.indexBits === 16 ? dv.getUint16(io + i * 2, true) : dv.getUint32(io + i * 4, true);
  }
  const cc = section.clusterCount;
  const rec = new Float32Array(cc * 16);
  const ro = dataStart + section.recordOffset;
  for (let i = 0; i < cc * 16; i++) rec[i] = dv.getFloat32(ro + i * 4, true);
  const meta = new Uint32Array(cc * 4);
  const mo = dataStart + section.metaOffset;
  for (let i = 0; i < cc * 4; i++) meta[i] = dv.getUint32(mo + i * 4, true);
  const rawGrowth = (section.stats.leafGrowth ?? []) as unknown as Array<number | null | undefined>;
  const leafGrowth: number[] = new Array(rawGrowth.length);
  for (let i = 0; i < rawGrowth.length; i++) {
    const g = rawGrowth[i];
    if (g !== null && g !== undefined) leafGrowth[i] = g;
  }
  const stats: NaniteDagStats = { ...section.stats, leafGrowth };
  return { vtx, idx, rec, meta, stats };
}

/** Decodes one section (coarse copy or full DAG) from a .wgnm buffer whose header has been parsed. */
export function decodeNaniteModelPart(
  header: NaniteModelHeader,
  bytes: Uint8Array,
  dataStart: number,
  part: 'coarse' | 'full',
): NaniteDag {
  const required =
    part === 'coarse' ? dataStart + header.coarse.bytes : dataStart + header.coarse.bytes + header.full.bytes;
  if (bytes.length < required) {
    throw new Error('[wgsl-engine] .wgnm model data is truncated.');
  }
  const section = part === 'coarse' ? header.coarse : header.full;
  return decodeDagSectionWithBounds(section, bytes, dataStart, header.bounds);
}

/** Decodes a complete .wgnm model file into its coarse copy and full DAG. */
export function decodeNaniteModel(bytes: Uint8Array | ArrayBuffer): DecodedNaniteModel {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const { header, dataStart } = decodeNaniteModelHeader(u8);
  const required = dataStart + header.coarse.bytes + header.full.bytes;
  if (u8.length < required) {
    throw new Error('[wgsl-engine] .wgnm model data is truncated.');
  }
  const coarse = decodeDagSectionWithBounds(header.coarse, u8, dataStart, header.bounds);
  const full = decodeDagSectionWithBounds(header.full, u8, dataStart, header.bounds);
  return { header, coarse, full };
}

export function isNaniteModel(bytes: Uint8Array): boolean {
  return isNaniteModelBytes(bytes);
}
