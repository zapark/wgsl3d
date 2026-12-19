import type { ClusterDag } from './clusterDag';

/** Workgroup size of the GPU cluster-cut compute shader. */
export const CLUSTER_CULL_WORKGROUP_SIZE = 64;
/** Words per packed cluster record (16 = 64 bytes, four vec4 lanes). */
export const CLUSTER_RECORD_WORDS = 16;
/** Bytes per packed cluster record. */
export const CLUSTER_RECORD_BYTES = CLUSTER_RECORD_WORDS * 4;
/** Words per indexed indirect draw argument block (20 bytes). */
export const CLUSTER_DRAW_ARGS_WORDS = 5;
/** Bytes per indexed indirect draw argument block. */
export const CLUSTER_DRAW_ARGS_BYTES = CLUSTER_DRAW_ARGS_WORDS * 4;
/** Number of per-level counters in the GPU cut statistics buffer. */
export const CLUSTER_CUT_MAX_LEVELS = 16;
/** Words in the GPU cut statistics buffer: visibleClusters, visibleTriangles, then one counter per level. */
export const CLUSTER_CUT_STATS_WORDS = 2 + CLUSTER_CUT_MAX_LEVELS;

/** Result of a GPU cluster cut readback (`Renderer.readClusterCullingStats`). */
export interface ClusterCullingStats {
  /** Total clusters in the DAG. */
  totalClusters: number;
  /** Clusters selected by the cut and submitted as indirect draws. */
  visibleClusters: number;
  /** Triangles covered by the selected clusters. */
  visibleTriangles: number;
  /** Selected clusters per DAG level (index 0 = leaves). */
  levelCounts: number[];
}

const NO_PARENT = 0xffffffff;

/**
 * Packs every cluster of `dag` into 64-byte GPU records (four vec4 lanes):
 * - lane 0 (f32): bounding sphere center xyz, radius
 * - lane 1 (f32): geometric error in x
 * - lane 2 (u32): indexOffset, indexCount, parent id (0xffffffff for roots), hasChildren (0/1)
 * - lane 3 (u32): level in x
 *
 * Lanes match the `ClusterRecord` struct in `CLUSTER_CUT_WGSL`.
 */
export function packClusterRecords(dag: ClusterDag): ArrayBuffer {
  const count = dag.clusters.length;
  const buffer = new ArrayBuffer(count * CLUSTER_RECORD_BYTES);
  const floats = new Float32Array(buffer);
  const uints = new Uint32Array(buffer);
  for (let i = 0; i < count; i++) {
    const cluster = dag.clusters[i];
    const base = i * CLUSTER_RECORD_WORDS;
    floats[base + 0] = cluster.center[0];
    floats[base + 1] = cluster.center[1];
    floats[base + 2] = cluster.center[2];
    floats[base + 3] = cluster.radius;
    floats[base + 4] = cluster.error;
    uints[base + 8] = cluster.indexOffset;
    uints[base + 9] = cluster.indexCount;
    uints[base + 10] = cluster.parent < 0 ? NO_PARENT : cluster.parent;
    uints[base + 11] = cluster.children.length > 0 ? 1 : 0;
    uints[base + 12] = cluster.level;
  }
  return buffer;
}

/**
 * Decodes the GPU cut statistics words (`visibleClusters`, `visibleTriangles`,
 * then `CLUSTER_CUT_MAX_LEVELS` per-level counters) into a `ClusterCullingStats`.
 */
export function decodeClusterCullingStats(
  words: Uint32Array,
  totalClusters: number,
  levels: number,
): ClusterCullingStats {
  const levelCount = Math.max(1, Math.floor(levels));
  const levelCounts: number[] = [];
  for (let i = 0; i < levelCount; i++) {
    levelCounts.push(words[2 + i] ?? 0);
  }
  return {
    totalClusters,
    visibleClusters: Math.min(words[0] ?? 0, totalClusters),
    visibleTriangles: words[1] ?? 0,
    levelCounts,
  };
}
