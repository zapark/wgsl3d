import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GeometryData } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import {
  CLUSTER_CULL_WORKGROUP_SIZE,
  CLUSTER_CUT_MAX_LEVELS,
  CLUSTER_CUT_STATS_WORDS,
  CLUSTER_DRAW_ARGS_BYTES,
  CLUSTER_RECORD_BYTES,
  CLUSTER_RECORD_WORDS,
  decodeClusterCullingStats,
  packClusterRecords,
} from '../src/core/cluster/clusterCulling';
import { CLUSTER_VERTEX_FLOATS, buildClusterDag, type ClusterDag } from '../src/core/cluster/clusterDag';
import type { Engine } from '../src/core/gpu/Engine';
import { LambertMaterial } from '../src/core/material/materials';
import { Frustum } from '../src/core/math/Frustum';
import { Mat4 } from '../src/core/math/Mat4';
import { encodeScenePass, type ScenePassResources } from '../src/core/pass/ScenePass';
import { encodeShadowPass, type ShadowPassResources } from '../src/core/pass/ShadowPass';
import { Renderer } from '../src/core/Renderer';
import { ClusterMesh } from '../src/core/scene/ClusterMesh';
import { AmbientLight, DirectionalLight } from '../src/core/scene/Light';
import { Group } from '../src/core/scene/Group';
import { Scene } from '../src/core/scene/Scene';
import { CLUSTER_CUT_UNIFORM_BYTES, CLUSTER_CUT_UNIFORM_FLOATS, CLUSTER_CUT_WGSL } from '../src/core/shader/clusterCutShader';

function ensureWebGpuGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
  g.GPUBufferUsage ??= {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  };
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  g.GPUMapMode ??= { READ: 1, WRITE: 2 };
}

beforeAll(() => ensureWebGpuGlobals());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createGridGeometry(cols: number, rows: number): GeometryData {
  const vertices = new Float32Array((cols + 1) * (rows + 1) * CLUSTER_VERTEX_FLOATS);
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= cols; x++) {
      const base = (y * (cols + 1) + x) * CLUSTER_VERTEX_FLOATS;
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

function bytesToFloats(bytes: Uint8Array): Float32Array {
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function bytesToUint32(bytes: Uint8Array): Uint32Array {
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function transformPoint(matrix: Mat4, x: number, y: number, z: number): [number, number, number] {
  const e = matrix.elements;
  return [
    e[0] * x + e[4] * y + e[8] * z + e[12],
    e[1] * x + e[5] * y + e[9] * z + e[13],
    e[2] * x + e[6] * y + e[10] * z + e[14],
  ];
}

interface DrawRecord {
  kind: 'indexed' | 'indirect';
  indexCount?: number;
  instanceCount?: number;
  indirectBuffer?: GPUBuffer;
  indirectOffset?: number;
  vertexBuffers: Map<number, GPUBuffer>;
}

interface RenderPassRecord {
  descriptor: GPURenderPassDescriptor;
  draws: DrawRecord[];
}

interface ComputeDispatchRecord {
  pipeline: GPUComputePipelineDescriptor | null;
  bindGroup: GPUBindGroupDescriptor | null;
  workgroups: [number, number, number];
}

interface ComputePassRecord {
  descriptor: GPUComputePassDescriptor | undefined;
  dispatches: ComputeDispatchRecord[];
}

interface FakeBufferRecord {
  descriptor: GPUBufferDescriptor;
  handle: GPUBuffer;
  bytes: Uint8Array;
  destroyed: boolean;
}

interface FakeGpuOptions {
  maxStorageBufferBindingSize?: number;
}

function createFakeGpu(options: FakeGpuOptions = {}) {
  const renderPasses: RenderPassRecord[] = [];
  const computePasses: ComputePassRecord[] = [];
  const computePipelines: GPUComputePipelineDescriptor[] = [];
  const shaderModules: Array<{ label?: string; code?: string }> = [];
  const bufferRecords: FakeBufferRecord[] = [];
  const bufferByHandle = new Map<GPUBuffer, FakeBufferRecord>();
  const bufferWrites: Array<{ label: string | undefined; bytes: Uint8Array }> = [];
  const copies: Array<{ srcLabel?: string; dstLabel?: string; size: number }> = [];
  const events: string[] = [];
  const pipelineRecords = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();

  const recordOf = (handle: GPUBuffer): FakeBufferRecord | undefined => bufferByHandle.get(handle);
  const labelOf = (handle: GPUBuffer | undefined): string | undefined =>
    handle ? recordOf(handle)?.descriptor.label : undefined;

  const device = {
    features: new Set<string>(),
    limits: { maxStorageBufferBindingSize: options.maxStorageBufferBindingSize ?? 256 * 1024 * 1024 },
    lost: new Promise<never>(() => undefined),
    queue: {
      writeBuffer: (buffer: GPUBuffer, offset: number, data: ArrayBufferView) => {
        const rec = recordOf(buffer);
        const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (rec && offset + view.length <= rec.bytes.length) rec.bytes.set(view, offset);
        bufferWrites.push({ label: rec?.descriptor.label, bytes: view.slice() });
      },
      writeTexture: () => undefined,
      submit: () => {
        events.push('submit');
      },
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: GPUBufferDescriptor) => {
      const bytes = new Uint8Array(descriptor.size ?? 0);
      const handle = {
        label: descriptor.label,
        getMappedRange: () => bytes.buffer,
        mapAsync: () => Promise.resolve(),
        unmap: () => undefined,
        destroy: () => {
          rec.destroyed = true;
        },
      } as unknown as GPUBuffer;
      const rec: FakeBufferRecord = { descriptor, handle, bytes, destroyed: false };
      bufferRecords.push(rec);
      bufferByHandle.set(handle, rec);
      return handle;
    },
    createBindGroup: (descriptor: GPUBindGroupDescriptor) => ({ descriptor }),
    createShaderModule: (descriptor: { label?: string; code?: string }) => {
      shaderModules.push(descriptor);
      return descriptor;
    },
    createTexture: (descriptor: GPUTextureDescriptor) => ({
      descriptor,
      createView: () => ({}) as GPUTextureView,
      destroy: () => undefined,
    }),
    createQuerySet: (descriptor: GPUQuerySetDescriptor) => ({
      descriptor,
      destroy: () => undefined,
    }),
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      const pipeline = { label: descriptor.label } as unknown as GPURenderPipeline;
      pipelineRecords.set(pipeline, descriptor);
      return pipeline;
    },
    createComputePipeline: (descriptor: GPUComputePipelineDescriptor) => {
      computePipelines.push(descriptor);
      return {
        label: descriptor.label,
        getBindGroupLayout: (index: number) => ({ kind: 'compute-bgl', pipelineLabel: descriptor.label, index }),
      } as unknown as GPUComputePipeline;
    },
    createCommandEncoder: () => ({
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        events.push('render-pass');
        const record: RenderPassRecord = { descriptor, draws: [] };
        renderPasses.push(record);
        let currentPipeline: GPURenderPipelineDescriptor | null = null;
        const currentVertexBuffers = new Map<number, GPUBuffer>();
        return {
          setBindGroup: () => undefined,
          setPipeline: (pipeline: GPURenderPipeline) => {
            currentPipeline = pipelineRecords.get(pipeline) ?? null;
          },
          setVertexBuffer: (slot: number, buffer: GPUBuffer) => {
            currentVertexBuffers.set(slot, buffer);
          },
          setIndexBuffer: () => undefined,
          drawIndexed: (indexCount: number, instanceCount = 1) => {
            record.draws.push({
              kind: 'indexed',
              indexCount,
              instanceCount,
              vertexBuffers: new Map(currentVertexBuffers),
            });
            void currentPipeline;
          },
          drawIndexedIndirect: (indirectBuffer: GPUBuffer, indirectOffset: number) => {
            record.draws.push({
              kind: 'indirect',
              indirectBuffer,
              indirectOffset,
              vertexBuffers: new Map(currentVertexBuffers),
            });
          },
          end: () => undefined,
        } as unknown as GPURenderPassEncoder;
      },
      beginComputePass: (descriptor?: GPUComputePassDescriptor) => {
        events.push('compute-pass');
        const record: ComputePassRecord = { descriptor, dispatches: [] };
        computePasses.push(record);
        let currentPipeline: GPUComputePipelineDescriptor | null = null;
        let currentBindGroup: GPUBindGroupDescriptor | null = null;
        return {
          setPipeline: (pipeline: GPUComputePipeline) => {
            const label = (pipeline as unknown as { label?: string }).label;
            currentPipeline = computePipelines.find((p) => p.label === label) ?? null;
          },
          setBindGroup: (_index: number, group: unknown) => {
            currentBindGroup = (group as { descriptor: GPUBindGroupDescriptor }).descriptor;
          },
          dispatchWorkgroups: (x: number, y = 1, z = 1) => {
            record.dispatches.push({ pipeline: currentPipeline, bindGroup: currentBindGroup, workgroups: [x, y, z] });
            events.push('compute-dispatch');
          },
          end: () => undefined,
        } as unknown as GPUComputePassEncoder;
      },
      copyBufferToBuffer: (src: GPUBuffer, srcOffset: number, dst: GPUBuffer, dstOffset: number, size: number) => {
        const source = recordOf(src);
        const target = recordOf(dst);
        copies.push({ srcLabel: source?.descriptor.label, dstLabel: target?.descriptor.label, size });
        if (
          source &&
          target &&
          srcOffset + size <= source.bytes.length &&
          dstOffset + size <= target.bytes.length
        ) {
          target.bytes.set(source.bytes.subarray(srcOffset, srcOffset + size), dstOffset);
        }
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };

  const engine = {
    device: device as unknown as GPUDevice,
    format: 'bgra8unorm',
    canvas: { width: 160, height: 120 },
    getCurrentTextureView: () => ({}) as GPUTextureView,
    getClearColor: () => ({ r: 0, g: 0, b: 0, a: 1 }),
  } as unknown as Engine;

  return {
    device: device as unknown as GPUDevice,
    engine,
    renderPasses,
    computePasses,
    computePipelines,
    shaderModules,
    bufferRecords,
    bufferWrites,
    copies,
    events,
    recordOf,
    labelOf,
  };
}

describe('packClusterRecords and decodeClusterCullingStats', () => {
  it('packs each cluster into a 64-byte record matching the WGSL layout', () => {
    const dag = createTestDag();
    const buffer = packClusterRecords(dag);
    expect(buffer.byteLength).toBe(dag.clusters.length * CLUSTER_RECORD_BYTES);
    const floats = new Float32Array(buffer);
    const uints = new Uint32Array(buffer);
    for (const cluster of dag.clusters) {
      const base = cluster.id * CLUSTER_RECORD_WORDS;
      expect(floats[base + 0]).toBeCloseTo(cluster.center[0], 5);
      expect(floats[base + 1]).toBeCloseTo(cluster.center[1], 5);
      expect(floats[base + 2]).toBeCloseTo(cluster.center[2], 5);
      expect(floats[base + 3]).toBeCloseTo(cluster.radius, 5);
      expect(floats[base + 4]).toBeCloseTo(cluster.error, 5);
      expect(uints[base + 8]).toBe(cluster.indexOffset);
      expect(uints[base + 9]).toBe(cluster.indexCount);
      expect(uints[base + 10]).toBe(cluster.parent < 0 ? 0xffffffff : cluster.parent);
      expect(uints[base + 11]).toBe(cluster.children.length > 0 ? 1 : 0);
      expect(uints[base + 12]).toBe(cluster.level);
      for (const unused of [5, 6, 7, 13, 14, 15]) {
        expect(uints[base + unused]).toBe(0);
      }
    }
    const root = dag.clusters[dag.roots[0]];
    expect(uints[root.id * CLUSTER_RECORD_WORDS + 10]).toBe(0xffffffff);
    expect(uints[root.id * CLUSTER_RECORD_WORDS + 11]).toBe(root.children.length > 0 ? 1 : 0);
    const leaf = dag.clusters.find((cluster) => cluster.level === 0)!;
    expect(leaf.children.length).toBe(0);
    expect(uints[leaf.id * CLUSTER_RECORD_WORDS + 11]).toBe(0);
  });

  it('decodes statistics words and clamps the visible cluster count', () => {
    const words = new Uint32Array(CLUSTER_CUT_STATS_WORDS);
    words[0] = 99;
    words[1] = 1234;
    words[2] = 5;
    words[3] = 3;
    const stats = decodeClusterCullingStats(words, 12, 4);
    expect(stats.totalClusters).toBe(12);
    expect(stats.visibleClusters).toBe(12);
    expect(stats.visibleTriangles).toBe(1234);
    expect(stats.levelCounts).toEqual([5, 3, 0, 0]);

    const clamped = decodeClusterCullingStats(new Uint32Array([4, 100, 1]), 10, 1);
    expect(clamped.visibleClusters).toBe(4);
    expect(clamped.levelCounts).toEqual([1]);
    expect(clamped.levelCounts.length).toBeLessThanOrEqual(CLUSTER_CUT_MAX_LEVELS);
  });

  it('exposes the shader source and uniform size', () => {
    expect(CLUSTER_CUT_UNIFORM_FLOATS).toBe(52);
    expect(CLUSTER_CUT_UNIFORM_BYTES).toBe(208);
    expect(CLUSTER_CUT_WGSL).toContain('@compute @workgroup_size(64)');
    expect(CLUSTER_CUT_WGSL).toContain('atomicAdd(&stats.visibleClusters, 1u)');
    expect(CLUSTER_CUT_WGSL).toContain('0xffffffffu');
    expect(CLUSTER_CULL_WORKGROUP_SIZE).toBe(64);
  });
});

describe('ClusterMesh gpuDriven option', () => {
  it('defaults to false and can be enabled at construction or toggled later', () => {
    const dag = createTestDag();
    const cpuMesh = new ClusterMesh(null, dag, new LambertMaterial());
    expect(cpuMesh.gpuDriven).toBe(false);
    const gpuMesh = new ClusterMesh(null, dag, new LambertMaterial(), { gpuDriven: true, errorThreshold: 5 });
    expect(gpuMesh.gpuDriven).toBe(true);
    expect(gpuMesh.errorThreshold).toBe(5);
    gpuMesh.gpuDriven = false;
    expect(gpuMesh.gpuDriven).toBe(false);
  });
});

describe('scene and shadow passes with cluster indirect buffers', () => {
  it('draws one indexed indirect call per cluster record even without CPU-selected clusters', () => {
    const dag = createTestDag();
    const mesh = new ClusterMesh(null, dag, new LambertMaterial(), { gpuDriven: true });
    mesh.setClusterIds([]);
    expect(mesh.selectedClusters.length).toBe(0);
    const draws: Array<{ offset: number; buffer: GPUBuffer; indexCount?: number }> = [];
    let drawIndexedCalls = 0;
    const fakeVertex = {} as GPUBuffer;
    const fakeIndex = {} as GPUBuffer;
    const fakeClusterIndirect = {} as GPUBuffer;
    const fakeUniform = {} as GPUBuffer;
    const encoder = {
      beginRenderPass: () => ({
        setBindGroup: () => undefined,
        setPipeline: () => undefined,
        setStencilReference: () => undefined,
        setVertexBuffer: () => undefined,
        setIndexBuffer: () => undefined,
        drawIndexed: () => {
          drawIndexedCalls++;
        },
        drawIndexedIndirect: (buffer: GPUBuffer, offset: number) => {
          draws.push({ offset, buffer });
        },
        end: () => undefined,
      }),
    } as unknown as GPUCommandEncoder;
    const device = { queue: { writeBuffer: () => undefined } } as unknown as GPUDevice;
    const objectUniformData = new Float32Array(32);
    const resources: ScenePassResources = {
      getMaterialPipeline: () => ({}) as GPURenderPipeline,
      getMaterialResources: () => ({ uniformBuffer: fakeUniform, bindGroup: {} as GPUBindGroup }),
      getObjectResources: () => ({ uniformBuffer: fakeUniform, bindGroup: {} as GPUBindGroup }),
      getSkinResources: () => ({ uniformBuffer: fakeUniform, bindGroup: {} as GPUBindGroup }),
      getWebGPUBuffers: () => ({
        vertexBuffer: fakeVertex,
        indexBuffer: fakeIndex,
        instanceBuffer: null,
        clusterIndirectBuffer: fakeClusterIndirect,
        clusterIndirectCount: dag.clusters.length,
      }),
      getSkinBuffer: () => fakeVertex,
      normalMatrix: new Mat4(),
      objectUniformData,
    };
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
    expect(drawIndexedCalls).toBe(0);
    expect(draws.length).toBe(dag.clusters.length);
    draws.forEach((draw, index) => {
      expect(draw.buffer).toBe(fakeClusterIndirect);
      expect(draw.offset).toBe(index * CLUSTER_DRAW_ARGS_BYTES);
    });

    const shadowCaptured: Array<{ offset: number; buffer: GPUBuffer }> = [];
    const shadowResources: ShadowPassResources = {
      getShadowPipeline: () => ({}) as GPURenderPipeline,
      getObjectResources: () => ({ uniformBuffer: fakeUniform, bindGroup: {} as GPUBindGroup }),
      getSkinResources: () => ({ uniformBuffer: fakeUniform, bindGroup: {} as GPUBindGroup }),
      getWebGPUBuffers: () => ({
        vertexBuffer: fakeVertex,
        indexBuffer: fakeIndex,
        instanceBuffer: null,
        clusterIndirectBuffer: fakeClusterIndirect,
        clusterIndirectCount: 3,
      }),
      getSkinBuffer: () => fakeVertex,
      normalMatrix: new Mat4(),
      objectUniformData,
    };
    const shadowEncoder = {
      beginRenderPass: () => ({
        setBindGroup: () => undefined,
        setPipeline: () => undefined,
        setVertexBuffer: () => undefined,
        setIndexBuffer: () => undefined,
        drawIndexed: () => undefined,
        drawIndexedIndirect: (buffer: GPUBuffer, offset: number) => {
          shadowCaptured.push({ offset, buffer });
        },
        end: () => undefined,
      }),
    } as unknown as GPUCommandEncoder;
    encodeShadowPass({
      device,
      encoder: shadowEncoder,
      depthView: {} as GPUTextureView,
      frameBindGroup: {} as GPUBindGroup,
      drawOrder: [mesh],
      resources: shadowResources,
    });
    expect(shadowCaptured.length).toBe(3);
    shadowCaptured.forEach((draw, index) => {
      expect(draw.buffer).toBe(fakeClusterIndirect);
      expect(draw.offset).toBe(index * CLUSTER_DRAW_ARGS_BYTES);
    });
  });
});

function createClusterScene(gpu: ReturnType<typeof createFakeGpu>, options: { castShadow?: boolean } = {}) {
  const dag = createTestDag();
  const scene = new Scene();
  scene.add(new AmbientLight());
  if (options.castShadow) {
    scene.add(
      new DirectionalLight({
        direction: [-0.4, -1, -0.3],
        castShadow: true,
        shadowMapSize: 512,
        shadowExtent: 8,
      }),
    );
  }
  const mesh = new ClusterMesh(gpu.device, dag, new LambertMaterial(), {
    errorThreshold: 3,
    gpuDriven: true,
  });
  mesh.castShadow = options.castShadow ?? false;
  scene.add(mesh);
  const camera = new PerspectiveCamera({
    position: [0, 2, 6],
    target: [0, 0, 0],
    fov: 50,
    aspect: gpu.engine.canvas!.width / gpu.engine.canvas!.height,
    near: 0.1,
    far: 100,
  });
  return { dag, scene, mesh, camera };
}

describe('Renderer GPU cluster cut', () => {
  it('dispatches the cluster-cut compute pass and draws per-cluster indirect records', () => {
    const gpu = createFakeGpu();
    const renderer = new Renderer(gpu.engine);
    const { dag, scene, mesh, camera } = createClusterScene(gpu);
    renderer.render(scene, camera);

    expect(gpu.computePipelines.length).toBe(1);
    expect(gpu.computePipelines[0].label).toBe('wgsl-engine:cluster-cut');
    expect(gpu.shaderModules.some((module) => module.code === CLUSTER_CUT_WGSL)).toBe(true);

    expect(gpu.computePasses.length).toBe(1);
    expect(gpu.computePasses[0].dispatches.length).toBe(1);
    const dispatch = gpu.computePasses[0].dispatches[0];
    expect(dispatch.workgroups).toEqual([Math.ceil(dag.clusters.length / CLUSTER_CULL_WORKGROUP_SIZE), 1, 1]);
    const entries = dispatch.bindGroup!.entries as Array<{ binding: number; resource: { buffer: GPUBuffer } }>;
    expect(entries.map((entry) => entry.binding)).toEqual([0, 1, 2, 3]);
    expect(entries.map((entry) => gpu.labelOf(entry.resource.buffer))).toEqual([
      'wgsl-engine:cluster-cut-uniform',
      'wgsl-engine:cluster-records',
      'wgsl-engine:cluster-indirect',
      'wgsl-engine:cluster-cut-stats',
    ]);

    const records = gpu.recordOf(entries[1].resource.buffer)!;
    expect(records.bytes.length).toBe(dag.clusters.length * CLUSTER_RECORD_BYTES);
    expect(Array.from(records.bytes)).toEqual(Array.from(new Uint8Array(packClusterRecords(dag))));
    const indirect = gpu.recordOf(entries[2].resource.buffer)!;
    expect(indirect.descriptor.size).toBe(dag.clusters.length * CLUSTER_DRAW_ARGS_BYTES);
    expect(indirect.descriptor.usage).toBe(
      GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    );
    const stats = gpu.recordOf(entries[3].resource.buffer)!;
    expect(stats.descriptor.size).toBe(CLUSTER_CUT_STATS_WORDS * 4);
    expect(stats.descriptor.usage).toBe(GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);

    // Uniform payload: frustum planes, world matrix, local camera, LOD params, counts.
    const uniformWrite = [...gpu.bufferWrites].reverse().find((w) => w.label === 'wgsl-engine:cluster-cut-uniform')!;
    const floats = bytesToFloats(uniformWrite.bytes);
    const uints = bytesToUint32(uniformWrite.bytes);
    expect(floats.length).toBe(CLUSTER_CUT_UNIFORM_FLOATS);
    const frustumPlanes = new Frustum()
      .setFromViewProjection(camera.updateViewProjection())
      .copyPlanesTo(new Float32Array(24));
    for (let i = 0; i < 24; i++) expect(floats[i]).toBeCloseTo(frustumPlanes[i], 5);
    for (let i = 0; i < 16; i++) expect(floats[24 + i]).toBeCloseTo(mesh.worldMatrix.elements[i], 5);
    const inverse = new Mat4().copy(mesh.worldMatrix).invert();
    const local = transformPoint(inverse, camera.position.x, camera.position.y, camera.position.z);
    expect(floats[40]).toBeCloseTo(local[0], 5);
    expect(floats[41]).toBeCloseTo(local[1], 5);
    expect(floats[42]).toBeCloseTo(local[2], 5);
    const projection = camera.getProjectionMatrix().elements;
    expect(floats[43]).toBe(Math.fround(0.5 * gpu.engine.canvas!.height * projection[5]));
    expect(floats[44]).toBe(3);
    expect(floats[45]).toBeCloseTo(1, 5);
    expect(uints[48]).toBe(dag.clusters.length);
    expect(uints[49]).toBe(1);

    const statsWrite = [...gpu.bufferWrites].reverse().find((w) => w.label === 'wgsl-engine:cluster-cut-stats')!;
    expect(statsWrite.bytes.length).toBe(CLUSTER_CUT_STATS_WORDS * 4);
    expect(statsWrite.bytes.every((byte) => byte === 0)).toBe(true);

    expect(gpu.renderPasses.length).toBe(1);
    const draws = gpu.renderPasses[0].draws;
    expect(draws.length).toBe(dag.clusters.length);
    draws.forEach((draw, index) => {
      expect(draw.kind).toBe('indirect');
      expect(draw.indirectBuffer).toBe(entries[2].resource.buffer);
      expect(draw.indirectOffset).toBe(index * CLUSTER_DRAW_ARGS_BYTES);
    });
    expect(gpu.events.indexOf('compute-dispatch')).toBeLessThan(gpu.events.indexOf('render-pass'));

    // Readback decodes the statistics buffer written by the compute pass.
    const statsWords = bytesToUint32(stats.bytes);
    statsWords[0] = 3;
    statsWords[1] = 42;
    statsWords[2] = 2;
    statsWords[3] = 1;
    return renderer.readClusterCullingStats(mesh).then((read) => {
      expect(read).not.toBeNull();
      expect(read!.totalClusters).toBe(dag.clusters.length);
      expect(read!.visibleClusters).toBe(3);
      expect(read!.visibleTriangles).toBe(42);
      expect(read!.levelCounts[0]).toBe(2);
      expect(read!.levelCounts[1]).toBe(1);
      expect(read!.levelCounts.length).toBe(dag.levels);
      expect(gpu.copies.some((c) => c.srcLabel === 'wgsl-engine:cluster-cut-stats' && c.size === CLUSTER_CUT_STATS_WORDS * 4)).toBe(true);
    });
  });

  it('uses the updated world matrix and falls back to CPU cuts when gpuDriven is disabled', () => {
    const gpu = createFakeGpu();
    const renderer = new Renderer(gpu.engine);
    const { dag, scene, mesh, camera } = createClusterScene(gpu);
    const group = new Group();
    scene.remove(mesh);
    group.position.set(1, 0, 0);
    group.scale.set(2, 2, 2);
    group.add(mesh);
    scene.add(group);
    mesh.position.set(0, 1, 0);
    renderer.render(scene, camera);
    let uniform = [...gpu.bufferWrites].reverse().find((w) => w.label === 'wgsl-engine:cluster-cut-uniform')!;
    let floats = bytesToFloats(uniform.bytes);
    for (let i = 0; i < 16; i++) expect(floats[24 + i]).toBeCloseTo(mesh.worldMatrix.elements[i], 5);
    expect(floats[44]).toBe(3);
    expect(floats[45]).toBeCloseTo(2, 5);
    const inverse = new Mat4().copy(mesh.worldMatrix).invert();
    const local = transformPoint(inverse, camera.position.x, camera.position.y, camera.position.z);
    expect(floats[40]).toBeCloseTo(local[0], 5);
    expect(floats[41]).toBeCloseTo(local[1], 5);
    expect(floats[42]).toBeCloseTo(local[2], 5);
    expect(gpu.computePasses.length).toBe(1);

    // Disable GPU-driven mode: CPU selected clusters drive indexed draws instead.
    mesh.gpuDriven = false;
    mesh.setClusterIds([dag.clusters[0].id]);
    renderer.render(scene, camera);
    expect(gpu.computePasses.length).toBe(1);
    const cpuFrame = gpu.renderPasses[gpu.renderPasses.length - 1];
    expect(cpuFrame.draws.length).toBe(1);
    expect(cpuFrame.draws[0].kind).toBe('indexed');
    expect(cpuFrame.draws[0].indexCount).toBe(dag.clusters[0].indexCount);
    return expect(renderer.readClusterCullingStats(mesh)).resolves.toBeNull();
  });

  it('still runs the cut when frustum culling is disabled, with the frustum test off', () => {
    const gpu = createFakeGpu();
    const renderer = new Renderer(gpu.engine, { frustumCulling: false });
    const { dag, scene, camera } = createClusterScene(gpu);
    renderer.render(scene, camera);
    expect(gpu.computePasses.length).toBe(1);
    const uniform = [...gpu.bufferWrites].reverse().find((w) => w.label === 'wgsl-engine:cluster-cut-uniform')!;
    const floats = bytesToFloats(uniform.bytes);
    const uints = bytesToUint32(uniform.bytes);
    expect(Array.from(floats.subarray(0, 24))).toEqual(new Array(24).fill(0));
    expect(uints[49]).toBe(0);
    expect(gpu.renderPasses[0].draws.length).toBe(dag.clusters.length);
    expect(gpu.renderPasses[0].draws.every((draw) => draw.kind === 'indirect')).toBe(true);
  });

  it('feeds the shadow pass the same per-cluster indirect args', () => {
    const gpu = createFakeGpu();
    const renderer = new Renderer(gpu.engine);
    const { dag, scene, mesh, camera } = createClusterScene(gpu, { castShadow: true });
    // mesh was created before castShadow; enable it for the shadow pass.
    mesh.castShadow = true;
    renderer.render(scene, camera);
    expect(gpu.computePasses.length).toBe(1);
    expect(gpu.renderPasses.length).toBe(2);
    const computeIndex = gpu.events.indexOf('compute-dispatch');
    const renderIndexes = gpu.events
      .map((event, index) => (event === 'render-pass' ? index : -1))
      .filter((index) => index >= 0);
    expect(renderIndexes.length).toBe(2);
    for (const index of renderIndexes) expect(computeIndex).toBeLessThan(index);
    for (const pass of gpu.renderPasses) {
      expect(pass.draws.length).toBe(dag.clusters.length);
      pass.draws.forEach((draw, index) => {
        expect(draw.kind).toBe('indirect');
        expect(draw.indirectOffset).toBe(index * CLUSTER_DRAW_ARGS_BYTES);
        expect(gpu.labelOf(draw.indirectBuffer)).toBe('wgsl-engine:cluster-indirect');
      });
    }
  });

  it('validates storage limits, thresholds and destroys owned cluster buffers', async () => {
    const limited = createFakeGpu({ maxStorageBufferBindingSize: 32 });
    const limitedRenderer = new Renderer(limited.engine);
    const limitedScene = createClusterScene(limited);
    expect(() => limitedRenderer.render(limitedScene.scene, limitedScene.camera)).toThrow(/maxStorageBufferBindingSize/);

    const gpu = createFakeGpu();
    const renderer = new Renderer(gpu.engine);
    const { scene, mesh, camera } = createClusterScene(gpu);
    expect(await renderer.readClusterCullingStats(mesh)).toBeNull();
    mesh.errorThreshold = Number.NaN;
    expect(() => renderer.render(scene, camera)).toThrow(/errorThreshold/);
    mesh.errorThreshold = 3;
    renderer.render(scene, camera);
    const clusterBuffers = gpu.bufferRecords.filter((record) =>
      ['wgsl-engine:cluster-cut-uniform', 'wgsl-engine:cluster-records', 'wgsl-engine:cluster-indirect', 'wgsl-engine:cluster-cut-stats'].includes(
        record.descriptor.label ?? '',
      ),
    );
    expect(clusterBuffers.length).toBe(4);
    expect(clusterBuffers.every((record) => !record.destroyed)).toBe(true);
    renderer.destroy();
    expect(clusterBuffers.every((record) => record.destroyed)).toBe(true);
  });
});
