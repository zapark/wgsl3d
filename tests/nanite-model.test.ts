import { describe, expect, it } from 'vitest';
import { buildCoarseNaniteDag, buildNaniteDag } from '../src/core/nanite/build';
import {
  NANITE_MODEL_MAGIC,
  NANITE_MODEL_VERSION,
  decodeNaniteModel,
  decodeNaniteModelHeader,
  encodeNaniteModel,
  floatToHalf,
  halfToFloat,
  isNaniteModel,
} from '../src/core/nanite/model';
import type { NaniteBarkSource, NaniteLeafSource } from '../src/core/nanite/types';

function createGrid(cols: number, rows: number): NaniteBarkSource {
  const nv = (cols + 1) * (rows + 1);
  const pos = new Float32Array(nv * 3);
  const nrm = new Float32Array(nv * 3);
  const uv = new Float32Array(nv * 2);
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= cols; x++) {
      const i = y * (cols + 1) + x;
      const u = x / cols, v = y / rows;
      const px = u * 4 - 2, pz = v * 4 - 2;
      pos[i * 3] = px;
      pos[i * 3 + 1] = 0.4 * Math.sin(px * 1.7) * Math.cos(pz * 1.3) + 0.2 * px;
      pos[i * 3 + 2] = pz;
      uv[i * 2] = u * 1.5 + 0.25;
      uv[i * 2 + 1] = v;
    }
  }
  const idx = new Uint32Array(cols * rows * 6);
  let o = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const a = y * (cols + 1) + x;
      const b = a + 1;
      const c = a + cols + 1;
      const d = c + 1;
      idx[o++] = a; idx[o++] = c; idx[o++] = b;
      idx[o++] = b; idx[o++] = d; idx[o++] = c;
    }
  }
  for (let t = 0; t < idx.length; t += 3) {
    const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3;
    const e1x = pos[ib] - pos[ia], e1y = pos[ib + 1] - pos[ia + 1], e1z = pos[ib + 2] - pos[ia + 2];
    const e2x = pos[ic] - pos[ia], e2y = pos[ic + 1] - pos[ia + 1], e2z = pos[ic + 2] - pos[ia + 2];
    const fx = e1y * e2z - e1z * e2y;
    const fy = e1z * e2x - e1x * e2z;
    const fz = e1x * e2y - e1y * e2x;
    for (const base of [ia, ib, ic]) {
      nrm[base] += fx; nrm[base + 1] += fy; nrm[base + 2] += fz;
    }
  }
  for (let i = 0; i < nv; i++) {
    const l = Math.hypot(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]) || 1;
    nrm[i * 3] /= l; nrm[i * 3 + 1] /= l; nrm[i * 3 + 2] /= l;
  }
  return { pos, nrm, uv, idx };
}

function createLeaves(count: number): NaniteLeafSource {
  const pos = new Float32Array(count * 4 * 3);
  const nrm = new Float32Array(count * 4 * 3);
  const uv = new Float32Array(count * 4 * 2);
  let seed = 7;
  const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < count; i++) {
    const cx = (rnd() - 0.5) * 3, cy = 1 + rnd() * 2, cz = (rnd() - 0.5) * 3;
    const yaw = rnd() * Math.PI * 2;
    const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
    const half = 0.2 + rnd() * 0.1;
    const corners: Array<[number, number]> = [[-half, half], [-half, -half], [half, -half], [half, half]];
    const uvs: Array<[number, number]> = [[0.1, 0.2], [0.1, 0.9], [0.9, 0.9], [0.9, 0.2]];
    for (let k = 0; k < 4; k++) {
      const v = i * 4 + k;
      pos[v * 3] = cx + corners[k][0] * cyaw;
      pos[v * 3 + 1] = cy + corners[k][1];
      pos[v * 3 + 2] = cz + corners[k][0] * syaw;
      nrm[v * 3] = syaw; nrm[v * 3 + 1] = 0.1; nrm[v * 3 + 2] = cyaw;
      uv[v * 2] = uvs[k][0]; uv[v * 2 + 1] = uvs[k][1];
    }
  }
  return { pos, nrm, uv, vpl: 4 };
}

describe('nanite model container', () => {
  it('round-trips half floats', () => {
    for (const value of [0, 0.5, 1, 0.12345, -2.5, 100, -0.001, 1e-4]) {
      const back = halfToFloat(floatToHalf(value));
      expect(Math.abs(back - value)).toBeLessThanOrEqual(Math.max(1e-5, Math.abs(value) * 1e-3));
    }
  });

  it('encodes and decodes a full + coarse model within quantization error', () => {
    const bark = createGrid(14, 14);
    const leaves = createLeaves(140);
    const full = buildNaniteDag({ id: 'grid', bark, leaves });
    const coarse = buildCoarseNaniteDag(bark, undefined, 'grid:coarse');
    expect(coarse.stats.leafClusters).toBe(0);
    expect(coarse.stats.barkTris).toBeGreaterThan(0);
    expect(coarse.stats.barkTris).toBeLessThan(bark.idx.length / 3 / 6);
    expect(coarse.rec.length / 16).toBe(coarse.stats.barkClusters);

    const bytes = encodeNaniteModel(full, coarse, { name: 'test-grid' });
    expect(isNaniteModel(bytes)).toBe(true);
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe(NANITE_MODEL_MAGIC);

    const headerInfo = decodeNaniteModelHeader(bytes);
    expect(headerInfo.header.format).toBe('wgnm');
    expect(headerInfo.header.version).toBe(NANITE_MODEL_VERSION);
    expect(headerInfo.header.name).toBe('test-grid');
    expect(headerInfo.dataStart).toBeGreaterThanOrEqual(16);
    expect(headerInfo.header.coarse.clusterCount).toBe(coarse.stats.barkClusters);
    expect(headerInfo.header.full.clusterCount).toBe(full.stats.barkClusters + full.stats.leafClusters);
    expect(headerInfo.header.full.indexBits).toBe(16);
    expect(headerInfo.header.full.positionBytes).toBe((full.vtx.length / 8) * 6);

    const decoded = decodeNaniteModel(bytes);
    expect(decoded.header.name).toBe('test-grid');
    const { full: df, coarse: dc, header } = decoded;
    expect(df.stats.barkTris).toBe(full.stats.barkTris);
    expect(df.stats.leafTris).toBe(full.stats.leafTris);
    expect(df.stats.barkLevels).toBe(full.stats.barkLevels);
    expect(df.stats.leafGrowth).toEqual(full.stats.leafGrowth);
    expect(Array.from(df.idx)).toEqual(Array.from(full.idx));
    expect(Array.from(df.meta)).toEqual(Array.from(full.meta));
    expect(Array.from(df.rec)).toEqual(Array.from(full.rec));
    expect(df.vtx.length).toBe(full.vtx.length);

    const stepX = (header.bounds.max[0] - header.bounds.min[0]) / 16383;
    const stepY = (header.bounds.max[1] - header.bounds.min[1]) / 16383;
    const stepZ = (header.bounds.max[2] - header.bounds.min[2]) / 16383;
    const nv = full.vtx.length / 8;
    for (let i = 0; i < nv; i++) {
      const o = i * 8;
      expect(Math.abs(df.vtx[o] - full.vtx[o])).toBeLessThanOrEqual(stepX + 1e-5);
      expect(Math.abs(df.vtx[o + 1] - full.vtx[o + 1])).toBeLessThanOrEqual(stepY + 1e-5);
      expect(Math.abs(df.vtx[o + 2] - full.vtx[o + 2])).toBeLessThanOrEqual(stepZ + 1e-5);
      const dot =
        df.vtx[o + 4] * full.vtx[o + 4] +
        df.vtx[o + 5] * full.vtx[o + 5] +
        df.vtx[o + 6] * full.vtx[o + 6];
      expect(dot).toBeGreaterThan(0.995);
      const nlen = Math.hypot(df.vtx[o + 4], df.vtx[o + 5], df.vtx[o + 6]);
      expect(nlen).toBeCloseTo(1, 2);
      expect(Math.abs(df.vtx[o + 3] - full.vtx[o + 3])).toBeLessThanOrEqual(0.002);
      expect(Math.abs(df.vtx[o + 7] - full.vtx[o + 7])).toBeLessThanOrEqual(0.002);
    }

    // coarse copy shares the same bounds and decodes into its own DAG
    expect(dc.stats.barkTris).toBe(coarse.stats.barkTris);
    expect(Array.from(dc.idx)).toEqual(Array.from(coarse.idx));
    expect(Array.from(dc.rec)).toEqual(Array.from(coarse.rec));
    expect(dc.stats.barkClusters).toBe(coarse.stats.barkClusters);
    const coarseVerts = dc.vtx.length / 8;
    for (let i = 0; i < dc.idx.length; i++) expect(dc.idx[i]).toBeLessThan(coarseVerts);
    // coarse section bytes + full section bytes stay inside the file
    expect(header.coarse.bytes).toBeGreaterThan(0);
    expect(header.full.bytes).toBeGreaterThan(0);
    expect(header.full.positionOffset).toBeGreaterThanOrEqual(header.coarse.bytes);
    expect(headerInfo.dataStart + header.full.positionOffset + header.full.positionBytes).toBeLessThanOrEqual(bytes.length);
  });

  it('rejects bad containers with clear errors', () => {
    const bad = new Uint8Array(32);
    bad.set([1, 2, 3, 4]);
    expect(isNaniteModel(bad)).toBe(false);
    expect(() => decodeNaniteModelHeader(bad)).toThrow(/Not a \.wgnm/);

    const bark = createGrid(4, 4);
    const full = buildNaniteDag({ bark });
    const coarse = buildCoarseNaniteDag(bark);
    const bytes = encodeNaniteModel(full, coarse);
    const truncated = bytes.slice(0, 20);
    expect(() => decodeNaniteModelHeader(truncated)).toThrow();
    const cut = bytes.slice(0, bytes.length - 8);
    expect(() => decodeNaniteModel(cut)).toThrow(/truncated/);
  });
});
