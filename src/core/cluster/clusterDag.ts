import type { GeometryData } from '../buffer/Geometry';

/** Floats per vertex in the interleaved engine vertex layout `[pos3, normal3, color3, uv2]`. */
export const CLUSTER_VERTEX_FLOATS = 11;
/** Default maximum number of triangles stored in one cluster. */
export const DEFAULT_CLUSTER_MAX_TRIANGLES = 64;
/** Default ratio of parent triangles to the combined child triangle count. */
export const DEFAULT_CLUSTER_TARGET_RATIO = 0.5;
/** Default number of child clusters merged into one parent cluster. */
export const DEFAULT_CLUSTER_BRANCHING_FACTOR = 2;

export interface ClusterDagOptions {
  /** Maximum triangles per cluster (including simplified parent clusters). Defaults to 64. */
  maxTriangles?: number;
  /**
   * Target ratio of a parent cluster's triangle count to the total triangles of
   * its children. Must be in (0, 1). Defaults to 0.5.
   */
  targetRatio?: number;
  /** Number of child clusters merged into one parent cluster. Integer >= 2. Defaults to 2. */
  branchingFactor?: number;
  /** Optional asset name stored in `.wglmesh` metadata. Defaults to `'cluster-dag'`. */
  name?: string;
}

/**
 * One node in the cluster DAG. A node owns a contiguous slice of the DAG's
 * shared `vertices` (in vertex records) and `indices` (absolute vertex indices).
 * Level 0 nodes are the finest leaf clusters built from the source triangles;
 * higher levels are simplified parents. Each node references its finer child
 * clusters and stores an object-space geometric error estimate.
 */
export interface ClusterNode {
  id: number;
  level: number;
  /** Parent cluster id, or -1 for roots. */
  parent: number;
  /** Direct child cluster ids (empty for leaves). */
  children: number[];
  /** Offset into the DAG vertex array, in vertex records (multiply by 11 for floats). */
  vertexOffset: number;
  vertexCount: number;
  /** Offset into the DAG index array, in index elements. */
  indexOffset: number;
  indexCount: number;
  /** Local-space bounding sphere center. */
  center: [number, number, number];
  /** Local-space bounding sphere radius. */
  radius: number;
  /** Estimated object-space geometric error relative to the source surface (0 for leaves). */
  error: number;
  boundsMin: [number, number, number];
  boundsMax: [number, number, number];
}

/**
 * Offline-built cluster hierarchy for a mesh. `vertices` and `indices` hold all
 * cluster geometry; indices are absolute into `vertices` so a cluster can be
 * drawn directly with `drawIndexed(indexCount, 1, indexOffset, 0)`.
 */
export interface ClusterDag {
  name: string;
  vertices: Float32Array;
  indices: Uint32Array;
  clusters: ClusterNode[];
  roots: number[];
  /** Number of hierarchy levels (1 when the whole mesh fits in one leaf cluster). */
  levels: number;
  maxTriangles: number;
  targetRatio: number;
  branchingFactor: number;
  sourceTriangles: number;
  sourceVertices: number;
}

interface WorkingMesh {
  vertices: Float32Array;
  /** Local 0-based indices into `vertices`. */
  indices: number[];
}

interface MeshBounds {
  center: [number, number, number];
  radius: number;
  boundsMin: [number, number, number];
  boundsMax: [number, number, number];
}

const VERTEX_FLOATS = CLUSTER_VERTEX_FLOATS;

/**
 * Builds an offline cluster DAG with simplified LOD levels from raw geometry data.
 * Leaves are Morton-sorted chunks of `maxTriangles`; parents merge spatially
 * adjacent children and are simplified with boundary-locked quadric edge collapse.
 */
export function buildClusterDag(data: GeometryData, options: ClusterDagOptions = {}): ClusterDag {
  const maxTriangles = options.maxTriangles ?? DEFAULT_CLUSTER_MAX_TRIANGLES;
  if (!Number.isInteger(maxTriangles) || maxTriangles < 1) {
    throw new RangeError(`[wgsl-engine] buildClusterDag maxTriangles must be an integer >= 1, got ${maxTriangles}.`);
  }
  const targetRatio = options.targetRatio ?? DEFAULT_CLUSTER_TARGET_RATIO;
  if (!Number.isFinite(targetRatio) || targetRatio <= 0 || targetRatio >= 1) {
    throw new RangeError(`[wgsl-engine] buildClusterDag targetRatio must be in (0, 1), got ${targetRatio}.`);
  }
  const branchingFactor = options.branchingFactor ?? DEFAULT_CLUSTER_BRANCHING_FACTOR;
  if (!Number.isInteger(branchingFactor) || branchingFactor < 2) {
    throw new RangeError(`[wgsl-engine] buildClusterDag branchingFactor must be an integer >= 2, got ${branchingFactor}.`);
  }
  const name = options.name ?? 'cluster-dag';
  if (typeof name !== 'string') {
    throw new Error('[wgsl-engine] buildClusterDag name must be a string.');
  }

  const sourceVertices = data.vertices;
  const sourceIndices = data.indices;
  if (sourceVertices.length % VERTEX_FLOATS !== 0) {
    throw new Error(
      `[wgsl-engine] buildClusterDag expects ${VERTEX_FLOATS} floats per vertex, got ${sourceVertices.length} floats.`,
    );
  }
  if (sourceIndices.length === 0 || sourceIndices.length % 3 !== 0) {
    throw new Error(
      `[wgsl-engine] buildClusterDag expects a non-empty triangle index list (length divisible by 3), got ${sourceIndices.length}.`,
    );
  }
  const sourceVertexCount = sourceVertices.length / VERTEX_FLOATS;
  for (let i = 0; i < sourceIndices.length; i++) {
    if (sourceIndices[i] >= sourceVertexCount) {
      throw new RangeError(
        `[wgsl-engine] buildClusterDag index ${sourceIndices[i]} at position ${i} exceeds vertex count ${sourceVertexCount}.`,
      );
    }
  }

  const clusters: ClusterNode[] = [];
  const vertexChunks: Float32Array[] = [];
  const indexChunks: Uint32Array[] = [];
  const working = new Map<number, WorkingMesh>();
  let totalVertexCount = 0;
  let totalIndexCount = 0;

  const appendCluster = (mesh: WorkingMesh, level: number, children: number[], error: number): number => {
    const vertexCount = mesh.vertices.length / VERTEX_FLOATS;
    const bounds = computeBounds(mesh.vertices);
    const id = clusters.length;
    const vertexOffset = totalVertexCount;
    const indexOffset = totalIndexCount;
    const globalIndices = new Uint32Array(mesh.indices.length);
    for (let i = 0; i < mesh.indices.length; i++) {
      globalIndices[i] = mesh.indices[i] + vertexOffset;
    }
    clusters.push({
      id,
      level,
      parent: -1,
      children: [...children],
      vertexOffset,
      vertexCount,
      indexOffset,
      indexCount: mesh.indices.length,
      // Quantize to float32 so a built DAG matches its `.wglmesh` roundtrip exactly.
      center: [Math.fround(bounds.center[0]), Math.fround(bounds.center[1]), Math.fround(bounds.center[2])],
      radius: Math.fround(bounds.radius),
      error: Math.fround(error),
      boundsMin: [Math.fround(bounds.boundsMin[0]), Math.fround(bounds.boundsMin[1]), Math.fround(bounds.boundsMin[2])],
      boundsMax: [Math.fround(bounds.boundsMax[0]), Math.fround(bounds.boundsMax[1]), Math.fround(bounds.boundsMax[2])],
    });
    vertexChunks.push(mesh.vertices);
    indexChunks.push(globalIndices);
    working.set(id, mesh);
    totalVertexCount += vertexCount;
    totalIndexCount += mesh.indices.length;
    return id;
  };

  // Leaf level: sort triangles by the Morton code of their centroid so each
  // chunk of maxTriangles consecutive triangles is spatially coherent.
  const triangleCount = sourceIndices.length / 3;
  const sourceBounds = computeBounds(sourceVertices);
  const [minX, minY, minZ] = sourceBounds.boundsMin;
  const sizeX = sourceBounds.boundsMax[0] - minX;
  const sizeY = sourceBounds.boundsMax[1] - minY;
  const sizeZ = sourceBounds.boundsMax[2] - minZ;
  const codes = new Uint32Array(triangleCount);
  for (let t = 0; t < triangleCount; t++) {
    const a = sourceIndices[t * 3] * VERTEX_FLOATS;
    const b = sourceIndices[t * 3 + 1] * VERTEX_FLOATS;
    const c = sourceIndices[t * 3 + 2] * VERTEX_FLOATS;
    const cx = (sourceVertices[a] + sourceVertices[b] + sourceVertices[c]) / 3;
    const cy = (sourceVertices[a + 1] + sourceVertices[b + 1] + sourceVertices[c + 1]) / 3;
    const cz = (sourceVertices[a + 2] + sourceVertices[b + 2] + sourceVertices[c + 2]) / 3;
    const qx = sizeX > 0 ? Math.min(1023, Math.max(0, Math.floor(((cx - minX) / sizeX) * 1024))) : 0;
    const qy = sizeY > 0 ? Math.min(1023, Math.max(0, Math.floor(((cy - minY) / sizeY) * 1024))) : 0;
    const qz = sizeZ > 0 ? Math.min(1023, Math.max(0, Math.floor(((cz - minZ) / sizeZ) * 1024))) : 0;
    codes[t] = morton3D(qx, qy, qz);
  }
  const order = new Array<number>(triangleCount);
  for (let i = 0; i < triangleCount; i++) order[i] = i;
  order.sort((a, b) => codes[a] - codes[b] || a - b);

  let current: number[] = [];
  for (let start = 0; start < triangleCount; start += maxTriangles) {
    const end = Math.min(triangleCount, start + maxTriangles);
    const remap = new Map<number, number>();
    const localSource: number[] = [];
    const localIndices: number[] = [];
    for (let i = start; i < end; i++) {
      const t = order[i];
      for (let corner = 0; corner < 3; corner++) {
        const sourceId = sourceIndices[t * 3 + corner];
        let localId = remap.get(sourceId);
        if (localId === undefined) {
          localId = localSource.length;
          remap.set(sourceId, localId);
          localSource.push(sourceId);
        }
        localIndices.push(localId);
      }
    }
    const vertices = new Float32Array(localSource.length * VERTEX_FLOATS);
    for (let i = 0; i < localSource.length; i++) {
      const sourceBase = localSource[i] * VERTEX_FLOATS;
      vertices.set(sourceVertices.subarray(sourceBase, sourceBase + VERTEX_FLOATS), i * VERTEX_FLOATS);
    }
    current.push(appendCluster({ vertices, indices: localIndices }, 0, [], 0));
  }

  // Coarser levels: merge spatially adjacent clusters and simplify the combined
  // geometry with boundary-locked quadric edge collapse until a single root remains.
  let nextLevel = 1;
  while (current.length > 1) {
    const groups = buildGroups(current.length, branchingFactor);
    const next: number[] = [];
    for (const [start, end] of groups) {
      const childIds = current.slice(start, end);
      const childMeshes: WorkingMesh[] = [];
      let childError = 0;
      for (const childId of childIds) {
        const mesh = working.get(childId);
        if (!mesh) throw new Error(`[wgsl-engine] buildClusterDag lost working geometry for cluster ${childId}.`);
        childMeshes.push(mesh);
        childError = Math.max(childError, clusters[childId].error);
      }
      const merged = mergeWorkingMeshes(childMeshes);
      const combinedTriangles = merged.indices.length / 3;
      const targetTriangles = Math.max(
        1,
        Math.min(maxTriangles, Math.floor(combinedTriangles * targetRatio)),
      );
      const simplified = simplifyMesh(merged, targetTriangles);
      const parentId = appendCluster(simplified.mesh, nextLevel, childIds, childError + simplified.error);
      for (const childId of childIds) {
        clusters[childId].parent = parentId;
        working.delete(childId);
      }
      next.push(parentId);
    }
    current = next;
    nextLevel++;
  }

  const vertices = concatFloat32(vertexChunks, totalVertexCount * VERTEX_FLOATS);
  const indices = concatUint32(indexChunks, totalIndexCount);
  let levels = 0;
  for (const cluster of clusters) levels = Math.max(levels, cluster.level + 1);

  return {
    name,
    vertices,
    indices,
    clusters,
    roots: [...current],
    levels,
    maxTriangles,
    targetRatio,
    branchingFactor,
    sourceTriangles: triangleCount,
    sourceVertices: sourceVertexCount,
  };
}

function morton3D(x: number, y: number, z: number): number {
  return dilateBits10(x) | (dilateBits10(y) << 1) | (dilateBits10(z) << 2);
}

function dilateBits10(value: number): number {
  let v = value & 0x3ff;
  v = (v | (v << 16)) & 0x030000ff;
  v = (v | (v << 8)) & 0x0300f00f;
  v = (v | (v << 4)) & 0x030c30c3;
  v = (v | (v << 2)) & 0x09249249;
  return v;
}

function computeBounds(vertices: Float32Array): MeshBounds {
  const vertexCount = vertices.length / VERTEX_FLOATS;
  if (vertexCount === 0) {
    return {
      center: [0, 0, 0],
      radius: 0,
      boundsMin: [0, 0, 0],
      boundsMax: [0, 0, 0],
    };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertices.length; i += VERTEX_FLOATS) {
    const x = vertices[i];
    const y = vertices[i + 1];
    const z = vertices[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  let maxDistSq = 0;
  for (let i = 0; i < vertices.length; i += VERTEX_FLOATS) {
    const dx = vertices[i] - cx;
    const dy = vertices[i + 1] - cy;
    const dz = vertices[i + 2] - cz;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq > maxDistSq) maxDistSq = distSq;
  }
  return {
    center: [cx, cy, cz],
    radius: Math.sqrt(maxDistSq),
    boundsMin: [minX, minY, minZ],
    boundsMax: [maxX, maxY, maxZ],
  };
}

/** Splits `count` ordered items into contiguous groups of 2..branchingFactor (+1 for odd leftovers). */
function buildGroups(count: number, branchingFactor: number): Array<[number, number]> {
  if (count <= 1) return [];
  const groupCount = Math.max(1, Math.ceil(count / branchingFactor));
  if (groupCount === 1) return [[0, count]];
  const sizes: number[] = [];
  const base = Math.floor(count / groupCount);
  const extra = count % groupCount;
  for (let g = 0; g < groupCount; g++) {
    sizes.push(base + (g >= groupCount - extra ? 1 : 0));
  }
  while (sizes.length > 1 && sizes[0] === 1) {
    sizes[1] += 1;
    sizes.shift();
  }
  while (sizes.length > 1 && sizes[sizes.length - 1] === 1) {
    sizes[sizes.length - 2] += 1;
    sizes.pop();
  }
  const groups: Array<[number, number]> = [];
  let start = 0;
  for (const size of sizes) {
    groups.push([start, start + size]);
    start += size;
  }
  return groups;
}

function mergeWorkingMeshes(meshes: readonly WorkingMesh[]): WorkingMesh {
  let vertexCount = 0;
  let indexCount = 0;
  for (const mesh of meshes) {
    vertexCount += mesh.vertices.length / VERTEX_FLOATS;
    indexCount += mesh.indices.length;
  }
  const vertices = new Float32Array(vertexCount * VERTEX_FLOATS);
  const indices = new Array<number>(indexCount);
  const keyToIndex = new Map<string, number>();
  let outVertexCount = 0;
  let indexOffset = 0;
  for (const mesh of meshes) {
    const meshVertexCount = mesh.vertices.length / VERTEX_FLOATS;
    const remap = new Int32Array(meshVertexCount);
    for (let i = 0; i < meshVertexCount; i++) {
      const base = i * VERTEX_FLOATS;
      let key = '';
      for (let k = 0; k < VERTEX_FLOATS; k++) key += `${mesh.vertices[base + k]},`;
      let welded = keyToIndex.get(key);
      if (welded === undefined) {
        welded = outVertexCount++;
        keyToIndex.set(key, welded);
        vertices.set(mesh.vertices.subarray(base, base + VERTEX_FLOATS), welded * VERTEX_FLOATS);
      }
      remap[i] = welded;
    }
    for (let i = 0; i < mesh.indices.length; i++) {
      indices[indexOffset + i] = remap[mesh.indices[i]];
    }
    indexOffset += mesh.indices.length;
  }
  return { vertices: vertices.subarray(0, outVertexCount * VERTEX_FLOATS), indices };
}

interface SimplifyResult {
  mesh: WorkingMesh;
  /** Estimated object-space error added by this simplification pass. */
  error: number;
}

interface Topology {
  neighbors: Array<Set<number>>;
  edgeCounts: Map<number, number>;
  boundary: Uint8Array;
}

interface CollapseCandidate {
  survivor: number;
  removed: number;
  attrs: Float32Array;
  cost: number;
}

function simplifyMesh(mesh: WorkingMesh, targetTriangles: number): SimplifyResult {
  if (mesh.vertices.length === 0 || mesh.indices.length === 0) {
    return { mesh: { vertices: mesh.vertices.slice(), indices: mesh.indices.slice() }, error: 0 };
  }
  const vertices = mesh.vertices.slice();
  let indices = mesh.indices.slice();
  const triangleLimit = Math.max(1, targetTriangles);
  let errorAccum = 0;

  while (indices.length / 3 > triangleLimit) {
    const vertexCount = vertices.length / VERTEX_FLOATS;
    const { neighbors, edgeCounts, boundary } = buildTopology(indices, vertexCount);
    const quadrics = buildQuadrics(vertices, indices, vertexCount);
    const best = findBestCollapse(vertices, vertexCount, neighbors, edgeCounts, boundary, quadrics);
    if (!best) break;

    const survivorBase = best.survivor * VERTEX_FLOATS;
    const removedBase = best.removed * VERTEX_FLOATS;
    const tx = best.attrs[0];
    const ty = best.attrs[1];
    const tz = best.attrs[2];
    const moveSurvivor = Math.hypot(
      vertices[survivorBase] - tx,
      vertices[survivorBase + 1] - ty,
      vertices[survivorBase + 2] - tz,
    );
    const moveRemoved = Math.hypot(
      vertices[removedBase] - tx,
      vertices[removedBase + 1] - ty,
      vertices[removedBase + 2] - tz,
    );
    errorAccum = Math.max(errorAccum, moveSurvivor, moveRemoved);
    vertices.set(best.attrs, survivorBase);

    const nextIndices: number[] = [];
    for (let t = 0; t < indices.length; t += 3) {
      let a = indices[t];
      let b = indices[t + 1];
      let c = indices[t + 2];
      if (
        (a === best.survivor && (b === best.removed || c === best.removed)) ||
        (b === best.survivor && (a === best.removed || c === best.removed)) ||
        (c === best.survivor && (a === best.removed || b === best.removed))
      ) {
        continue;
      }
      if (a === best.removed) a = best.survivor;
      if (b === best.removed) b = best.survivor;
      if (c === best.removed) c = best.survivor;
      if (a === b || b === c || a === c) continue;
      nextIndices.push(a, b, c);
    }
    indices = nextIndices;
  }

  // Compact away removed vertices.
  const remap = new Int32Array(vertices.length / VERTEX_FLOATS).fill(-1);
  let outVertexCount = 0;
  for (const index of indices) {
    if (remap[index] === -1) remap[index] = outVertexCount++;
  }
  const outVertices = new Float32Array(outVertexCount * VERTEX_FLOATS);
  for (let i = 0; i < remap.length; i++) {
    if (remap[i] === -1) continue;
    const base = i * VERTEX_FLOATS;
    outVertices.set(vertices.subarray(base, base + VERTEX_FLOATS), remap[i] * VERTEX_FLOATS);
  }
  const outIndices = new Array<number>(indices.length);
  for (let i = 0; i < indices.length; i++) outIndices[i] = remap[indices[i]];
  return { mesh: { vertices: outVertices, indices: outIndices }, error: errorAccum };
}

function buildTopology(indices: readonly number[], vertexCount: number): Topology {
  const neighbors: Array<Set<number>> = new Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) neighbors[i] = new Set<number>();
  const edgeCounts = new Map<number, number>();
  const addEdge = (a: number, b: number): void => {
    if (a === b) return;
    neighbors[a].add(b);
    neighbors[b].add(a);
    const min = a < b ? a : b;
    const max = a < b ? b : a;
    const key = min * vertexCount + max;
    edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
  };
  for (let t = 0; t < indices.length; t += 3) {
    addEdge(indices[t], indices[t + 1]);
    addEdge(indices[t + 1], indices[t + 2]);
    addEdge(indices[t + 2], indices[t]);
  }
  const boundary = new Uint8Array(vertexCount);
  for (const [key, count] of edgeCounts) {
    if (count !== 1) continue;
    const min = Math.floor(key / vertexCount);
    const max = key - min * vertexCount;
    boundary[min] = 1;
    boundary[max] = 1;
  }
  return { neighbors, edgeCounts, boundary };
}

function buildQuadrics(vertices: Float32Array, indices: readonly number[], vertexCount: number): Float64Array {
  const quadrics = new Float64Array(vertexCount * 10);
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t] * VERTEX_FLOATS;
    const ib = indices[t + 1] * VERTEX_FLOATS;
    const ic = indices[t + 2] * VERTEX_FLOATS;
    const ax = vertices[ia], ay = vertices[ia + 1], az = vertices[ia + 2];
    const e1x = vertices[ib] - ax, e1y = vertices[ib + 1] - ay, e1z = vertices[ib + 2] - az;
    const e2x = vertices[ic] - ax, e2y = vertices[ic + 1] - ay, e2z = vertices[ic + 2] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const d = -(nx * ax + ny * ay + nz * az);
    const plane = [nx, ny, nz, d];
    for (let corner = 0; corner < 3; corner++) {
      const base = indices[t + corner] * 10;
      quadrics[base] += plane[0] * plane[0];
      quadrics[base + 1] += plane[0] * plane[1];
      quadrics[base + 2] += plane[0] * plane[2];
      quadrics[base + 3] += plane[0] * plane[3];
      quadrics[base + 4] += plane[1] * plane[1];
      quadrics[base + 5] += plane[1] * plane[2];
      quadrics[base + 6] += plane[1] * plane[3];
      quadrics[base + 7] += plane[2] * plane[2];
      quadrics[base + 8] += plane[2] * plane[3];
      quadrics[base + 9] += plane[3] * plane[3];
    }
  }
  return quadrics;
}

function quadricError(q: ReadonlyArray<number>, x: number, y: number, z: number): number {
  return (
    q[0] * x * x +
    2 * q[1] * x * y +
    2 * q[2] * x * z +
    2 * q[3] * x +
    q[4] * y * y +
    2 * q[5] * y * z +
    2 * q[6] * y +
    q[7] * z * z +
    2 * q[8] * z +
    q[9]
  );
}

function findBestCollapse(
  vertices: Float32Array,
  vertexCount: number,
  neighbors: ReadonlyArray<Set<number>>,
  edgeCounts: Map<number, number>,
  boundary: Uint8Array,
  quadrics: Float64Array,
): CollapseCandidate | null {
  let best: CollapseCandidate | null = null;
  const combined = new Array<number>(10);
  for (const [key, count] of edgeCounts) {
    if (count !== 2) continue;
    const a = Math.floor(key / vertexCount);
    const b = key - a * vertexCount;
    const boundaryA = boundary[a] === 1;
    const boundaryB = boundary[b] === 1;
    if (boundaryA && boundaryB) continue;

    // Link condition: an interior manifold edge has exactly two shared neighbors.
    let shared = 0;
    for (const n of neighbors[a]) {
      if (neighbors[b].has(n)) shared++;
    }
    if (shared !== 2) continue;

    let survivor: number;
    let removed: number;
    const attrs = new Float32Array(VERTEX_FLOATS);
    const baseA = a * VERTEX_FLOATS;
    const baseB = b * VERTEX_FLOATS;
    if (boundaryA || boundaryB) {
      // Collapse the interior endpoint onto the fixed boundary vertex.
      survivor = boundaryA ? a : b;
      removed = boundaryA ? b : a;
      const base = survivor * VERTEX_FLOATS;
      for (let k = 0; k < VERTEX_FLOATS; k++) attrs[k] = vertices[base + k];
    } else {
      // Interior edge: place the survivor at the combined quadric minimizer.
      survivor = a;
      removed = b;
      const qa = a * 10;
      const qb = b * 10;
      for (let k = 0; k < 10; k++) combined[k] = quadrics[qa + k] + quadrics[qb + k];
      let tx = (vertices[baseA] + vertices[baseB]) / 2;
      let ty = (vertices[baseA + 1] + vertices[baseB + 1]) / 2;
      let tz = (vertices[baseA + 2] + vertices[baseB + 2]) / 2;
      const solved = solveQuadricSystem(combined);
      if (solved) {
        const edgeLength = Math.hypot(
          vertices[baseA] - vertices[baseB],
          vertices[baseA + 1] - vertices[baseB + 1],
          vertices[baseA + 2] - vertices[baseB + 2],
        );
        const farFromA = Math.hypot(
          solved[0] - vertices[baseA],
          solved[1] - vertices[baseA + 1],
          solved[2] - vertices[baseA + 2],
        );
        const farFromB = Math.hypot(
          solved[0] - vertices[baseB],
          solved[1] - vertices[baseB + 1],
          solved[2] - vertices[baseB + 2],
        );
        if (farFromA <= edgeLength * 2 && farFromB <= edgeLength * 2) {
          [tx, ty, tz] = solved;
        }
      }
      attrs[0] = tx;
      attrs[1] = ty;
      attrs[2] = tz;
      for (let k = 3; k < VERTEX_FLOATS; k++) {
        attrs[k] = (vertices[baseA + k] + vertices[baseB + k]) * 0.5;
      }
      const nx = attrs[3], ny = attrs[4], nz = attrs[5];
      const length = Math.hypot(nx, ny, nz);
      if (length > 1e-8) {
        attrs[3] = nx / length;
        attrs[4] = ny / length;
        attrs[5] = nz / length;
      } else {
        attrs[3] = 0;
        attrs[4] = 1;
        attrs[5] = 0;
      }
    }
    const qa = a * 10;
    const qb = b * 10;
    for (let k = 0; k < 10; k++) combined[k] = quadrics[qa + k] + quadrics[qb + k];
    const cost = quadricError(combined, attrs[0], attrs[1], attrs[2]);
    if (!best || cost < best.cost) {
      best = { survivor, removed, attrs, cost };
    }
  }
  return best;
}

function solveQuadricSystem(q: ReadonlyArray<number>): [number, number, number] | null {
  const a00 = q[0], a01 = q[1], a02 = q[2];
  const a11 = q[4], a12 = q[5], a22 = q[7];
  const b0 = -q[3], b1 = -q[6], b2 = -q[8];
  const det =
    a00 * (a11 * a22 - a12 * a12) -
    a01 * (a01 * a22 - a12 * a02) +
    a02 * (a01 * a12 - a11 * a02);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const x =
    (b0 * (a11 * a22 - a12 * a12) -
      a01 * (b1 * a22 - a12 * b2) +
      a02 * (b1 * a12 - a11 * b2)) /
    det;
  const y =
    (a00 * (b1 * a22 - a12 * b2) -
      b0 * (a01 * a22 - a12 * a02) +
      a02 * (a01 * b2 - b1 * a02)) /
    det;
  const z =
    (a00 * (a11 * b2 - b1 * a12) -
      a01 * (a01 * b2 - b1 * a02) +
      b0 * (a01 * a12 - a11 * a02)) /
    det;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

function concatFloat32(chunks: readonly Float32Array[], totalLength: number): Float32Array {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function concatUint32(chunks: readonly Uint32Array[], totalLength: number): Uint32Array {
  const out = new Uint32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
