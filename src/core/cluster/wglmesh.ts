import type { ClusterDag, ClusterNode } from './clusterDag';

/** Four-byte magic header of `.wglmesh` files ("WGLM"). */
export const WGLMESH_MAGIC = 'WGLM';
/** Current `.wglmesh` binary format version. */
export const WGLMESH_VERSION = 1;
/** Fixed header size in bytes. */
export const WGLMESH_HEADER_BYTES = 32;
/** Fixed size of one serialized cluster record in bytes. */
export const WGLMESH_CLUSTER_BYTES = 80;

const MAGIC_BYTES = [0x57, 0x47, 0x4c, 0x4d];
const FLOATS_PER_VERTEX = 11;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

interface WglMeshMetadata {
  name: string;
  maxTriangles: number;
  targetRatio: number;
  branchingFactor: number;
  levels: number;
  sourceTriangles: number;
  sourceVertices: number;
}

/**
 * Serializes a cluster DAG into the `.wglmesh` binary format:
 * fixed 32-byte header (magic, version, section counts), UTF-8 JSON metadata,
 * fixed 80-byte cluster records, uint32 child references, interleaved float32
 * vertices (11 floats each) and uint32 absolute indices. All values are
 * little-endian.
 */
export function encodeWglMesh(dag: ClusterDag): Uint8Array {
  if (!dag || !Array.isArray(dag.clusters) || dag.clusters.length === 0) {
    throw new Error('[wgsl-engine] encodeWglMesh requires a cluster DAG with at least one cluster.');
  }
  if (!(dag.vertices instanceof Float32Array)) {
    throw new TypeError('[wgsl-engine] encodeWglMesh requires Float32Array vertices.');
  }
  if (!(dag.indices instanceof Uint32Array)) {
    throw new TypeError('[wgsl-engine] encodeWglMesh requires Uint32Array indices.');
  }
  if (dag.vertices.length % FLOATS_PER_VERTEX !== 0) {
    throw new Error(
      `[wgsl-engine] encodeWglMesh expects ${FLOATS_PER_VERTEX} floats per vertex, got ${dag.vertices.length} floats.`,
    );
  }
  const clusterCount = dag.clusters.length;
  const vertexCount = dag.vertices.length / FLOATS_PER_VERTEX;
  const indexCount = dag.indices.length;

  let childRefCount = 0;
  for (const cluster of dag.clusters) {
    childRefCount += cluster.children.length;
  }
  const metadata: WglMeshMetadata & { generator: string } = {
    generator: 'wgsl-engine',
    name: dag.name,
    maxTriangles: dag.maxTriangles,
    targetRatio: dag.targetRatio,
    branchingFactor: dag.branchingFactor,
    levels: dag.levels,
    sourceTriangles: dag.sourceTriangles,
    sourceVertices: dag.sourceVertices,
  };
  const metadataBytes = TEXT_ENCODER.encode(JSON.stringify(metadata));
  const metadataLength = metadataBytes.length;
  const clusterBytes = clusterCount * WGLMESH_CLUSTER_BYTES;
  const childRefBytes = childRefCount * 4;
  const vertexBytes = vertexCount * FLOATS_PER_VERTEX * 4;
  const indexBytes = indexCount * 4;
  const totalBytes =
    WGLMESH_HEADER_BYTES + metadataLength + clusterBytes + childRefBytes + vertexBytes + indexBytes;
  if (!Number.isSafeInteger(totalBytes) || totalBytes > 0xffffffff) {
    throw new RangeError(`[wgsl-engine] encodeWglMesh asset is too large (${totalBytes} bytes).`);
  }

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < MAGIC_BYTES.length; i++) out[i] = MAGIC_BYTES[i];
  view.setUint32(4, WGLMESH_VERSION, true);
  view.setUint32(8, metadataLength, true);
  view.setUint32(12, clusterCount, true);
  view.setUint32(16, childRefCount, true);
  view.setUint32(20, vertexCount, true);
  view.setUint32(24, indexCount, true);
  view.setUint32(28, 0, true);

  let offset = WGLMESH_HEADER_BYTES;
  out.set(metadataBytes, offset);
  offset += metadataLength;

  let childOffset = 0;
  for (const cluster of dag.clusters) {
    const base = offset;
    view.setInt32(base + 0, cluster.level, true);
    view.setInt32(base + 4, cluster.parent, true);
    view.setUint32(base + 8, childOffset, true);
    view.setUint32(base + 12, cluster.children.length, true);
    view.setUint32(base + 16, cluster.vertexOffset, true);
    view.setUint32(base + 20, cluster.vertexCount, true);
    view.setUint32(base + 24, cluster.indexOffset, true);
    view.setUint32(base + 28, cluster.indexCount, true);
    view.setFloat32(base + 32, cluster.center[0], true);
    view.setFloat32(base + 36, cluster.center[1], true);
    view.setFloat32(base + 40, cluster.center[2], true);
    view.setFloat32(base + 44, cluster.radius, true);
    view.setFloat32(base + 48, cluster.error, true);
    view.setFloat32(base + 52, cluster.boundsMin[0], true);
    view.setFloat32(base + 56, cluster.boundsMin[1], true);
    view.setFloat32(base + 60, cluster.boundsMin[2], true);
    view.setFloat32(base + 64, cluster.boundsMax[0], true);
    view.setFloat32(base + 68, cluster.boundsMax[1], true);
    view.setFloat32(base + 72, cluster.boundsMax[2], true);
    view.setUint32(base + 76, 0, true);
    offset += WGLMESH_CLUSTER_BYTES;
    childOffset += cluster.children.length;
  }
  for (const cluster of dag.clusters) {
    for (const child of cluster.children) {
      view.setUint32(offset, child, true);
      offset += 4;
    }
  }
  for (let i = 0; i < dag.vertices.length; i++) {
    view.setFloat32(offset, dag.vertices[i], true);
    offset += 4;
  }
  for (let i = 0; i < dag.indices.length; i++) {
    view.setUint32(offset, dag.indices[i], true);
    offset += 4;
  }
  return out;
}

/** Returns true when the bytes start with the `.wglmesh` magic marker. */
export function isWglMesh(bytes: Uint8Array): boolean {
  if (!(bytes instanceof Uint8Array) || bytes.length < MAGIC_BYTES.length) return false;
  for (let i = 0; i < MAGIC_BYTES.length; i++) {
    if (bytes[i] !== MAGIC_BYTES[i]) return false;
  }
  return true;
}

/** Parses and validates `.wglmesh` bytes, returning a fresh cluster DAG. */
export function decodeWglMesh(input: Uint8Array | ArrayBuffer): ClusterDag {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < WGLMESH_HEADER_BYTES) {
    throw new Error(
      `[wgsl-engine] Invalid .wglmesh: file is too short (${bytes.length} bytes, header needs ${WGLMESH_HEADER_BYTES}).`,
    );
  }
  for (let i = 0; i < MAGIC_BYTES.length; i++) {
    if (bytes[i] !== MAGIC_BYTES[i]) {
      throw new Error('[wgsl-engine] Invalid .wglmesh: bad magic header.');
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== WGLMESH_VERSION) {
    throw new Error(
      `[wgsl-engine] Unsupported .wglmesh version ${version}; expected ${WGLMESH_VERSION}.`,
    );
  }
  const metadataLength = view.getUint32(8, true);
  const clusterCount = view.getUint32(12, true);
  const childRefCount = view.getUint32(16, true);
  const vertexCount = view.getUint32(20, true);
  const indexCount = view.getUint32(24, true);
  if (clusterCount === 0) {
    throw new Error('[wgsl-engine] Invalid .wglmesh: cluster table is empty.');
  }
  if (indexCount % 3 !== 0) {
    throw new Error('[wgsl-engine] Invalid .wglmesh: index count must be divisible by 3.');
  }
  const metadataOffset = WGLMESH_HEADER_BYTES;
  const clusterTableOffset = metadataOffset + metadataLength;
  const childRefOffset = clusterTableOffset + clusterCount * WGLMESH_CLUSTER_BYTES;
  const vertexOffset = childRefOffset + childRefCount * 4;
  const indexOffset = vertexOffset + vertexCount * FLOATS_PER_VERTEX * 4;
  const totalBytes = indexOffset + indexCount * 4;
  if (!Number.isSafeInteger(totalBytes)) {
    throw new Error('[wgsl-engine] Invalid .wglmesh: declared section sizes overflow.');
  }
  if (bytes.length < totalBytes) {
    throw new Error(
      `[wgsl-engine] Invalid .wglmesh: truncated file (${bytes.length} bytes, expected ${totalBytes}).`,
    );
  }
  if (bytes.length > totalBytes) {
    throw new Error(
      `[wgsl-engine] Invalid .wglmesh: trailing bytes (${bytes.length} bytes, expected ${totalBytes}).`,
    );
  }

  let metadata: WglMeshMetadata & { generator?: string };
  try {
    const text = TEXT_DECODER.decode(bytes.subarray(metadataOffset, clusterTableOffset));
    metadata = JSON.parse(text) as WglMeshMetadata;
  } catch (error) {
    throw new Error(
      `[wgsl-engine] Invalid .wglmesh metadata JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!metadata || typeof metadata !== 'object') {
    throw new Error('[wgsl-engine] Invalid .wglmesh: metadata must be a JSON object.');
  }
  if (typeof metadata.name !== 'string') {
    throw new Error('[wgsl-engine] Invalid .wglmesh: metadata.name must be a string.');
  }
  for (const field of ['maxTriangles', 'branchingFactor', 'levels', 'sourceTriangles', 'sourceVertices'] as const) {
    const value = metadata[field];
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`[wgsl-engine] Invalid .wglmesh: metadata.${field} must be a non-negative integer.`);
    }
  }
  if (!Number.isInteger(metadata.maxTriangles) || metadata.maxTriangles < 1) {
    throw new Error('[wgsl-engine] Invalid .wglmesh: metadata.maxTriangles must be >= 1.');
  }
  if (!Number.isInteger(metadata.branchingFactor) || metadata.branchingFactor < 2) {
    throw new Error('[wgsl-engine] Invalid .wglmesh: metadata.branchingFactor must be >= 2.');
  }
  if (!Number.isInteger(metadata.levels) || metadata.levels < 1) {
    throw new Error('[wgsl-engine] Invalid .wglmesh: metadata.levels must be >= 1.');
  }
  if (typeof metadata.targetRatio !== 'number' || !Number.isFinite(metadata.targetRatio) || metadata.targetRatio <= 0 || metadata.targetRatio >= 1) {
    throw new Error('[wgsl-engine] Invalid .wglmesh: metadata.targetRatio must be in (0, 1).');
  }

  const childRefs = new Uint32Array(childRefCount);
  for (let i = 0; i < childRefCount; i++) {
    childRefs[i] = view.getUint32(childRefOffset + i * 4, true);
  }
  const clusters: ClusterNode[] = [];
  for (let i = 0; i < clusterCount; i++) {
    const base = clusterTableOffset + i * WGLMESH_CLUSTER_BYTES;
    const level = view.getInt32(base + 0, true);
    const parent = view.getInt32(base + 4, true);
    const firstChild = view.getUint32(base + 8, true);
    const nodeChildCount = view.getUint32(base + 12, true);
    const clusterVertexOffset = view.getUint32(base + 16, true);
    const clusterVertexCount = view.getUint32(base + 20, true);
    const clusterIndexOffset = view.getUint32(base + 24, true);
    const clusterIndexCount = view.getUint32(base + 28, true);
    if (level < 0 || level >= metadata.levels) {
      throw new Error(`[wgsl-engine] Invalid .wglmesh: cluster ${i} level ${level} is out of range.`);
    }
    if (parent < -1 || parent >= clusterCount) {
      throw new Error(`[wgsl-engine] Invalid .wglmesh: cluster ${i} parent ${parent} is out of range.`);
    }
    if (firstChild + nodeChildCount > childRefCount) {
      throw new Error(`[wgsl-engine] Invalid .wglmesh: cluster ${i} child reference range is out of bounds.`);
    }
    if (clusterVertexOffset + clusterVertexCount > vertexCount) {
      throw new Error(`[wgsl-engine] Invalid .wglmesh: cluster ${i} vertex range is out of bounds.`);
    }
    if (clusterIndexOffset + clusterIndexCount > indexCount) {
      throw new Error(`[wgsl-engine] Invalid .wglmesh: cluster ${i} index range is out of bounds.`);
    }
    if (clusterIndexCount % 3 !== 0) {
      throw new Error(`[wgsl-engine] Invalid .wglmesh: cluster ${i} index count must be divisible by 3.`);
    }
    const children: number[] = [];
    for (let c = 0; c < nodeChildCount; c++) {
      const child = childRefs[firstChild + c];
      if (child >= clusterCount) {
        throw new Error(`[wgsl-engine] Invalid .wglmesh: cluster ${i} references invalid child ${child}.`);
      }
      children.push(child);
    }
    clusters.push({
      id: i,
      level,
      parent,
      children,
      vertexOffset: clusterVertexOffset,
      vertexCount: clusterVertexCount,
      indexOffset: clusterIndexOffset,
      indexCount: clusterIndexCount,
      center: [
        view.getFloat32(base + 32, true),
        view.getFloat32(base + 36, true),
        view.getFloat32(base + 40, true),
      ],
      radius: view.getFloat32(base + 44, true),
      error: view.getFloat32(base + 48, true),
      boundsMin: [
        view.getFloat32(base + 52, true),
        view.getFloat32(base + 56, true),
        view.getFloat32(base + 60, true),
      ],
      boundsMax: [
        view.getFloat32(base + 64, true),
        view.getFloat32(base + 68, true),
        view.getFloat32(base + 72, true),
      ],
    });
  }

  const vertices = new Float32Array(vertexCount * FLOATS_PER_VERTEX);
  for (let i = 0; i < vertices.length; i++) {
    vertices[i] = view.getFloat32(vertexOffset + i * 4, true);
  }
  const indices = new Uint32Array(indexCount);
  for (let i = 0; i < indexCount; i++) {
    const index = view.getUint32(indexOffset + i * 4, true);
    if (index >= vertexCount) {
      throw new Error(
        `[wgsl-engine] Invalid .wglmesh: index ${index} at position ${i} exceeds vertex count ${vertexCount}.`,
      );
    }
    indices[i] = index;
  }

  const roots: number[] = [];
  for (const cluster of clusters) {
    if (cluster.parent === -1) roots.push(cluster.id);
  }
  if (roots.length === 0) {
    throw new Error('[wgsl-engine] Invalid .wglmesh: cluster DAG has no root.');
  }
  for (const cluster of clusters) {
    for (const childId of cluster.children) {
      if (clusters[childId].parent !== cluster.id) {
        throw new Error(
          `[wgsl-engine] Invalid .wglmesh: cluster ${cluster.id} lists child ${childId} whose parent is ${clusters[childId].parent}.`,
        );
      }
    }
  }

  return {
    name: metadata.name,
    vertices,
    indices,
    clusters,
    roots,
    levels: metadata.levels,
    maxTriangles: metadata.maxTriangles,
    targetRatio: metadata.targetRatio,
    branchingFactor: metadata.branchingFactor,
    sourceTriangles: metadata.sourceTriangles,
    sourceVertices: metadata.sourceVertices,
  };
}
