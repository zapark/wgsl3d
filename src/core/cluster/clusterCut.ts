import type { GeometryData } from '../buffer/Geometry';
import type { Frustum } from '../math/Frustum';
import { Vec3 } from '../math/Vec3';
import type { ClusterDag, ClusterNode } from './clusterDag';
import { CLUSTER_VERTEX_FLOATS } from './clusterDag';

/** Vector input accepted by cluster cut selection (a `Vec3` or `[x, y, z]` tuple). */
export type ClusterVec3Like = { readonly x: number; readonly y: number; readonly z: number } | readonly [number, number, number];

/** Structural matrix input (matches `Mat4.elements`, column-major). */
export interface ClusterMat4Like {
  readonly elements: ArrayLike<number>;
}

/** Result of selecting a cut through the cluster DAG for one view. */
export interface ClusterCut {
  /** Selected cluster ids in depth-first traversal order. */
  clusterIds: number[];
  /** Total triangles covered by the selected clusters. */
  triangleCount: number;
  /** Number of selected clusters per DAG level (index 0 = leaf level). */
  levelCounts: number[];
  /** Number of selected clusters. */
  totalClusters: number;
  /** Highest DAG level among the selected clusters (0 for an empty cut). */
  maxLevel: number;
}

export interface ClusterCutOptions {
  /** Camera position in the DAG's local space. */
  viewPosition: ClusterVec3Like;
  /**
   * Pixels per unit size at unit distance (`viewportHeight * projection[5] / 2`
   * for a perspective camera). The projected error of a cluster is
   * `error * projectionScale / max(distance, 1e-6)`.
   */
  projectionScale: number;
  /** Maximum allowed projected error in pixels before descending to children. Defaults to 2. */
  errorThreshold?: number;
  /** Optional world-space frustum used to reject clusters outside the view. */
  frustum?: Frustum | null;
  /** World matrix of the mesh; required when `frustum` is provided. */
  worldMatrix?: ClusterMat4Like | null;
}

export interface AssembleClusterCutOptions {
  /** Optional per-cluster RGB override applied to every vertex color of that cluster. */
  colorForCluster?: (cluster: ClusterNode) => readonly [number, number, number] | null;
}

/** Builds cut statistics from an explicit list of cluster ids (validates ids and indices). */
export function buildClusterCut(dag: ClusterDag, clusterIds: readonly number[]): ClusterCut {
  if (!dag || !Array.isArray(dag.clusters)) {
    throw new Error('[wgsl-engine] buildClusterCut requires a cluster DAG.');
  }
  const levelCounts = new Array<number>(Math.max(1, dag.levels)).fill(0);
  const ids: number[] = [];
  let triangleCount = 0;
  let maxLevel = 0;
  for (const id of clusterIds) {
    if (!Number.isInteger(id) || id < 0 || id >= dag.clusters.length) {
      throw new RangeError(
        `[wgsl-engine] Cluster id must be an integer between 0 and ${dag.clusters.length - 1}, got ${id}.`,
      );
    }
    const node = dag.clusters[id];
    ids.push(id);
    levelCounts[node.level] = (levelCounts[node.level] ?? 0) + 1;
    triangleCount += node.indexCount / 3;
    if (node.level > maxLevel) maxLevel = node.level;
  }
  return {
    clusterIds: ids,
    triangleCount,
    levelCounts,
    totalClusters: ids.length,
    maxLevel,
  };
}

/**
 * Selects a view-dependent LOD cut through the cluster DAG. Starting from the
 * roots, a cluster is selected when its projected geometric error is within
 * `errorThreshold` pixels (or it has no children / is outside the frustum);
 * otherwise traversal descends into its children.
 */
export function selectClusterCut(dag: ClusterDag, options: ClusterCutOptions): ClusterCut {
  if (!dag || !Array.isArray(dag.clusters) || dag.roots.length === 0) {
    throw new Error('[wgsl-engine] selectClusterCut requires a non-empty cluster DAG.');
  }
  const [vx, vy, vz] = readVec3(options.viewPosition, 'viewPosition');
  if (!Number.isFinite(options.projectionScale) || options.projectionScale <= 0) {
    throw new RangeError(
      `[wgsl-engine] selectClusterCut projectionScale must be a finite number > 0, got ${options.projectionScale}.`,
    );
  }
  const errorThreshold = options.errorThreshold ?? 2;
  if (!Number.isFinite(errorThreshold) || errorThreshold < 0) {
    throw new RangeError(
      `[wgsl-engine] selectClusterCut errorThreshold must be a finite number >= 0, got ${errorThreshold}.`,
    );
  }
  const frustum = options.frustum ?? null;
  const worldMatrix = options.worldMatrix ?? null;
  if (frustum && !worldMatrix) {
    throw new Error('[wgsl-engine] selectClusterCut requires worldMatrix when frustum is provided.');
  }
  let frustumScale = 1;
  if (frustum && worldMatrix) {
    const e = worldMatrix.elements;
    const sx = Math.hypot(e[0], e[1], e[2]);
    const sy = Math.hypot(e[4], e[5], e[6]);
    const sz = Math.hypot(e[8], e[9], e[10]);
    frustumScale = Math.max(sx, sy, sz);
  }

  const selected: number[] = [];
  const stack: number[] = [];
  for (let i = dag.roots.length - 1; i >= 0; i--) stack.push(dag.roots[i]);
  const worldCenter = new Vec3();
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = dag.clusters[id];
    if (frustum && worldMatrix) {
      const e = worldMatrix.elements;
      const cx = node.center[0];
      const cy = node.center[1];
      const cz = node.center[2];
      worldCenter.set(
        e[0] * cx + e[4] * cy + e[8] * cz + e[12],
        e[1] * cx + e[5] * cy + e[9] * cz + e[13],
        e[2] * cx + e[6] * cy + e[10] * cz + e[14],
      );
      if (!frustum.intersectsSphere(worldCenter, node.radius * frustumScale)) {
        continue;
      }
    }
    let descend = false;
    if (node.children.length > 0) {
      const dx = node.center[0] - vx;
      const dy = node.center[1] - vy;
      const dz = node.center[2] - vz;
      const distance = Math.hypot(dx, dy, dz);
      const projectedError = (node.error * options.projectionScale) / Math.max(distance, 1e-6);
      descend = projectedError > errorThreshold;
    }
    if (descend) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    } else {
      selected.push(id);
    }
  }
  return buildClusterCut(dag, selected);
}

/**
 * Merges the geometry of the selected clusters into one `GeometryData` (for
 * export, tests or tools that need a single mesh). Indices are rebased to the
 * merged vertex array.
 */
export function assembleClusterCut(
  dag: ClusterDag,
  clusterIds: readonly number[],
  options: AssembleClusterCutOptions = {},
): GeometryData {
  buildClusterCut(dag, clusterIds);
  let totalVertices = 0;
  let totalIndices = 0;
  for (const id of clusterIds) {
    const node = dag.clusters[id];
    totalVertices += node.vertexCount;
    totalIndices += node.indexCount;
  }
  const vertices = new Float32Array(totalVertices * CLUSTER_VERTEX_FLOATS);
  const indices = new Uint32Array(totalIndices);
  let vertexOut = 0;
  let indexOut = 0;
  for (const id of clusterIds) {
    const node = dag.clusters[id];
    const vertexFloats = node.vertexCount * CLUSTER_VERTEX_FLOATS;
    vertices.set(
      dag.vertices.subarray(node.vertexOffset * CLUSTER_VERTEX_FLOATS, node.vertexOffset * CLUSTER_VERTEX_FLOATS + vertexFloats),
      vertexOut * CLUSTER_VERTEX_FLOATS,
    );
    const color = options.colorForCluster ? options.colorForCluster(node) : null;
    if (color) {
      for (let v = 0; v < node.vertexCount; v++) {
        const base = (vertexOut + v) * CLUSTER_VERTEX_FLOATS + 6;
        vertices[base] = color[0];
        vertices[base + 1] = color[1];
        vertices[base + 2] = color[2];
      }
    }
    for (let k = 0; k < node.indexCount; k++) {
      indices[indexOut + k] = dag.indices[node.indexOffset + k] - node.vertexOffset + vertexOut;
    }
    vertexOut += node.vertexCount;
    indexOut += node.indexCount;
  }
  return { vertices, indices };
}

function readVec3(value: ClusterVec3Like, label: string): [number, number, number] {
  let x: number, y: number, z: number;
  if (Array.isArray(value)) {
    x = value[0];
    y = value[1];
    z = value[2];
  } else {
    const v = value as { x: number; y: number; z: number };
    x = v.x;
    y = v.y;
    z = v.z;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(`[wgsl-engine] ${label} must contain finite numbers.`);
  }
  return [x, y, z];
}
