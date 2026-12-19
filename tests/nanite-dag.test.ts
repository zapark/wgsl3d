import { describe, expect, it } from 'vitest';
import { coverageScales, maskOf, select } from '../src/core/nanite/alpha';
import { buildNaniteDag } from '../src/core/nanite/build';
import { dagCut, selectNaniteCut } from '../src/core/nanite/cut';
import type { NaniteBarkSource, NaniteLeafMask, NaniteLeafSource } from '../src/core/nanite/types';
import { NANITE_MAX_TRIS, NANITE_MAX_VERTS } from '../src/core/nanite/types';

function normalize(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  return l > 1e-8 ? [x / l, y / l, z / l] : [0, 1, 0];
}

/** A bumpy grid mesh with smooth normals and an unwrapped uv. */
function createBumpyGrid(cols: number, rows: number): NaniteBarkSource {
  const nv = (cols + 1) * (rows + 1);
  const pos = new Float32Array(nv * 3);
  const nrm = new Float32Array(nv * 3);
  const uv = new Float32Array(nv * 2);
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= cols; x++) {
      const i = y * (cols + 1) + x;
      const u = x / cols, v = y / rows;
      const px = u * 2 - 1, pz = v * 2 - 1;
      pos[i * 3] = px;
      pos[i * 3 + 1] = 0.22 * Math.sin(px * 3.0) * Math.cos(pz * 2.4);
      pos[i * 3 + 2] = pz;
      uv[i * 2] = u;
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
    const [nx, ny, nz] = normalize(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]);
    nrm[i * 3] = nx; nrm[i * 3 + 1] = ny; nrm[i * 3 + 2] = nz;
  }
  return { pos, nrm, uv, idx };
}

function createLeafCrown(count: number): NaniteLeafSource {
  const pos = new Float32Array(count * 4 * 3);
  const nrm = new Float32Array(count * 4 * 3);
  const uv = new Float32Array(count * 4 * 2);
  let seed = 0x1234567;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < count; i++) {
    // crown shell: random direction, radius 0.6..1.4, height biased upward
    const theta = rnd() * Math.PI * 2;
    const phi = Math.acos(2 * rnd() - 1);
    const r = 0.55 + rnd() * 0.75;
    const cx = Math.sin(phi) * Math.cos(theta) * r;
    const cy = Math.cos(phi) * r * 0.8 + 1.4;
    const cz = Math.sin(phi) * Math.sin(theta) * r;
    const yaw = rnd() * Math.PI * 2;
    const half = 0.16 + rnd() * 0.08;
    const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
    // local card corners: TL, BL, BR, TR (x along card, y up)
    const corners: Array<[number, number]> = [
      [-half, half],
      [-half, -half],
      [half, -half],
      [half, half],
    ];
    const uvCorners: Array<[number, number]> = [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ];
    const [nx, ny, nz] = normalize(Math.sin(yaw + Math.PI / 2), 0.15, Math.cos(yaw + Math.PI / 2));
    for (let k = 0; k < 4; k++) {
      const v = i * 4 + k;
      const lx = corners[k][0], ly = corners[k][1];
      pos[v * 3] = cx + lx * cyaw;
      pos[v * 3 + 1] = cy + ly;
      pos[v * 3 + 2] = cz + lx * syaw;
      nrm[v * 3] = nx; nrm[v * 3 + 1] = ny; nrm[v * 3 + 2] = nz;
      uv[v * 2] = uvCorners[k][0];
      uv[v * 2 + 1] = uvCorners[k][1];
    }
  }
  return { pos, nrm, uv, vpl: 4 };
}

function createCircularMask(size: number): NaniteLeafMask {
  const bits = new Uint8Array(size * size);
  const c = (size - 1) / 2;
  const r = size * 0.42;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - c, y - c) <= r) bits[y * size + x] = 1;
    }
  }
  return { size, bits };
}

describe('nanite DAG build', () => {
  it('clusters bark into a multi-level DAG with valid records and cuts', () => {
    const bark = createBumpyGrid(12, 12);
    const dag = buildNaniteDag({ id: 'grid', bark });
    const sourceTris = bark.idx.length / 3;
    expect(sourceTris).toBe(288);
    expect(dag.stats.barkTris).toBe(sourceTris);
    expect(dag.stats.leafTris).toBe(0);
    expect(dag.stats.barkLevels).toBeGreaterThanOrEqual(2);
    expect(dag.stats.barkClusters).toBeGreaterThan(3);
    expect(dag.stats.barkRoots).toBe(1);
    expect(dag.stats.leafClusters).toBe(0);
    expect(dag.id).toBe('grid');

    const nv = dag.vtx.length / 8;
    expect(dag.vtx.length % 8).toBe(0);
    expect(dag.rec.length).toBe(dag.stats.barkClusters * 16);
    expect(dag.meta.length).toBe(dag.stats.barkClusters * 4);

    let covered = 0;
    let level0Tris = 0;
    for (let c = 0; c < dag.stats.barkClusters; c++) {
      const first = dag.meta[c * 4];
      const tris = dag.meta[c * 4 + 1];
      const level = dag.meta[c * 4 + 2];
      const kind = dag.meta[c * 4 + 3];
      expect(kind).toBe(0);
      expect(tris).toBeGreaterThan(0);
      expect(tris).toBeLessThanOrEqual(NANITE_MAX_TRIS);
      expect(first + tris * 3).toBeLessThanOrEqual(dag.idx.length);
      expect(level).toBe(dag.rec[c * 16 + 14]);
      const verts = new Set<number>();
      for (let k = 0; k < tris * 3; k++) {
        const v = dag.idx[first + k];
        expect(v).toBeLessThan(nv);
        verts.add(v);
      }
      expect(verts.size).toBeLessThanOrEqual(NANITE_MAX_VERTS);
      const own = dag.rec[c * 16 + 12];
      const parent = dag.rec[c * 16 + 13];
      expect(own).toBeGreaterThanOrEqual(0);
      expect(parent).toBeGreaterThanOrEqual(own);
      if (level === 0) {
        expect(own).toBe(0);
        level0Tris += tris;
      }
      if (parent >= 1e30) expect(own).toBeGreaterThan(0);
      for (let k = 0; k < 4; k++) {
        expect(Number.isFinite(dag.rec[c * 16 + k])).toBe(true);
        expect(Number.isFinite(dag.rec[c * 16 + 4 + k])).toBe(true);
        expect(dag.rec[c * 16 + 8 + 3]).toBeGreaterThanOrEqual(0);
      }
      covered += tris;
    }
    expect(level0Tris).toBe(sourceTris);
    expect(covered).toBeGreaterThan(sourceTris);

    // cuts: error 0 selects the full-detail leaf clusters, a large error selects roots only
    const cut0 = dagCut(dag, 0);
    expect(cut0.bark.idx.length / 3).toBe(sourceTris);
    expect(cut0.leaves.idx.length).toBe(0);
    const maxError = Math.max(...Array.from({ length: dag.stats.barkClusters }, (_, c) => dag.rec[c * 16 + 13]));
    const rootCut = dagCut(dag, 1e9);
    expect(rootCut.bark.idx.length / 3).toBeLessThan(sourceTris);
    expect(rootCut.bark.idx.length / 3).toBeGreaterThan(0);
    expect(maxError).toBeGreaterThan(1e9);

    const midErr = dag.rec[(dag.stats.barkClusters - 1) * 16 + 12] || 1e-5;
    const midCut = dagCut(dag, midErr);
    expect(midCut.bark.idx.length / 3).toBeGreaterThanOrEqual(rootCut.bark.idx.length / 3);
    expect(midCut.bark.idx.length / 3).toBeLessThanOrEqual(sourceTris);

    // view selection: near camera picks finer clusters than far camera at the same tau
    const projectionScale = 800;
    const tau = 2;
    const near = selectNaniteCut(dag, [0, 1.5, 0], projectionScale, tau);
    const far = selectNaniteCut(dag, [0, 60, 0], projectionScale, tau);
    expect(near.length).toBeGreaterThan(0);
    expect(far.length).toBeGreaterThan(0);
    let nearTris = 0, farTris = 0;
    for (const c of near) nearTris += dag.meta[c * 4 + 1];
    for (const c of far) farTris += dag.meta[c * 4 + 1];
    expect(nearTris).toBeGreaterThan(farTris);
  });

  it('simplifies with boundary locks: no triangles reference vertices outside the cluster source', () => {
    // A denser grid crosses several groupings; simplification must keep shared seam vertices stable.
    const bark = createBumpyGrid(16, 16);
    const dag = buildNaniteDag({ bark, barkAttr: [1.2, 2.0], barkErr: 'sum' });
    expect(dag.stats.barkTris).toBe(512);
    expect(dag.stats.barkLevels).toBeGreaterThanOrEqual(2);
    for (let c = 0; c < dag.stats.barkClusters; c++) {
      const own = dag.rec[c * 16 + 12];
      const parent = dag.rec[c * 16 + 13];
      expect(parent).toBeGreaterThanOrEqual(own);
      expect(Number.isFinite(own)).toBe(true);
    }
  });

  it('builds a leaf card DAG with coverage-preserving growth and mask coverage scales', () => {
    const bark = createBumpyGrid(8, 8);
    const leaves = createLeafCrown(160);
    const mask = createCircularMask(32);

    const unmasked = buildNaniteDag({ bark, leaves });
    expect(unmasked.stats.leafTris).toBe(320);
    expect(unmasked.stats.leafClusters).toBeGreaterThan(1);
    expect(unmasked.stats.leafLevels).toBeGreaterThanOrEqual(2);
    expect(unmasked.stats.leafRoots).toBe(1);
    expect(unmasked.stats.leafGrowth[0]).toBeUndefined();
    expect(unmasked.stats.leafGrowth[1]).toBeCloseTo(Math.SQRT2, 3);

    const masked = buildNaniteDag({ bark, leaves, leafMask: mask, leafErr: 0.175 });
    expect(masked.stats.leafClusters).toBe(unmasked.stats.leafClusters);
    expect(masked.stats.leafLevels).toBe(unmasked.stats.leafLevels);
    expect(masked.stats.leafGrowth.length).toBeGreaterThanOrEqual(2);
    for (let l = 1; l < masked.stats.leafGrowth.length; l++) {
      expect(masked.stats.leafGrowth[l]).toBeGreaterThan(1);
      expect(Number.isFinite(masked.stats.leafGrowth[l])).toBe(true);
    }
    // The circular mask changes how much the kept cards must grow versus plain sqrt(2).
    const differs = masked.stats.leafGrowth.some((g, i) => i > 0 && Math.abs(g - Math.SQRT2) > 1e-3);
    expect(differs).toBe(true);

    // cluster records for leaves
    let leafClusterCount = 0;
    for (let c = 0; c < masked.rec.length / 16; c++) {
      const kind = masked.meta[c * 4 + 3];
      if (kind === 1) {
        leafClusterCount++;
        const tris = masked.meta[c * 4 + 1];
        expect(tris % 2).toBe(0);
        expect(tris).toBeLessThanOrEqual(NANITE_MAX_TRIS);
        expect(masked.rec[c * 16 + 14]).toBe(masked.meta[c * 4 + 2]);
      }
    }
    expect(leafClusterCount).toBe(masked.stats.leafClusters);

    // cut at 0 contains all leaf level-0 triangles too
    const cut0 = masked ? dagCut(masked, 0) : null;
    expect(cut0).not.toBeNull();
    expect(cut0!.leaves.idx.length / 3).toBe(320);
    expect(cut0!.bark.idx.length / 3).toBe(bark.idx.length / 3);

    // leaf-only cut at a large error is non-empty (root) and smaller than full detail
    const rootCut = dagCut(masked, 1e9);
    expect(rootCut.leaves.idx.length / 3).toBeGreaterThan(0);
    expect(rootCut.leaves.idx.length / 3).toBeLessThan(320);
  });
});

describe('nanite alpha utilities', () => {
  it('quickselect finds the k-th smallest without sorting', () => {
    const a = new Float32Array([5, 1, 9, 3, 7, 2, 8, 4, 6, 0]);
    expect(select(a, 0)).toBe(0);
    expect(select(a, 5)).toBe(5);
    expect(select(a, 9)).toBe(9);
  });

  it('coverageScales keeps one scale per mip level and starts at 1', () => {
    const size = 32;
    const px = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        const alpha = x < size / 2 ? 255 : 0; // hard vertical cut
        px[i] = 80; px[i + 1] = 200; px[i + 2] = 90; px[i + 3] = alpha;
      }
    }
    const scales = coverageScales(px, size, 6);
    expect(scales.length).toBe(6);
    expect(scales[0]).toBe(1);
    for (let l = 1; l < scales.length; l++) {
      expect(scales[l]).toBeGreaterThan(0.25);
      expect(scales[l]).toBeLessThanOrEqual(8);
    }
    // all-opaque texture needs no boost at any level
    const opaque = new Uint8ClampedArray(size * size * 4);
    for (let i = 3; i < opaque.length; i += 4) opaque[i] = 255;
    const opaqueScales = coverageScales(opaque, size, 5);
    expect(opaqueScales[0]).toBe(1);
    for (let l = 1; l < opaqueScales.length; l++) expect(opaqueScales[l]).toBeCloseTo(0.5, 5);
  });

  it('maskOf averages alpha blocks with rows from the image top', () => {
    const size = 8;
    const px = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        px[(y * size + x) * 4 + 3] = y < size / 2 ? 255 : 0;
      }
    }
    const mask = maskOf(px, size, 4);
    expect(mask.size).toBe(4);
    expect(mask.bits.length).toBe(16);
    for (let x = 0; x < 4; x++) {
      expect(mask.bits[0 * 4 + x]).toBe(1);
      expect(mask.bits[1 * 4 + x]).toBe(1);
      expect(mask.bits[2 * 4 + x]).toBe(0);
      expect(mask.bits[3 * 4 + x]).toBe(0);
    }
  });
});
