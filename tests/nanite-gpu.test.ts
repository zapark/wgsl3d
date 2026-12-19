import { describe, expect, it } from 'vitest';
import {
  NANITE_CHUNK,
  NANITE_INSTANCE_FLOATS,
  NANITE_MAX_TYPES,
  NANITE_VIEW_UNIFORM_BYTES,
  NANITE_VIEW_UNIFORM_FLOATS,
  NaniteInstanceChunks,
  packNaniteData,
  packNaniteInstances,
  packTypeUniforms,
  type ChunkType,
  type NaniteDag,
  type NaniteDagStats,
  type NaniteTypeSource,
} from '../src/index';

const STATS: NaniteDagStats = {
  barkTris: 0,
  leafTris: 0,
  barkClusters: 0,
  leafClusters: 0,
  barkLevels: 1,
  leafLevels: 1,
  barkRoots: 1,
  leafRoots: 0,
  leafGrowth: [],
  ms: 0,
};

interface ClusterSpec {
  tris: number;
  kind: 0 | 1;
  err: number;
  parentErr: number;
  level?: number;
  lod?: [number, number, number, number];
  parentLod?: [number, number, number, number];
  cull?: [number, number, number, number];
}

/** Builds a compact synthetic DAG: every cluster gets its own triangle(s) and 3 vertices. */
function makeDag(clusters: readonly ClusterSpec[], vertexHeights: readonly number[]): NaniteDag {
  const vertexCount = vertexHeights.length;
  const vtx = new Float32Array(vertexCount * 8);
  for (let i = 0; i < vertexCount; i++) {
    const o = i * 8;
    vtx[o] = i;
    vtx[o + 1] = vertexHeights[i];
    vtx[o + 2] = 0;
    vtx[o + 3] = 0;
    vtx[o + 4] = 0;
    vtx[o + 5] = 1;
    vtx[o + 6] = 0;
    vtx[o + 7] = 0;
  }
  const rec = new Float32Array(clusters.length * 16);
  const meta = new Uint32Array(clusters.length * 4);
  const indices: number[] = [];
  let barkTris = 0;
  let leafTris = 0;
  for (let c = 0; c < clusters.length; c++) {
    const spec = clusters[c];
    const r = c * 16;
    rec.set(spec.lod ?? [0, 1, 0, 1], r);
    rec.set(spec.parentLod ?? [0, 1, 0, 2], r + 4);
    rec.set(spec.cull ?? [0, 1, 0, 1], r + 8);
    rec[r + 12] = spec.err;
    rec[r + 13] = spec.parentErr;
    rec[r + 14] = spec.level ?? 0;
    rec[r + 15] = spec.kind;
    const firstIndex = indices.length;
    const base = c % vertexCount;
    for (let t = 0; t < spec.tris; t++) {
      indices.push(base, (base + 1) % vertexCount, (base + 2) % vertexCount);
    }
    meta[c * 4] = firstIndex;
    meta[c * 4 + 1] = spec.tris;
    meta[c * 4 + 2] = spec.level ?? 0;
    meta[c * 4 + 3] = spec.kind;
    if (spec.kind === 0) barkTris += spec.tris;
    else leafTris += spec.tris;
  }
  return {
    vtx,
    idx: Uint32Array.from(indices),
    rec,
    meta,
    stats: {
      ...STATS,
      barkTris,
      leafTris,
      barkClusters: clusters.filter((c) => c.kind === 0).length,
      leafClusters: clusters.filter((c) => c.kind === 1).length,
    },
  };
}

describe('packNaniteData', () => {
  it('sorts clusters by descending parent error and rebases metadata / indices', () => {
    const dagA = makeDag(
      [
        { tris: 1, kind: 0, err: 0.1, parentErr: 2, cull: [0, 1, 0, 1] },
        { tris: 2, kind: 1, err: 0.5, parentErr: 5, cull: [0, 1, 0, 1] },
      ],
      [0, 2, 0],
    );
    const dagB = makeDag(
      [{ tris: 3, kind: 0, err: 0.2, parentErr: 9, cull: [1, 1, 0, 2] }],
      [0, 3, 0],
    );
    const packed = packNaniteData(
      [
        { dag: dagA, name: 'a' },
        { dag: dagB, name: 'b', color: [0.5, 0.25, 0.125], barkLayer: 3, leafLayer: 4, impostorPx: 12 },
      ],
      [],
    );

    expect(packed.totalClusters).toBe(3);
    expect(packed.types[0]).toMatchObject({
      name: 'a',
      firstCluster: 0,
      clusterCount: 2,
      barkClusters: 1,
      leafClusters: 1,
      height: 2,
    });
    expect(packed.types[1]).toMatchObject({
      name: 'b',
      firstCluster: 2,
      clusterCount: 1,
      color: [0.5, 0.25, 0.125],
      barkLayer: 3,
      leafLayer: 4,
      impostorPx: 12,
      height: 3,
    });

    const clusterUints = new Uint32Array(packed.clusterData.buffer);
    const metaOf = (cluster: number): [number, number, number, number] => [
      clusterUints[cluster * 20 + 16],
      clusterUints[cluster * 20 + 17],
      clusterUints[cluster * 20 + 18],
      clusterUints[cluster * 20 + 19],
    ];
    // Type A: parentErr 5 cluster (source index 1) comes first, then parentErr 2 (source index 0).
    expect(metaOf(0)).toEqual([0, 2, 0, 1]);
    expect(metaOf(1)).toEqual([6, 1, 0, 0]);
    // Type B: source index 0 of dagB, firstIndex rebased after dagA's 9 indices, vertex ids rebased by 3.
    expect(metaOf(2)).toEqual([9, 3, 0, 0]);
    // Cluster 0 is dagA's cluster 1 (vertex base 1); cluster 1 is dagA's cluster 0 (vertex base 0).
    expect(Array.from(packed.idx.slice(0, 3))).toEqual([1, 2, 0]);
    expect(Array.from(packed.idx.slice(3, 9))).toEqual([1, 2, 0, 0, 1, 2]);
    expect(Array.from(packed.idx.slice(9, 18))).toEqual([3, 4, 5, 3, 4, 5, 3, 4, 5]);
    expect(Array.from(packed.vtx.slice(0, 24))).toEqual(Array.from(dagA.vtx));
    expect(Array.from(packed.vtx.slice(24, 48))).toEqual(Array.from(dagB.vtx));
  });

  it('computes the type radius around the instance center from all three spheres', () => {
    const dag = makeDag(
      [
        {
          tris: 1,
          kind: 0,
          err: 0.1,
          parentErr: 1,
          lod: [0, 2, 0, 0.5],
          parentLod: [3, 2, 4, 1],
          cull: [0, 1, 0, 0.25],
        },
      ],
      [0, 4, 0],
    );
    const packed = packNaniteData([{ dag }], []);
    const type = packed.types[0];
    expect(type.height).toBe(4);
    // Center is (0, 2, 0). parentLod sphere center (3, 2, 4), radius 1 -> distance 5 + 1.
    expect(type.radius).toBeCloseTo(6, 5);

    const overridden = packNaniteData([{ dag, height: 6, radius: 11 }], []);
    expect(overridden.types[0].height).toBe(6);
    expect(overridden.types[0].radius).toBe(11);
  });

  it('packs instances (translation / scale / yaw rotation / type / user / tint) and maxHeight', () => {
    expect(NANITE_INSTANCE_FLOATS).toBe(12);
    const dagA = makeDag([{ tris: 1, kind: 0, err: 0, parentErr: 1 }], [0, 2, 0]);
    const dagB = makeDag([{ tris: 1, kind: 0, err: 0, parentErr: 1 }], [0, 5, 0]);
    const packed = packNaniteData(
      [{ dag: dagA }, { dag: dagB }],
      [
        { x: 1, y: 2, z: 3, scale: 2, yaw: 0, type: 0, user: 7 },
        { x: -4, y: 0, z: 6, scale: 0.5, yaw: Math.PI / 2, type: 1, user: 42, tint: [0.25, 0.5, 0.75] },
      ],
    );
    expect(packed.instanceCount).toBe(2);
    expect(packed.maxHeight).toBeCloseTo(4, 6);
    expect(packed.instances.length).toBe(2 * NANITE_INSTANCE_FLOATS);
    expect(Array.from(packed.instances.slice(0, 12))).toEqual([1, 2, 3, 2, 1, 0, 0, 7, 1, 1, 1, 0]);
    const b = packed.instances.subarray(12, 24);
    expect(b[0]).toBe(-4);
    expect(b[1]).toBe(0);
    expect(b[2]).toBe(6);
    expect(b[3]).toBe(0.5);
    expect(b[4]).toBeCloseTo(0, 6);
    expect(b[5]).toBeCloseTo(1, 6);
    expect(b[6]).toBe(1);
    expect(b[7]).toBe(42);
    expect(Array.from(b.subarray(8, 12))).toEqual([0.25, 0.5, 0.75, 0]);
  });

  it('rejects empty type lists, too many types and unknown instance types', () => {
    const dag = makeDag([{ tris: 1, kind: 0, err: 0, parentErr: 1 }], [0, 1, 0]);
    expect(() => packNaniteData([], [])).toThrow(/at least one type/);
    const many: NaniteTypeSource[] = Array.from({ length: NANITE_MAX_TYPES + 1 }, () => ({ dag }));
    expect(() => packNaniteData(many, [])).toThrow(/at most/);
    expect(() => packNaniteData([{ dag }], [{ x: 0, y: 0, z: 0, type: 1 }])).toThrow(/unknown type/);
  });

  it('repacks only the instance table against existing packed types', () => {
    const dag = makeDag([{ tris: 1, kind: 0, err: 0, parentErr: 1 }], [0, 2, 0]);
    const packed = packNaniteData([{ dag }], []);
    const updated = packNaniteInstances(packed.types, [
      { x: 2, y: 1, z: -3, scale: 3, yaw: Math.PI / 2, type: 0, user: 5, tint: [0.5, 0.25, 0.125] },
      { x: -1, y: 0, z: 2 },
    ]);
    expect(updated.instanceCount).toBe(2);
    expect(updated.maxHeight).toBeCloseTo(6, 6);
    expect(Array.from(updated.data.slice(0, 4))).toEqual([2, 1, -3, 3]);
    expect(updated.data[4]).toBeCloseTo(0, 6);
    expect(updated.data[5]).toBeCloseTo(1, 6);
    expect(updated.data[6]).toBe(0);
    expect(Array.from(updated.data.slice(7, 12))).toEqual([5, 0.5, 0.25, 0.125, 0]);
    const second = updated.data.subarray(12, 24);
    expect(second[0]).toBe(-1);
    expect(second[3]).toBe(1);
    expect(second[6]).toBe(0);
    expect(Array.from(second.subarray(8, 12))).toEqual([1, 1, 1, 0]);

    expect(packNaniteInstances(packed.types, []).data.length).toBe(0);
    expect(() => packNaniteInstances(packed.types, [{ x: 0, y: 0, z: 0, type: 2 }])).toThrow(/unknown type/);
    expect(() =>
      packNaniteInstances(packed.types, [{ x: 0, y: 0, z: 0, tint: [1, Number.NaN, 1] }]),
    ).toThrow(/tint/);
  });
});

describe('packTypeUniforms', () => {
  it('lays out typeInfo, layers and colors in three blocks of 64 vec4', () => {
    const dag = makeDag([{ tris: 1, kind: 0, err: 0, parentErr: 1 }], [0, 2, 0]);
    const packed = packNaniteData(
      [
        { dag, barkLayer: 2, leafLayer: 5, color: [0.1, 0.2, 0.3] },
        { dag, barkLayer: 6, leafLayer: 7, impostorPx: 9, color: [1, 0.5, 0.25] },
      ],
      [],
    );
    const table = packTypeUniforms(packed.types);
    expect(table.length).toBe(NANITE_MAX_TYPES * 12);
    expect(Array.from(table.slice(0, 4))).toEqual([0, 1, packed.types[0].radius, 2]);
    expect(Array.from(table.slice(4, 8))).toEqual([1, 1, packed.types[1].radius, 2]);
    const layers = NANITE_MAX_TYPES * 4;
    expect(Array.from(table.slice(layers, layers + 4))).toEqual([2, 5, 0, 0]);
    expect(Array.from(table.slice(layers + 4, layers + 8))).toEqual([6, 7, 9, 0]);
    const colors = NANITE_MAX_TYPES * 8;
    expect(table[colors]).toBeCloseTo(0.1, 6);
    expect(table[colors + 1]).toBeCloseTo(0.2, 6);
    expect(table[colors + 2]).toBeCloseTo(0.3, 6);
    expect(table[colors + 4]).toBeCloseTo(1, 6);
    expect(table[colors + 5]).toBeCloseTo(0.5, 6);
    expect(table[colors + 6]).toBeCloseTo(0.25, 6);
  });
});

describe('NaniteInstanceChunks', () => {
  const types: ChunkType[] = [{ radius: 2, height: 4 }];

  function instances(count: number, fn: (i: number) => { x: number; z: number; scale?: number }): {
    a: Float32Array;
    b: Float32Array;
  } {
    const a = new Float32Array(count * 4);
    const b = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const p = fn(i);
      const s = p.scale ?? 1;
      a[i * 4] = p.x;
      a[i * 4 + 1] = 0;
      a[i * 4 + 2] = p.z;
      a[i * 4 + 3] = s;
      b[i * 4 + 2] = 0;
    }
    return { a, b };
  }

  it('splits runs at NANITE_CHUNK instances and records per-chunk boxes', () => {
    const { a, b } = instances(NANITE_CHUNK + 5, () => ({ x: 1, z: -2 }));
    const chunks = new NaniteInstanceChunks(a, b, types);
    expect(chunks.count).toBe(2);
    expect(Array.from(chunks.start)).toEqual([0, NANITE_CHUNK]);
    expect(Array.from(chunks.size)).toEqual([NANITE_CHUNK, 5]);
    expect(chunks.box[0]).toBeCloseTo(-1, 6);
    expect(chunks.box[1]).toBeCloseTo(0, 6);
    expect(chunks.box[2]).toBeCloseTo(-4, 6);
    expect(chunks.box[3]).toBeCloseTo(3, 6);
    expect(chunks.box[4]).toBeCloseTo(4, 6);
    expect(chunks.box[5]).toBeCloseTo(0, 6);
    expect(chunks.maxHeight).toBeCloseTo(4, 6);
  });

  it('breaks runs when the x/z box extent exceeds the limit', () => {
    const { a, b } = instances(3, (i) => ({ x: i * 1000, z: 0, scale: i === 2 ? 2 : 1 }));
    const chunks = new NaniteInstanceChunks(a, b, types);
    expect(chunks.count).toBe(3);
    expect(Array.from(chunks.start)).toEqual([0, 1, 2]);
    expect(chunks.maxHeight).toBeCloseTo(8, 6);
  });

  it('writes visible chunks as vec4 pairs, culls by plane and distance, and emits a zero pair when empty', () => {
    const { a, b } = instances(2, (i) => ({ x: i * 1000, z: 0 }));
    const chunks = new NaniteInstanceChunks(a, b, types);
    expect(chunks.count).toBe(2);
    const out = new Float32Array(8);
    const passAll = new Float32Array([
      0, 0, 0, 1,
      0, 0, 0, 1,
      0, 0, 0, 1,
      0, 0, 0, 1,
      0, 0, 0, 1,
      0, 0, 0, 1,
    ]);

    expect(chunks.visible(passAll, 0, 0, 0, 1e9, out)).toBe(1);
    expect(Array.from(out.slice(0, 4))).toEqual([0, 1, 1, 1]);

    // Keep x <= 10: only the chunk around x = 0 survives, so the pair's second slot is zero.
    const nearOnly = new Float32Array(passAll);
    nearOnly[0] = -1;
    nearOnly[3] = 10;
    expect(chunks.visible(nearOnly, 0, 0, 0, 1e9, out)).toBe(1);
    expect(Array.from(out.slice(0, 4))).toEqual([0, 1, 0, 0]);

    // Distance cull around the origin also drops the chunk at x = 1000.
    out.fill(-1);
    expect(chunks.visible(nearOnly, 0, 0, 0, 100, out)).toBe(1);
    expect(Array.from(out.slice(0, 4))).toEqual([0, 1, 0, 0]);

    // Nothing within 1 unit of the far chunk and near chunk frustum-culled.
    const farOnly = new Float32Array(passAll);
    farOnly[0] = 1;
    farOnly[3] = -10; // keep x >= 10
    out.fill(-1);
    expect(chunks.visible(farOnly, 0, 0, 0, 100, out)).toBe(1);
    expect(Array.from(out.slice(0, 4))).toEqual([0, 0, 0, 0]);
  });
});

describe('nanite GPU view uniform constants', () => {
  it('matches the WGSL ViewUniforms layout', () => {
    // camPos(4) + params(4) + planes(24) + types(64*4) + chunks(512 vec4)
    expect(NANITE_VIEW_UNIFORM_FLOATS).toBe(4 + 4 + 24 + NANITE_MAX_TYPES * 4 + 512 * 4);
    expect(NANITE_VIEW_UNIFORM_BYTES).toBe(NANITE_VIEW_UNIFORM_FLOATS * 4);
  });
});
