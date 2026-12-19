import { describe, expect, it } from 'vitest';
import type { GeometryData } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { assembleClusterCut, buildClusterCut, selectClusterCut } from '../src/core/cluster/clusterCut';
import {
  CLUSTER_VERTEX_FLOATS,
  buildClusterDag,
  type ClusterDag,
} from '../src/core/cluster/clusterDag';
import {
  WGLMESH_CLUSTER_BYTES,
  WGLMESH_HEADER_BYTES,
  WGLMESH_MAGIC,
  WGLMESH_VERSION,
  decodeWglMesh,
  encodeWglMesh,
  isWglMesh,
} from '../src/core/cluster/wglmesh';
import { LambertMaterial } from '../src/core/material/materials';
import { Frustum } from '../src/core/math/Frustum';
import { Mat4 } from '../src/core/math/Mat4';
import { Vec3 } from '../src/core/math/Vec3';
import { encodeScenePass, type ScenePassResources } from '../src/core/pass/ScenePass';
import { encodeShadowPass, type ShadowPassResources } from '../src/core/pass/ShadowPass';
import { ClusterMesh } from '../src/core/scene/ClusterMesh';
import { OBJECT_UNIFORM_LAYOUT } from '../src/core/shader/uniformLayout';

function createGridGeometry(cols: number, rows: number): GeometryData {
  const vertices = new Float32Array((cols + 1) * (rows + 1) * CLUSTER_VERTEX_FLOATS);
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= cols; x++) {
      const index = y * (cols + 1) + x;
      const base = index * CLUSTER_VERTEX_FLOATS;
      const px = (x / cols) * 2 - 1;
      const pz = (y / rows) * 2 - 1;
      const py = 0.18 * Math.sin(px * 3.1) * Math.cos(pz * 2.7);
      vertices.set(
        [px, py, pz, 0, 1, 0, 0.5 + 0.5 * px, 0.5, 0.5 + 0.5 * pz, px * 0.5 + 0.5, pz * 0.5 + 0.5],
        base,
      );
    }
  }
  const indices = new Uint32Array(cols * rows * 6);
  let offset = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const a = y * (cols + 1) + x;
      const b = a + 1;
      const c = a + cols + 1;
      const d = c + 1;
      indices.set([a, c, b, b, c, d], offset);
      offset += 6;
    }
  }
  return { vertices, indices };
}

function createTestDag(): ClusterDag {
  return buildClusterDag(createGridGeometry(8, 8), {
    maxTriangles: 16,
    targetRatio: 0.5,
    branchingFactor: 2,
    name: 'test-grid',
  });
}

describe('buildClusterDag', () => {
  it('builds a multi-level hierarchy with valid cluster slices and metadata', () => {
    const source = createGridGeometry(8, 8);
    const dag = buildClusterDag(source, {
      maxTriangles: 16,
      targetRatio: 0.5,
      branchingFactor: 2,
      name: 'test-grid',
    });
    const sourceTriangles = source.indices.length / 3;
    expect(sourceTriangles).toBe(128);
    expect(dag.name).toBe('test-grid');
    expect(dag.sourceTriangles).toBe(128);
    expect(dag.sourceVertices).toBe(81);
    expect(dag.maxTriangles).toBe(16);
    expect(dag.targetRatio).toBe(0.5);
    expect(dag.branchingFactor).toBe(2);
    expect(dag.levels).toBeGreaterThan(1);
    expect(dag.roots.length).toBe(1);
    expect(dag.clusters.length).toBeGreaterThan(dag.levels);

    const vertexCount = dag.vertices.length / CLUSTER_VERTEX_FLOATS;
    const leafClusters = dag.clusters.filter((cluster) => cluster.level === 0);
    expect(leafClusters.length).toBe(Math.ceil(128 / 16));
    let leafTriangles = 0;
    let maxLevel = 0;
    for (const cluster of dag.clusters) {
      expect(cluster.indexCount).toBeGreaterThan(0);
      expect(cluster.indexCount % 3).toBe(0);
      expect(cluster.vertexCount).toBeGreaterThan(0);
      expect(cluster.vertexOffset).toBeGreaterThanOrEqual(0);
      expect(cluster.vertexOffset + cluster.vertexCount).toBeLessThanOrEqual(vertexCount);
      expect(cluster.indexOffset).toBeGreaterThanOrEqual(0);
      expect(cluster.indexOffset + cluster.indexCount).toBeLessThanOrEqual(dag.indices.length);
      expect(cluster.error).toBeGreaterThanOrEqual(0);
      expect(cluster.radius).toBeGreaterThan(0);
      for (const key of ['center', 'boundsMin', 'boundsMax'] as const) {
        expect(cluster[key]).toHaveLength(3);
        for (const value of cluster[key]) expect(Number.isFinite(value)).toBe(true);
      }
      for (let i = 0; i < cluster.indexCount; i++) {
        const index = dag.indices[cluster.indexOffset + i];
        expect(index).toBeGreaterThanOrEqual(cluster.vertexOffset);
        expect(index).toBeLessThan(cluster.vertexOffset + cluster.vertexCount);
      }
      if (cluster.children.length === 0) {
        expect(cluster.error).toBe(0);
        expect(cluster.level).toBe(0);
      } else {
        expect(cluster.children.length).toBeGreaterThanOrEqual(2);
        expect(cluster.level).toBeGreaterThan(0);
        let childError = 0;
        let childTriangles = 0;
        for (const childId of cluster.children) {
          const child = dag.clusters[childId];
          expect(child.parent).toBe(cluster.id);
          expect(child.level).toBe(cluster.level - 1);
          childError = Math.max(childError, child.error);
          childTriangles += child.indexCount / 3;
        }
        expect(cluster.error).toBeGreaterThanOrEqual(childError);
        expect(cluster.indexCount / 3).toBeLessThanOrEqual(childTriangles);
      }
      if (cluster.level === 0) {
        expect(cluster.children).toHaveLength(0);
        expect(cluster.indexCount / 3).toBeLessThanOrEqual(16);
        leafTriangles += cluster.indexCount / 3;
      } else {
        expect(cluster.parent === -1 ? dag.roots.includes(cluster.id) : dag.clusters[cluster.parent].children.includes(cluster.id)).toBe(true);
      }
      maxLevel = Math.max(maxLevel, cluster.level);
    }
    expect(leafTriangles).toBe(128);
    expect(dag.levels).toBe(maxLevel + 1);
    const root = dag.clusters[dag.roots[0]];
    expect(root.parent).toBe(-1);
    expect(root.level).toBe(dag.levels - 1);
    expect(root.indexCount / 3).toBeLessThan(128);

    // Simplified parent bounds stay inside the union of their children's bounds.
    for (const cluster of dag.clusters) {
      if (cluster.children.length === 0) continue;
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (const childId of cluster.children) {
        const child = dag.clusters[childId];
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis], child.boundsMin[axis]);
          max[axis] = Math.max(max[axis], child.boundsMax[axis]);
        }
      }
      for (let axis = 0; axis < 3; axis++) {
        expect(cluster.boundsMin[axis]).toBeGreaterThanOrEqual(min[axis] - 1e-4);
        expect(cluster.boundsMax[axis]).toBeLessThanOrEqual(max[axis] + 1e-4);
      }
    }
  });

  it('is deterministic and matches an encoded roundtrip', () => {
    const first = createTestDag();
    const second = buildClusterDag(createGridGeometry(8, 8), {
      maxTriangles: 16,
      targetRatio: 0.5,
      branchingFactor: 2,
      name: 'test-grid',
    });
    expect(encodeWglMesh(first)).toEqual(encodeWglMesh(second));
    expect(decodeWglMesh(encodeWglMesh(first))).toEqual(first);
  });

  it('keeps small meshes in a single root cluster', () => {
    const dag = buildClusterDag(createGridGeometry(2, 2), { maxTriangles: 64 });
    expect(dag.clusters).toHaveLength(1);
    expect(dag.levels).toBe(1);
    expect(dag.roots).toEqual([0]);
    const root = dag.clusters[0];
    expect(root.parent).toBe(-1);
    expect(root.children).toEqual([]);
    expect(root.level).toBe(0);
    expect(root.error).toBe(0);
    expect(root.indexCount).toBe(24);
  });

  it('supports branching factors above two without unary parents', () => {
    const dag = buildClusterDag(createGridGeometry(12, 6), {
      maxTriangles: 8,
      targetRatio: 0.5,
      branchingFactor: 3,
      name: 'branch-3',
    });
    expect(dag.roots.length).toBeGreaterThanOrEqual(1);
    for (const cluster of dag.clusters) {
      if (cluster.children.length > 0) {
        expect(cluster.children.length).toBeGreaterThanOrEqual(2);
        expect(cluster.children.length).toBeLessThanOrEqual(3);
      }
    }
  });

  it('rejects invalid geometry and options', () => {
    const data = createGridGeometry(2, 2);
    expect(() => buildClusterDag(data, { maxTriangles: 0 })).toThrow(RangeError);
    expect(() => buildClusterDag(data, { maxTriangles: 1.5 })).toThrow(RangeError);
    expect(() => buildClusterDag(data, { targetRatio: 0 })).toThrow(RangeError);
    expect(() => buildClusterDag(data, { targetRatio: 1 })).toThrow(RangeError);
    expect(() => buildClusterDag(data, { branchingFactor: 1 })).toThrow(RangeError);
    expect(() => buildClusterDag({ vertices: new Float32Array(10), indices: new Uint32Array([0, 1, 2]) })).toThrow(
      /11 floats per vertex/,
    );
    expect(() => buildClusterDag({ vertices: data.vertices, indices: new Uint32Array(0) })).toThrow(/non-empty/);
    expect(() =>
      buildClusterDag({ vertices: data.vertices, indices: new Uint32Array([0, 1, 999]) }),
    ).toThrow(/exceeds vertex count/);
  });
});

describe('wglmesh encoding', () => {
  it('roundtrips all DAG data and reports the header layout', () => {
    const dag = createTestDag();
    const bytes = encodeWglMesh(dag);
    expect(isWglMesh(bytes)).toBe(true);
    expect(isWglMesh(bytes.subarray(0, 8))).toBe(true);
    const wrongMagic = bytes.slice();
    wrongMagic[0] = 0;
    expect(isWglMesh(wrongMagic)).toBe(false);
    expect(isWglMesh(new Uint8Array(2))).toBe(false);
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true)).toBe(
      WGLMESH_MAGIC.charCodeAt(0) |
        (WGLMESH_MAGIC.charCodeAt(1) << 8) |
        (WGLMESH_MAGIC.charCodeAt(2) << 16) |
        (WGLMESH_MAGIC.charCodeAt(3) << 24),
    );
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect(view.getUint32(4, true)).toBe(WGLMESH_VERSION);
    const metadataLength = view.getUint32(8, true);
    expect(view.getUint32(12, true)).toBe(dag.clusters.length);
    expect(view.getUint32(20, true)).toBe(dag.vertices.length / CLUSTER_VERTEX_FLOATS);
    expect(view.getUint32(24, true)).toBe(dag.indices.length);
    const expectedBytes =
      WGLMESH_HEADER_BYTES +
      metadataLength +
      dag.clusters.length * WGLMESH_CLUSTER_BYTES +
      dag.clusters.reduce((sum, cluster) => sum + cluster.children.length, 0) * 4 +
      dag.vertices.byteLength +
      dag.indices.byteLength;
    expect(bytes.byteLength).toBe(expectedBytes);
    const decoded = decodeWglMesh(bytes);
    expect(decoded).toEqual(dag);
    expect(decodeWglMesh(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)).toEqual(dag);
    expect(encodeWglMesh(decoded)).toEqual(bytes);
  });

  it('rejects malformed files', () => {
    const dag = createTestDag();
    const bytes = encodeWglMesh(dag);
    expect(() => decodeWglMesh(new Uint8Array(4))).toThrow(/too short/i);
    const badMagic = bytes.slice();
    badMagic[1] = 0;
    expect(() => decodeWglMesh(badMagic)).toThrow(/magic/i);
    const badVersion = bytes.slice();
    new DataView(badVersion.buffer).setUint32(4, WGLMESH_VERSION + 1, true);
    expect(() => decodeWglMesh(badVersion)).toThrow(/version/i);
    expect(() => decodeWglMesh(bytes.subarray(0, bytes.byteLength - 4))).toThrow(/truncat|size|length/i);
    const trailing = new Uint8Array(bytes.byteLength + 1);
    trailing.set(bytes);
    expect(() => decodeWglMesh(trailing)).toThrow(/trailing|size|length/i);
    const badMetadata = bytes.slice();
    const metadataLength = new DataView(badMetadata.buffer).getUint32(8, true);
    new DataView(badMetadata.buffer).setUint32(8, 2, true);
    expect(() => decodeWglMesh(badMetadata)).toThrow();
    expect(metadataLength).toBeGreaterThan(2);
  });
});

describe('cluster cuts', () => {
  it('selects leaves at close range and coarser clusters far away', () => {
    const dag = createTestDag();
    const root = dag.clusters[dag.roots[0]];
    const viewPosition: [number, number, number] = [root.center[0], root.center[1], root.center[2] + 3];
    const near = selectClusterCut(dag, { viewPosition, projectionScale: 500, errorThreshold: 0 });
    expect(near.totalClusters).toBe(dag.clusters.filter((c) => c.level === 0).length);
    expect(near.triangleCount).toBe(dag.sourceTriangles);
    expect(near.levelCounts[0]).toBe(near.totalClusters);
    expect(near.maxLevel).toBe(0);

    const far = selectClusterCut(dag, {
      viewPosition: [root.center[0], root.center[1], root.center[2] + 80],
      projectionScale: 500,
      errorThreshold: 8,
    });
    expect(far.triangleCount).toBeLessThan(near.triangleCount);
    expect(far.totalClusters).toBeLessThan(near.totalClusters);
    expect(far.maxLevel).toBeGreaterThan(0);

    const forcedRoot = selectClusterCut(dag, {
      viewPosition,
      projectionScale: 500,
      errorThreshold: 1e9,
    });
    expect(forcedRoot.clusterIds).toEqual(dag.roots);
    expect(forcedRoot.triangleCount).toBe(root.indexCount / 3);
    expect(forcedRoot.maxLevel).toBe(root.level);
    expect(forcedRoot.levelCounts[root.level]).toBe(1);
  });

  it('accepts Vec3-like positions and validates options', () => {
    const dag = createTestDag();
    const root = dag.clusters[dag.roots[0]];
    const position = new Vec3(root.center[0], root.center[1], root.center[2] + 5);
    const cut = selectClusterCut(dag, { viewPosition: position, projectionScale: 400, errorThreshold: 1 });
    expect(cut.totalClusters).toBeGreaterThan(0);
    expect(() => selectClusterCut(dag, { viewPosition: [0, 0, NaN], projectionScale: 400 })).toThrow(RangeError);
    expect(() => selectClusterCut(dag, { viewPosition: [0, 0, 0], projectionScale: 0 })).toThrow(RangeError);
    expect(() => selectClusterCut(dag, { viewPosition: [0, 0, 0], projectionScale: 400, errorThreshold: -1 })).toThrow(
      RangeError,
    );
    const frustum = new Frustum();
    expect(() => selectClusterCut(dag, { viewPosition: [0, 0, 0], projectionScale: 400, frustum })).toThrow(
      /worldMatrix/,
    );
  });

  it('rejects clusters outside the world-space frustum', () => {
    const dag = createTestDag();
    const root = dag.clusters[dag.roots[0]];
    const camera = new PerspectiveCamera({
      fov: 50,
      aspect: 1,
      near: 0.1,
      far: 100,
      position: [root.center[0], root.center[1], root.center[2] + 6],
      target: [root.center[0], root.center[1], root.center[2]],
    });
    const frustum = new Frustum().setFromViewProjection(camera.updateViewProjection());
    const worldMatrix = new Mat4();
    const visible = selectClusterCut(dag, {
      viewPosition: [root.center[0], root.center[1], root.center[2] + 6],
      projectionScale: 400,
      errorThreshold: 1e9,
      frustum,
      worldMatrix,
    });
    expect(visible.clusterIds).toEqual(dag.roots);

    const offCamera = new PerspectiveCamera({
      fov: 50,
      aspect: 1,
      near: 0.1,
      far: 100,
      position: [0, 0, 50],
      target: [0, 0, 100],
    });
    const awayFrustum = new Frustum().setFromViewProjection(offCamera.updateViewProjection());
    const culled = selectClusterCut(dag, {
      viewPosition: [root.center[0], root.center[1], root.center[2] + 6],
      projectionScale: 400,
      errorThreshold: 1e9,
      frustum: awayFrustum,
      worldMatrix,
    });
    expect(culled.clusterIds).toEqual([]);
    expect(culled.triangleCount).toBe(0);
    expect(culled.totalClusters).toBe(0);
    expect(culled.maxLevel).toBe(0);
  });

  it('builds cut statistics and assembles rebased geometry with optional colors', () => {
    const dag = createTestDag();
    const leafIds = dag.clusters.filter((c) => c.level === 0).map((c) => c.id);
    const cut = buildClusterCut(dag, leafIds.slice(0, 2));
    expect(cut.clusterIds).toEqual(leafIds.slice(0, 2));
    expect(cut.totalClusters).toBe(2);
    expect(cut.triangleCount).toBe(
      (dag.clusters[leafIds[0]].indexCount + dag.clusters[leafIds[1]].indexCount) / 3,
    );
    expect(cut.levelCounts[0]).toBe(2);
    expect(() => buildClusterCut(dag, [-1])).toThrow(RangeError);
    expect(() => buildClusterCut(dag, [dag.clusters.length])).toThrow(RangeError);
    expect(() => buildClusterCut(dag, [0.5])).toThrow(RangeError);

    const assembled = assembleClusterCut(dag, leafIds.slice(0, 2), {
      colorForCluster: (cluster) => [cluster.id === leafIds[0] ? 1 : 0, 0, cluster.id === leafIds[1] ? 1 : 0],
    });
    const totalVertices = dag.clusters[leafIds[0]].vertexCount + dag.clusters[leafIds[1]].vertexCount;
    expect(assembled.vertices.length).toBe(totalVertices * CLUSTER_VERTEX_FLOATS);
    expect(Array.from(assembled.indices).every((index) => index < totalVertices)).toBe(true);
    expect(assembled.indices.length).toBe(cut.triangleCount * 3);
    const firstVertexCount = dag.clusters[leafIds[0]].vertexCount;
    expect(Array.from(assembled.vertices.subarray(6, 9))).toEqual([1, 0, 0]);
    const secondBase = firstVertexCount * CLUSTER_VERTEX_FLOATS + 6;
    expect(Array.from(assembled.vertices.subarray(secondBase, secondBase + 3))).toEqual([0, 0, 1]);
    const lastBase = (totalVertices - 1) * CLUSTER_VERTEX_FLOATS + 6;
    expect(Array.from(assembled.vertices.subarray(lastBase, lastBase + 3))).toEqual([0, 0, 1]);
  });
});

describe('ClusterMesh', () => {
  it('defaults to the root cut and switches cuts explicitly', () => {
    const dag = createTestDag();
    const mesh = new ClusterMesh(null, dag, new LambertMaterial());
    expect(mesh.currentCut.clusterIds).toEqual(dag.roots);
    expect(mesh.selectedClusters.map((cluster) => cluster.id)).toEqual(dag.roots);
    expect(mesh.currentCut.triangleCount).toBe(dag.clusters[dag.roots[0]].indexCount / 3);

    const leafIds = dag.clusters.filter((c) => c.level === 0).map((c) => c.id);
    expect(mesh.setClusterIds(leafIds)).toBe(true);
    expect(mesh.selectedClusters).toHaveLength(leafIds.length);
    expect(mesh.currentCut.triangleCount).toBe(dag.sourceTriangles);
    expect(mesh.setClusterIds(leafIds)).toBe(false);
    expect(() => mesh.setClusterIds([dag.clusters.length])).toThrow(RangeError);
    expect(() => new ClusterMesh(null, { ...dag, clusters: [], roots: [] }, new LambertMaterial())).toThrow(
      /at least one root/,
    );
    expect(() => new ClusterMesh(null, dag, new LambertMaterial(), { errorThreshold: -1 })).toThrow(RangeError);
  });

  it('updates cuts from view position and projection scale', () => {
    const dag = createTestDag();
    const mesh = new ClusterMesh(null, dag, new LambertMaterial(), { errorThreshold: 0 });
    const root = dag.clusters[dag.roots[0]];
    expect(mesh.updateCut([root.center[0], root.center[1], root.center[2] + 4], 500)).toBe(true);
    expect(mesh.currentCut.triangleCount).toBe(dag.sourceTriangles);
    expect(mesh.currentCut.maxLevel).toBe(0);
    // Same view again does not change the cut.
    expect(mesh.updateCut({ x: root.center[0], y: root.center[1], z: root.center[2] + 4 }, 500)).toBe(false);
    // Very coarse threshold collapses to the root.
    expect(mesh.updateCut([root.center[0], root.center[1], root.center[2] + 4], 500, { errorThreshold: 1e9 })).toBe(true);
    expect(mesh.currentCut.clusterIds).toEqual(dag.roots);
  });

  it('selects the cut for a perspective camera and handles transforms', () => {
    const dag = createTestDag();
    const mesh = new ClusterMesh(null, dag, new LambertMaterial(), { errorThreshold: 0 });
    const root = dag.clusters[dag.roots[0]];
    const camera = new PerspectiveCamera({ fov: 48, aspect: 16 / 9, near: 0.1, far: 200 });
    camera.position.set(root.center[0], root.center[1], root.center[2] + 5);
    camera.target.set(root.center[0], root.center[1], root.center[2]);
    expect(mesh.updateForCamera(camera, 480)).toBe(true);
    expect(mesh.currentCut.triangleCount).toBe(dag.sourceTriangles);
    expect(mesh.currentCut.maxLevel).toBe(0);

    // Moving mesh and camera together by the same translation keeps the local-space cut.
    mesh.position.set(7, -2, 3);
    camera.position.set(root.center[0] + 7, root.center[1] - 2, root.center[2] + 3 + 5);
    camera.target.set(root.center[0] + 7, root.center[1] - 2, root.center[2] + 3);
    expect(mesh.updateForCamera(camera, 480)).toBe(false);
    expect(mesh.currentCut.maxLevel).toBe(0);

    // Raising the threshold coarsens the cut.
    mesh.errorThreshold = 1e9;
    expect(mesh.updateForCamera(camera, 480)).toBe(true);
    expect(mesh.currentCut.clusterIds).toEqual(dag.roots);
    expect(() => mesh.updateForCamera(camera, 0)).toThrow(RangeError);

    // Frustum rejection yields an empty cut when looking away.
    camera.position.set(0, 0, 50);
    camera.target.set(0, 0, 100);
    const frustum = new Frustum().setFromViewProjection(camera.updateViewProjection());
    mesh.errorThreshold = 0;
    expect(mesh.updateForCamera(camera, 480, frustum)).toBe(true);
    expect(mesh.currentCut.totalClusters).toBe(0);
    expect(mesh.selectedClusters).toHaveLength(0);
  });
});

describe('cluster mesh pass integration', () => {
  function createFakeDevice(): { device: GPUDevice; writeBuffer: () => number } {
    let writes = 0;
    const device = {
      queue: {
        writeBuffer: () => {
          writes++;
        },
      },
    } as unknown as GPUDevice;
    return { device, writeBuffer: () => writes };
  }

  function createFakePass() {
    const drawCalls: Array<{ indexCount: number; instanceCount: number; firstIndex: number; baseVertex: number }> = [];
    const pipelineChanges: unknown[] = [];
    const pass = {
      setBindGroup: () => undefined,
      setPipeline: (pipeline: unknown) => {
        pipelineChanges.push(pipeline);
      },
      setStencilReference: () => undefined,
      setVertexBuffer: () => undefined,
      setIndexBuffer: () => undefined,
      drawIndexed: (indexCount: number, instanceCount = 1, firstIndex = 0, baseVertex = 0) => {
        drawCalls.push({ indexCount, instanceCount, firstIndex, baseVertex });
      },
      drawIndexedIndirect: () => undefined,
      end: () => undefined,
    };
    return { pass, drawCalls, pipelineChanges };
  }

  it('encodes one indexed draw per selected cluster in the scene and shadow passes', () => {
    const dag = createTestDag();
    const mesh = new ClusterMesh(null, dag, new LambertMaterial());
    const leafIds = dag.clusters.filter((c) => c.level === 0).slice(0, 3).map((c) => c.id);
    mesh.setClusterIds(leafIds);
    const expected = mesh.selectedClusters.map((cluster) => ({
      indexCount: cluster.indexCount,
      instanceCount: 1,
      firstIndex: cluster.indexOffset,
      baseVertex: 0,
    }));
    const { device, writeBuffer } = createFakeDevice();
    const fake = createFakePass();
    const encoder = {
      beginRenderPass: () => fake.pass,
    } as unknown as GPUCommandEncoder;
    const uniformBuffer = {} as GPUBuffer;
    const bindGroup = {} as GPUBindGroup;
    const pipeline = { id: 'pipeline' } as unknown as GPURenderPipeline;
    const buffers = {
      vertexBuffer: {} as GPUBuffer,
      indexBuffer: {} as GPUBuffer,
      instanceBuffer: null,
    };

    const sceneResources = {
      getMaterialPipeline: () => pipeline,
      getMaterialResources: () => ({ uniformBuffer, bindGroup }),
      getObjectResources: () => ({ uniformBuffer, bindGroup }),
      getSkinResources: () => {
        throw new Error('unexpected skin request');
      },
      getWebGPUBuffers: () => buffers,
      getSkinBuffer: () => {
        throw new Error('unexpected skin buffer request');
      },
      normalMatrix: new Mat4(),
      objectUniformData: new Float32Array(OBJECT_UNIFORM_LAYOUT.floats),
    } as unknown as ScenePassResources;
    encodeScenePass({
      device,
      encoder,
      colorView: {} as GPUTextureView,
      resolveTarget: null,
      depthView: {} as GPUTextureView,
      colorFormat: 'bgra8unorm',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
      sampleCount: 1,
      frameBindGroup: bindGroup,
      drawOrder: [mesh],
      resources: sceneResources,
    });
    expect(fake.drawCalls).toEqual(expected);
    expect(writeBuffer()).toBeGreaterThanOrEqual(2);

    fake.drawCalls.length = 0;
    fake.pipelineChanges.length = 0;
    const shadowResources = {
      getShadowPipeline: () => pipeline,
      getObjectResources: () => ({ uniformBuffer, bindGroup }),
      getSkinResources: () => {
        throw new Error('unexpected skin request');
      },
      getWebGPUBuffers: () => buffers,
      getSkinBuffer: () => {
        throw new Error('unexpected skin buffer request');
      },
      normalMatrix: new Mat4(),
      objectUniformData: new Float32Array(OBJECT_UNIFORM_LAYOUT.floats),
    } as unknown as ShadowPassResources;
    encodeShadowPass({
      device,
      encoder,
      depthView: {} as GPUTextureView,
      frameBindGroup: bindGroup,
      drawOrder: [mesh],
      resources: shadowResources,
    });
    expect(fake.drawCalls).toEqual(expected);
    expect(fake.pipelineChanges).toEqual([pipeline]);
  });

  it('skips cluster meshes with an empty cut', () => {
    const dag = createTestDag();
    const mesh = new ClusterMesh(null, dag, new LambertMaterial());
    mesh.setClusterIds([]);
    const { device } = createFakeDevice();
    const fake = createFakePass();
    const encoder = { beginRenderPass: () => fake.pass } as unknown as GPUCommandEncoder;
    const buffers = {
      vertexBuffer: {} as GPUBuffer,
      indexBuffer: {} as GPUBuffer,
      instanceBuffer: null,
    };
    const resources = {
      getMaterialPipeline: () => {
        throw new Error('should not request pipeline');
      },
      getMaterialResources: () => ({ uniformBuffer: {} as GPUBuffer, bindGroup: {} as GPUBindGroup }),
      getObjectResources: () => ({ uniformBuffer: {} as GPUBuffer, bindGroup: {} as GPUBindGroup }),
      getSkinResources: () => {
        throw new Error('unexpected skin request');
      },
      getWebGPUBuffers: () => buffers,
      getSkinBuffer: () => {
        throw new Error('unexpected skin buffer request');
      },
      normalMatrix: new Mat4(),
      objectUniformData: new Float32Array(OBJECT_UNIFORM_LAYOUT.floats),
    } as unknown as ScenePassResources;
    encodeScenePass({
      device,
      encoder,
      colorView: {} as GPUTextureView,
      resolveTarget: null,
      depthView: {} as GPUTextureView,
      colorFormat: 'bgra8unorm',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
      sampleCount: 1,
      frameBindGroup: {} as GPUBindGroup,
      drawOrder: [mesh],
      resources,
    });
    expect(fake.drawCalls).toEqual([]);
  });
});
