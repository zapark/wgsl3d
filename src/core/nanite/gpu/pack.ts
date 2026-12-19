// Packs one or more Nanite DAGs and an instance list into the merged GPU
// buffers of the GPU-driven pipeline (threejs-nanites gpu/buffers.ts).
import type { NaniteDag } from '../types';
import { NANITE_META_WORDS, NANITE_RECORD_FLOATS, NANITE_VERTEX_FLOATS } from '../types';
import { NANITE_MAX_TYPES } from './constants';

/** Floats per instance: a = (x, y, z, scale), b = (cos yaw, sin yaw, type, user), c = (r, g, b, 0). */
export const NANITE_INSTANCE_FLOATS = 12;

/** Floats per cluster record in the GPU storage buffer: 4 record vec4s + 1 metadata vec4. */
export const NANITE_CLUSTER_DATA_FLOATS = 20;

/** One DAG type source for `packNaniteData`. */
export interface NaniteTypeSource {
  dag: NaniteDag;
  name?: string;
  /** Texture-array layer for bark clusters. Defaults to the type index. */
  barkLayer?: number;
  /** Texture-array layer for leaf clusters. Defaults to the type index. */
  leafLayer?: number;
  /** RGB multiplier applied to sampled bark / leaf albedo. Defaults to white. */
  color?: readonly [number, number, number];
  /**
   * Local top height above the base plane (y = 0). Used for the per-instance
   * center (height / 2), projected-height error test and the type bounding
   * radius. Defaults to the highest vertex y of the DAG.
   */
  height?: number;
  /** Instance pixel height below which the type switches to an impostor (0 = never; phase 2 placeholder). */
  impostorPx?: number;
  /** Override the instance bounding radius (local space, around y = height / 2). */
  radius?: number;
}

/** One instance for `packNaniteData`. */
export interface NaniteInstanceSource {
  x: number;
  y: number;
  z: number;
  /** Uniform scale. Defaults to 1. */
  scale?: number;
  /** Rotation around +Y in radians. Defaults to 0. */
  yaw?: number;
  /** Type index. Defaults to 0. */
  type?: number;
  /** Free per-instance 32-bit attribute (copied to instance data `.w`). Defaults to 0. */
  user?: number;
  /** Per-instance RGB albedo multiplier. Defaults to `[1, 1, 1]`. */
  tint?: readonly [number, number, number];
}

/** Packed per-type table entry; `typeInfo` = (firstCluster, clusterCount, radius, height). */
export interface NanitePackedType {
  name: string;
  firstCluster: number;
  clusterCount: number;
  radius: number;
  height: number;
  barkLayer: number;
  leafLayer: number;
  color: [number, number, number];
  impostorPx: number;
  barkClusters: number;
  leafClusters: number;
}

/** Merged GPU buffer contents for a packed scene. */
export interface NanitePackedData {
  /** Packed vertices [x y z u nx ny nz v], all types concatenated. */
  vtx: Float32Array;
  /** Triangle indices (bark) / leaf triangle-list vertex ids, rebased per type. */
  idx: Uint32Array;
  /** Per cluster: lod4, parentLod4, cull4, [err, parentErr, level, kind], metadata [firstIndex, tris, level, kind] (bitcast). */
  clusterData: Float32Array;
  /** Per instance: a = (x, y, z, scale), b = (cos yaw, sin yaw, type, user), c = (tint r, g, b, 0). */
  instances: Float32Array;
  instanceCount: number;
  types: NanitePackedType[];
  totalClusters: number;
  maxHeight: number;
}

/**
 * Packs types and instances into the merged buffers consumed by `NaniteRenderer`.
 * Clusters of each type are sorted by descending parent error so the instance
 * pass can binary-search the visible prefix in object space.
 */
export function packNaniteData(
  types: readonly NaniteTypeSource[],
  instances: readonly NaniteInstanceSource[],
): NanitePackedData {
  if (types.length === 0) {
    throw new Error('[wgsl-engine] NaniteRenderer requires at least one type.');
  }
  if (types.length > NANITE_MAX_TYPES) {
    throw new Error(`[wgsl-engine] NaniteRenderer supports at most ${NANITE_MAX_TYPES} types, got ${types.length}.`);
  }

  let totalVerts = 0;
  let totalIdx = 0;
  let totalClusters = 0;
  for (const source of types) {
    const { dag } = source;
    const nv = dag.vtx.length / NANITE_VERTEX_FLOATS;
    const nc = dag.meta.length / NANITE_META_WORDS;
    if (dag.rec.length !== nc * NANITE_RECORD_FLOATS) {
      throw new Error('[wgsl-engine] Nanite DAG record / metadata counts do not match.');
    }
    totalVerts += nv;
    totalIdx += dag.idx.length;
    totalClusters += nc;
  }

  const vtx = new Float32Array(totalVerts * NANITE_VERTEX_FLOATS);
  const idx = new Uint32Array(totalIdx);
  const clusterData = new Float32Array(totalClusters * NANITE_CLUSTER_DATA_FLOATS);
  const clusterUints = new Uint32Array(clusterData.buffer);
  const packedTypes: NanitePackedType[] = [];

  let vo = 0;
  let io = 0;
  let co = 0;
  for (let ti = 0; ti < types.length; ti++) {
    const source = types[ti];
    const { dag } = source;
    const nv = dag.vtx.length / NANITE_VERTEX_FLOATS;
    const nc = dag.meta.length / NANITE_META_WORDS;

    let height = source.height ?? 0;
    if (source.height === undefined) {
      let maxY = -Infinity;
      for (let i = 0; i < nv; i++) maxY = Math.max(maxY, dag.vtx[i * 8 + 1]);
      height = maxY;
    }
    if (!(height > 0)) height = 1;
    const cy = height / 2;

    const order = Array.from({ length: nc }, (_, i) => i);
    order.sort((a, b) => dag.rec[b * NANITE_RECORD_FLOATS + 13] - dag.rec[a * NANITE_RECORD_FLOATS + 13]);

    let radius = source.radius ?? 0;
    const computeRadius = source.radius === undefined;
    let barkClusters = 0;
    let leafClusters = 0;
    const firstCluster = co;

    vtx.set(dag.vtx, vo * NANITE_VERTEX_FLOATS);
    for (const src of order) {
      const srcBase = src * NANITE_META_WORDS;
      const tris = dag.meta[srcBase + 1];
      const firstSrc = dag.meta[srcBase];
      const kind = dag.meta[srcBase + 3];
      const dstBase = co * NANITE_CLUSTER_DATA_FLOATS;
      const recBase = src * NANITE_RECORD_FLOATS;
      clusterData.set(dag.rec.subarray(recBase, recBase + NANITE_RECORD_FLOATS), dstBase);
      clusterUints[dstBase + 16] = io;
      clusterUints[dstBase + 17] = tris;
      clusterUints[dstBase + 18] = dag.meta[srcBase + 2];
      clusterUints[dstBase + 19] = kind;
      for (let i = 0; i < tris * 3; i++) idx[io + i] = dag.idx[firstSrc + i] + vo;
      if (kind === 0) barkClusters++;
      else leafClusters++;
      if (computeRadius) {
        for (let s = 0; s < 3; s++) {
          const sphere = recBase + s * 4;
          const r =
            Math.hypot(
              dag.rec[sphere],
              dag.rec[sphere + 1] - cy,
              dag.rec[sphere + 2],
            ) + dag.rec[sphere + 3];
          if (r > radius) radius = r;
        }
      }
      io += tris * 3;
      co++;
    }
    if (computeRadius && radius === 0) radius = Math.hypot(height / 2, 0.001);

    const typeIndex = packedTypes.length;
    packedTypes.push({
      name: source.name ?? `type-${typeIndex}`,
      firstCluster,
      clusterCount: nc,
      radius,
      height,
      barkLayer: source.barkLayer ?? typeIndex,
      leafLayer: source.leafLayer ?? typeIndex,
      color: source.color ? [source.color[0], source.color[1], source.color[2]] : [1, 1, 1],
      impostorPx: source.impostorPx ?? 0,
      barkClusters,
      leafClusters,
    });
    vo += nv;
  }

  const packedInstances = packNaniteInstances(packedTypes, instances);

  return {
    vtx,
    idx,
    clusterData,
    instances: packedInstances.data,
    instanceCount: packedInstances.instanceCount,
    types: packedTypes,
    totalClusters: totalClusters,
    maxHeight: packedInstances.maxHeight,
  };
}

/** Result of packing only the instance table (used for lightweight runtime updates). */
export interface NanitePackedInstances {
  data: Float32Array;
  instanceCount: number;
  maxHeight: number;
}

/**
 * Packs instances against an existing packed type table without touching DAG
 * buffers. Throws when an instance references an unknown type or has an
 * invalid tint.
 */
export function packNaniteInstances(
  types: readonly NanitePackedType[],
  instances: readonly NaniteInstanceSource[],
): NanitePackedInstances {
  const data = new Float32Array(instances.length * NANITE_INSTANCE_FLOATS);
  let maxHeight = 0;
  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    const typeIndex = inst.type ?? 0;
    if (!Number.isInteger(typeIndex) || typeIndex < 0 || typeIndex >= types.length) {
      throw new Error(`[wgsl-engine] Nanite instance ${i} references unknown type ${String(typeIndex)}.`);
    }
    const scale = inst.scale ?? 1;
    const yaw = inst.yaw ?? 0;
    const tint = inst.tint;
    let tr = 1;
    let tg = 1;
    let tb = 1;
    if (tint !== undefined) {
      tr = tint[0];
      tg = tint[1];
      tb = tint[2];
      if (!Number.isFinite(tr) || !Number.isFinite(tg) || !Number.isFinite(tb)) {
        throw new Error(`[wgsl-engine] Nanite instance ${i} tint must contain three finite numbers.`);
      }
    }
    const base = i * NANITE_INSTANCE_FLOATS;
    data[base] = inst.x;
    data[base + 1] = inst.y;
    data[base + 2] = inst.z;
    data[base + 3] = scale;
    data[base + 4] = Math.cos(yaw);
    data[base + 5] = Math.sin(yaw);
    data[base + 6] = typeIndex;
    data[base + 7] = inst.user ?? 0;
    data[base + 8] = tr;
    data[base + 9] = tg;
    data[base + 10] = tb;
    data[base + 11] = 0;
    maxHeight = Math.max(maxHeight, types[typeIndex].height * scale);
  }
  return { data, instanceCount: instances.length, maxHeight };
}

/** Builds the per-type uniform table (typeInfo, layers, colors) as one Float32Array (3 × 64 vec4). */
export function packTypeUniforms(types: readonly NanitePackedType[]): Float32Array {
  const data = new Float32Array(NANITE_MAX_TYPES * 12);
  for (let i = 0; i < types.length; i++) {
    const t = types[i];
    const info = i * 4;
    data[info] = t.firstCluster;
    data[info + 1] = t.clusterCount;
    data[info + 2] = t.radius;
    data[info + 3] = t.height;
    const layers = NANITE_MAX_TYPES * 4 + i * 4;
    data[layers] = t.barkLayer;
    data[layers + 1] = t.leafLayer;
    data[layers + 2] = t.impostorPx;
    data[layers + 3] = 0;
    const colors = NANITE_MAX_TYPES * 8 + i * 4;
    data[colors] = t.color[0];
    data[colors + 1] = t.color[1];
    data[colors + 2] = t.color[2];
    data[colors + 3] = 1;
  }
  return data;
}
