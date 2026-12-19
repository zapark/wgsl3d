// Shared helpers of the Nanite DAG builder: bounded spheres, Morton ordering, greedy meshlet clustering,
// position remapping and cluster records.
import type { NaniteBarkSource } from './types';
import { NANITE_MAX_TRIS, NANITE_MAX_VERTS } from './types';
export { NANITE_LEAF_GROUP_SIZE, NANITE_GROUP_SIZE, NANITE_MAX_TRIS, NANITE_MAX_VERTS } from './types';

export type Sphere = [number, number, number, number];

export interface Cluster {
  /** Global triangle indices (triples). */
  idx: Uint32Array;
  level: number;
  err: number;
  /** Sphere of this cluster's level (own simplification). */
  lod: Sphere;
  /** Tight sphere of the cluster's own vertices (used for culling). */
  cull: Sphere;
  parentErr: number;
  parentLod: Sphere | null;
}

export interface Leaf {
  first: number;
  base: [number, number, number];
  size: number;
}

export interface LeafCluster {
  idx: Uint32Array;
  leaves: Leaf[];
  level: number;
  err: number;
  lod: Sphere;
  cull: Sphere;
  parentErr: number;
  parentLod: Sphere | null;
}

export interface LeafVerts {
  pos: number[];
  nrm: number[];
  uv: number[];
}

/** Bounding sphere of a set of global vertex indices in `pos` (centroid centre, max distance). */
export function sphereOfPoints(pos: ArrayLike<number>, verts: Iterable<number>): Sphere {
  let cx = 0, cy = 0, cz = 0, n = 0;
  for (const v of verts) {
    cx += pos[v * 3];
    cy += pos[v * 3 + 1];
    cz += pos[v * 3 + 2];
    n++;
  }
  if (n === 0) return [0, 0, 0, 0];
  cx /= n; cy /= n; cz /= n;
  let r2 = 0;
  for (const v of verts) {
    const dx = pos[v * 3] - cx, dy = pos[v * 3 + 1] - cy, dz = pos[v * 3 + 2] - cz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d > r2) r2 = d;
  }
  return [cx, cy, cz, Math.sqrt(r2)];
}

/** Merges spheres: radius-weighted centre, then radius enclosing all. */
export function mergeSpheres(spheres: readonly Sphere[]): Sphere {
  let w = 0, cx = 0, cy = 0, cz = 0;
  for (const s of spheres) {
    w += s[3];
    cx += s[0] * s[3];
    cy += s[1] * s[3];
    cz += s[2] * s[3];
  }
  if (w > 1e-12) {
    cx /= w; cy /= w; cz /= w;
  } else if (spheres.length > 0) {
    cx = spheres[0][0]; cy = spheres[0][1]; cz = spheres[0][2];
  }
  let r = 0;
  for (const s of spheres) {
    const d = Math.hypot(s[0] - cx, s[1] - cy, s[2] - cz) + s[3];
    if (d > r) r = d;
  }
  return [cx, cy, cz, r];
}

function spread10(v: number): number {
  let x = v & 0x3ff;
  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;
  return x >>> 0;
}

function mortonCode(x: number, y: number, z: number): number {
  return ((spread10(x) << 2) | (spread10(y) << 1) | spread10(z)) >>> 0;
}

/** Indices of `points` (each with at least x,y,z at 0..2) in 10-bit Morton order over their bounds. */
export function mortonOrder(points: ReadonlyArray<ArrayLike<number>>): number[] {
  const n = points.length;
  if (n === 0) return [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]);
  }
  const sx = maxX - minX || 1, sy = maxY - minY || 1, sz = maxZ - minZ || 1;
  const codes = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const qx = Math.min(1023, Math.max(0, Math.floor(((p[0] - minX) / sx) * 1024)));
    const qy = Math.min(1023, Math.max(0, Math.floor(((p[1] - minY) / sy) * 1024)));
    const qz = Math.min(1023, Math.max(0, Math.floor(((p[2] - minZ) / sz) * 1024)));
    codes[i] = mortonCode(qx, qy, qz);
  }
  const order = Array.from({ length: n }, (_, i) => i);
  order.sort((a, b) => codes[a] - codes[b] || a - b);
  return order;
}

/** Remaps triangle indices to a compact local vertex list; returns local indices and global vertex list. */
export function compact(globalIdx: Uint32Array): { local: Uint32Array; verts: number[] } {
  const map = new Map<number, number>();
  const verts: number[] = [];
  const local = new Uint32Array(globalIdx.length);
  for (let i = 0; i < globalIdx.length; i++) {
    const v = globalIdx[i];
    let l = map.get(v);
    if (l === undefined) {
      l = verts.length;
      map.set(v, l);
      verts.push(v);
    }
    local[i] = l;
  }
  return { local, verts };
}

/**
 * Greedy meshlet clustering: edge-adjacent triangle growth seeded in Morton order, at most MAX_TRIS
 * triangles and MAX_VERTS vertices per cluster. Stands in for meshoptimizer's clusterizer with zero
 * runtime dependencies. `globalIdx` holds triangle triples into `pos`; output holds global indices too.
 */
export function meshletize(globalIdx: Uint32Array, pos: ArrayLike<number>): Uint32Array[] {
  const triCount = globalIdx.length / 3;
  if (triCount === 0) return [];
  const vertexCount = pos.length / 3;

  // triangle centroids for seed ordering
  const centroids: Array<[number, number, number]> = new Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = globalIdx[t * 3] * 3, b = globalIdx[t * 3 + 1] * 3, c = globalIdx[t * 3 + 2] * 3;
    centroids[t] = [
      (pos[a] + pos[b] + pos[c]) / 3,
      (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3,
      (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3,
    ];
  }
  const triOrder = mortonOrder(centroids);

  // edge -> triangles
  const edgeMap = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const ia = globalIdx[t * 3], ib = globalIdx[t * 3 + 1], ic = globalIdx[t * 3 + 2];
    const edges: Array<[number, number]> = [[ia, ib], [ib, ic], [ic, ia]];
    for (const [a, b] of edges) {
      if (a === b) continue;
      const key = a < b ? a * vertexCount + b : b * vertexCount + a;
      let list = edgeMap.get(key);
      if (!list) edgeMap.set(key, (list = []));
      list.push(t);
    }
  }
  const edgeKey = (ia: number, ib: number): number =>
    ia < ib ? ia * vertexCount + ib : ib * vertexCount + ia;

  const visited = new Uint8Array(triCount);
  const out: Uint32Array[] = [];
  for (const seed of triOrder) {
    if (visited[seed]) continue;
    const tris: number[] = [seed];
    const vertexSet = new Set<number>();
    const addVerts = (t: number): void => {
      vertexSet.add(globalIdx[t * 3]);
      vertexSet.add(globalIdx[t * 3 + 1]);
      vertexSet.add(globalIdx[t * 3 + 2]);
    };
    addVerts(seed);
    visited[seed] = 1;
    const candidates = new Map<number, number>(); // tri -> shared edge count with meshlet

    const expand = (t: number): void => {
      const v0 = globalIdx[t * 3], v1 = globalIdx[t * 3 + 1], v2 = globalIdx[t * 3 + 2];
      const keys = [edgeKey(v0, v1), edgeKey(v1, v2), edgeKey(v2, v0)];
      for (const key of keys) {
        const list = edgeMap.get(key);
        if (!list) continue;
        for (const nb of list) {
          if (nb === t || visited[nb]) continue;
          candidates.set(nb, (candidates.get(nb) ?? 0) + 1);
        }
      }
    };
    expand(seed);

    while (tris.length < NANITE_MAX_TRIS && candidates.size > 0) {
      let best = -1;
      let bestShared = -1;
      let bestReuse = -1;
      let bestAdded = Infinity;
      for (const [t, shared] of candidates) {
        if (visited[t]) continue;
        if (tris.length >= NANITE_MAX_TRIS) break;
        const a = globalIdx[t * 3], b = globalIdx[t * 3 + 1], c = globalIdx[t * 3 + 2];
        let added = 0;
        if (!vertexSet.has(a)) added++;
        if (!vertexSet.has(b)) added++;
        if (!vertexSet.has(c)) added++;
        if (vertexSet.size + added > NANITE_MAX_VERTS) continue;
        const reuse = 3 - added;
        if (
          shared > bestShared ||
          (shared === bestShared && reuse > bestReuse) ||
          (shared === bestShared && reuse === bestReuse && added < bestAdded)
        ) {
          best = t;
          bestShared = shared;
          bestReuse = reuse;
          bestAdded = added;
        }
      }
      if (best < 0) break;
      candidates.delete(best);
      visited[best] = 1;
      tris.push(best);
      addVerts(best);
      expand(best);
    }

    const idx = new Uint32Array(tris.length * 3);
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      idx[i * 3] = globalIdx[t * 3];
      idx[i * 3 + 1] = globalIdx[t * 3 + 1];
      idx[i * 3 + 2] = globalIdx[t * 3 + 2];
    }
    out.push(idx);
  }
  return out;
}

export function makeCluster(idx: Uint32Array, pos: ArrayLike<number>, level: number, err: number, lod: Sphere | null): Cluster {
  const verts = new Set<number>();
  for (let i = 0; i < idx.length; i++) verts.add(idx[i]);
  const cull = sphereOfPoints(pos, verts);
  return { idx, level, err, lod: lod ?? cull, cull, parentErr: 1e30, parentLod: null };
}

/**
 * Maps vertices to shared representatives for vertices at the same position (within 1e-4 of the model
 * scale), like meshoptimizer's generatePositionRemap: split vertices at UV/normal seams count as one
 * for adjacency grouping and boundary locking.
 */
export function positionRemap(pos: Float32Array): Int32Array {
  const nv = pos.length / 3;
  const remap = new Int32Array(nv);
  const map = new Map<string, number>();
  let next = 0;
  for (let i = 0; i < nv; i++) {
    const key = `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
    let r = map.get(key);
    if (r === undefined) {
      r = next++;
      map.set(key, r);
    }
    remap[i] = r;
  }
  return remap;
}

/** Converts a bark mesh source into a plain mesh part plus a 5-float attribute array [nx ny nz u v]. */
export function packBarkAttributes(source: NaniteBarkSource): Float32Array {
  const nv = source.pos.length / 3;
  const attr = new Float32Array(nv * 5);
  for (let i = 0; i < nv; i++) {
    attr[i * 5] = source.nrm[i * 3];
    attr[i * 5 + 1] = source.nrm[i * 3 + 1];
    attr[i * 5 + 2] = source.nrm[i * 3 + 2];
    attr[i * 5 + 3] = source.uv[i * 2];
    attr[i * 5 + 4] = source.uv[i * 2 + 1];
  }
  return attr;
}
