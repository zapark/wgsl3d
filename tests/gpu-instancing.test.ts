import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FrameMetrics } from '../src/core/benchmark/FrameMetrics';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { Engine } from '../src/core/gpu/Engine';
import {
  GpuFrameTimer,
  TIMESTAMP_FRAME_START,
  TIMESTAMP_PASSES_END,
  TIMESTAMP_SCENE_END,
  TIMESTAMP_SHADOW_END,
} from '../src/core/gpu/GpuFrameTimer';
import { LambertMaterial } from '../src/core/material/materials';
import { Frustum } from '../src/core/math/Frustum';
import { Vec3 } from '../src/core/math/Vec3';
import type { RenderPass } from '../src/core/pass/RenderPass';
import { Renderer } from '../src/core/Renderer';
import { InstancedMesh } from '../src/core/scene/InstancedMesh';
import { FRUSTUM_PLANE_FLOATS, INSTANCE_FLOATS, cullInstances } from '../src/core/scene/instanceCulling';
import { AmbientLight, DirectionalLight } from '../src/core/scene/Light';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';
import { INSTANCE_CULL_WGSL } from '../src/core/shader/instanceCullShader';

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

function bytesToFloats(bytes: Uint8Array): Float32Array {
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function bytesToUint32(bytes: Uint8Array): Uint32Array {
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function createInstance(x: number, y: number, z: number, red = 1, green = 1, blue = 1): Float32Array {
  const data = new Float32Array(INSTANCE_FLOATS);
  data[0] = 1;
  data[5] = 1;
  data[10] = 1;
  data[12] = x;
  data[13] = y;
  data[14] = z;
  data[15] = 1;
  data[16] = 1;
  data[21] = 1;
  data[26] = 1;
  data[31] = 1;
  data[32] = red;
  data[33] = green;
  data[34] = blue;
  data[35] = 1;
  return data;
}

interface DrawRecord {
  kind: 'indexed' | 'indirect';
  pipeline: GPURenderPipelineDescriptor | null;
  vertexBuffers: Map<number, GPUBuffer>;
  indexCount?: number;
  instanceCount?: number;
  indirectBuffer?: GPUBuffer;
  indirectOffset?: number;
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
}

interface FakeGpuOptions {
  timestampQuery?: boolean;
  maxStorageBufferBindingSize?: number;
  timestamps?: readonly bigint[];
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
  const timestampMarks: Array<{ querySet: unknown; index: number }> = [];
  const resolveCalls: Array<{ querySet: unknown; count: number }> = [];
  const querySets: Array<{ descriptor: GPUQuerySetDescriptor; destroyed: boolean }> = [];
  const events: string[] = [];
  const pipelineRecords = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();
  let submitCount = 0;

  const recordOf = (handle: GPUBuffer): FakeBufferRecord | undefined => bufferByHandle.get(handle);
  const labelOf = (handle: GPUBuffer | undefined): string | undefined =>
    handle ? recordOf(handle)?.descriptor.label : undefined;

  const device = {
    features: new Set(options.timestampQuery ? ['timestamp-query'] : []),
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
        submitCount++;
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
        destroy: () => undefined,
      } as unknown as GPUBuffer;
      const rec: FakeBufferRecord = { descriptor, handle, bytes };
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
    createQuerySet: (descriptor: GPUQuerySetDescriptor) => {
      const record = { descriptor, destroyed: false };
      querySets.push(record);
      return { destroy: () => { record.destroyed = true; } } as unknown as GPUQuerySet;
    },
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
              pipeline: currentPipeline,
              vertexBuffers: new Map(currentVertexBuffers),
              indexCount,
              instanceCount,
            });
          },
          drawIndexedIndirect: (indirectBuffer: GPUBuffer, indirectOffset: number) => {
            record.draws.push({
              kind: 'indirect',
              pipeline: currentPipeline,
              vertexBuffers: new Map(currentVertexBuffers),
              indirectBuffer,
              indirectOffset,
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
      writeTimestamp: (querySet: GPUQuerySet, queryIndex: number) => {
        timestampMarks.push({ querySet, index: queryIndex });
      },
      resolveQuerySet: (
        querySet: GPUQuerySet,
        _firstQuery: number,
        queryCount: number,
        resolveTarget: GPUBuffer,
        offset: number,
      ) => {
        resolveCalls.push({ querySet, count: queryCount });
        const target = recordOf(resolveTarget);
        const stamps = options.timestamps;
        if (target && stamps) {
          const view = new BigUint64Array(target.bytes.buffer, target.bytes.byteOffset, target.bytes.byteLength / 8);
          for (let i = 0; i < queryCount && i < stamps.length; i++) {
            view[offset / 8 + i] = stamps[i];
          }
        }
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
    bufferWrites,
    copies,
    timestampMarks,
    resolveCalls,
    querySets,
    events,
    recordOf,
    labelOf,
    get submitCount() {
      return submitCount;
    },
  };
}

function frustumForCamera(camera: PerspectiveCamera): { frustum: Frustum; planes: Float32Array } {
  const frustum = new Frustum().setFromViewProjection(camera.updateViewProjection());
  const planes = frustum.copyPlanesTo(new Float32Array(FRUSTUM_PLANE_FLOATS));
  return { frustum, planes };
}

describe('Frustum.copyPlanesTo and cullInstances', () => {
  it('copies planes matching Frustum.intersectsSphere for each instance', () => {
    const camera = new PerspectiveCamera({ position: [0, 0, 5], fov: 60, aspect: 1.5, near: 0.5, far: 50 });
    const { frustum, planes } = frustumForCamera(camera);
    expect(planes.some((value) => value !== 0)).toBe(true);

    const localCenter = new Vec3(0, 0, 0);
    const localRadius = 0.866;
    const positions: Array<[number, number, number]> = [
      [0, 0, 0],
      [10, 0, 0],
      [0, 0, 50],
      [0, 0, -60],
      [100, 100, 0],
      [2, -1, -10],
      [-3, 2, -20],
    ];
    for (const [x, y, z] of positions) {
      const data = createInstance(x, y, z);
      const expected = frustum.intersectsSphere(new Vec3(x, y, z), localRadius) ? 1 : 0;
      expect(cullInstances(data, 1, localCenter, localRadius, planes)).toBe(expected);
    }
  });

  it('compacts visible records and validates input ranges', () => {
    const camera = new PerspectiveCamera({ position: [0, 0, 5], near: 0.5, far: 50 });
    const { planes } = frustumForCamera(camera);
    const data = new Float32Array(3 * INSTANCE_FLOATS);
    data.set(createInstance(0, 0, 0, 1, 0, 0), 0);
    data.set(createInstance(0, 0, 50, 0, 1, 0), INSTANCE_FLOATS);
    data.set(createInstance(1, 0, -2, 0, 0, 1), 2 * INSTANCE_FLOATS);

    const out = new Float32Array(2 * INSTANCE_FLOATS);
    const visible = cullInstances(data, 3, new Vec3(0, 0, 0), 0.5, planes, out);
    expect(visible).toBe(2);
    expect(Array.from(out.subarray(0, INSTANCE_FLOATS))).toEqual(
      Array.from(data.subarray(0, INSTANCE_FLOATS)),
    );
    expect(Array.from(out.subarray(INSTANCE_FLOATS))).toEqual(
      Array.from(data.subarray(2 * INSTANCE_FLOATS, 3 * INSTANCE_FLOATS)),
    );
    expect(out[32]).toBe(1); // first kept instance is red
    expect(out[INSTANCE_FLOATS + 34]).toBe(1); // second kept instance is blue

    expect(cullInstances(data, 0, new Vec3(0, 0, 0), 0.5, planes)).toBe(0);
    expect(() => cullInstances(data, 4, new Vec3(0, 0, 0), 0.5, planes)).toThrow(RangeError);
    expect(() => cullInstances(data, 1, new Vec3(0, 0, 0), 0.5, new Float32Array(4))).toThrow(RangeError);
    expect(() => cullInstances(data, 2, new Vec3(0, 0, 0), 0.5, planes, new Float32Array(0))).toThrow(RangeError);
    expect(() => cullInstances(data, 1, new Vec3(0, 0, 0), 0.5, planes, out, -1)).toThrow(RangeError);
  });
});

describe('InstancedMesh gpuCulling option', () => {
  it('defaults to false and supports construction option plus runtime toggle', () => {
    const geometry = new Geometry(null, createBoxGeometryData(1));
    const plain = new InstancedMesh(null, geometry, new LambertMaterial(), 2);
    expect(plain.gpuCulling).toBe(false);
    const culled = new InstancedMesh(null, geometry, new LambertMaterial(), 2, { gpuCulling: true });
    expect(culled.gpuCulling).toBe(true);
    culled.gpuCulling = false;
    expect(culled.gpuCulling).toBe(false);
    culled.gpuCulling = true;
    expect(culled.gpuCulling).toBe(true);
  });
});

describe('FrameMetrics', () => {
  it('tracks sliding-window average, min, max and fps', () => {
    const metrics = new FrameMetrics(3);
    expect(metrics.capacity).toBe(3);
    expect(metrics.count).toBe(0);
    expect(metrics.snapshot()).toEqual({ frames: 0, averageMs: 0, minMs: 0, maxMs: 0, fps: 0 });

    metrics.add(10);
    metrics.add(20);
    metrics.add(30);
    expect(metrics.count).toBe(3);
    expect(metrics.snapshot()).toEqual({ frames: 3, averageMs: 20, minMs: 10, maxMs: 30, fps: 50 });

    metrics.add(40);
    const snap = metrics.snapshot();
    expect(snap.frames).toBe(3);
    expect(snap.averageMs).toBeCloseTo(30);
    expect(snap.minMs).toBe(20);
    expect(snap.maxMs).toBe(40);
    expect(snap.fps).toBeCloseTo(1000 / 30);

    metrics.reset();
    expect(metrics.snapshot().frames).toBe(0);
    expect(() => new FrameMetrics(0)).toThrow(RangeError);
    expect(() => metrics.add(-1)).toThrow(RangeError);
    expect(() => metrics.add(Number.NaN)).toThrow(RangeError);
  });
});

describe('GpuFrameTimer', () => {
  it('resolves nanosecond timestamps into frame/shadow/scene/passes milliseconds', async () => {
    const gpu = createFakeGpu({ timestampQuery: true, timestamps: [1_000_000n, 3_000_000n, 9_000_000n, 11_000_000n] });
    const timer = new GpuFrameTimer(gpu.device);
    expect(timer.timings).toBeNull();

    const slot = timer.begin();
    expect(slot).toBe(0);
    const encoderA = gpu.device.createCommandEncoder();
    timer.mark(slot!, encoderA, TIMESTAMP_FRAME_START);
    timer.mark(slot!, encoderA, TIMESTAMP_SHADOW_END);
    const encoderB = gpu.device.createCommandEncoder();
    timer.mark(slot!, encoderB, TIMESTAMP_SCENE_END);
    timer.mark(slot!, encoderB, TIMESTAMP_PASSES_END);
    timer.finish(slot!);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(timer.timings).toEqual({
      frameMs: 10,
      shadowMs: 2,
      sceneMs: 6,
      passesMs: 2,
      hasShadow: true,
      hasPasses: true,
    });
    expect(gpu.resolveCalls).toHaveLength(1);
    expect(gpu.resolveCalls[0].count).toBe(4);

    const slots: number[] = [];
    for (let i = 0; i < 4; i++) {
      const reserved = timer.begin();
      expect(reserved).not.toBeNull();
      slots.push(reserved!);
    }
    expect(new Set(slots).size).toBe(4);
    expect(timer.begin()).toBeNull();
    for (const reserved of slots) timer.abort(reserved);
    timer.destroy();
    expect(gpu.querySets).toHaveLength(4);
    expect(gpu.querySets.every((querySet) => querySet.destroyed)).toBe(true);
  });

  it('reports zero shadow/passes durations when those phases are not marked', async () => {
    const gpu = createFakeGpu({ timestampQuery: true, timestamps: [1_000_000n, 0n, 9_000_000n, 0n] });
    const timer = new GpuFrameTimer(gpu.device);
    const slot = timer.begin();
    expect(slot).not.toBeNull();
    const encoder = gpu.device.createCommandEncoder();
    timer.mark(slot!, encoder, TIMESTAMP_FRAME_START);
    timer.mark(slot!, encoder, TIMESTAMP_SCENE_END);
    timer.finish(slot!);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(timer.timings).toEqual({
      frameMs: 8,
      shadowMs: 0,
      sceneMs: 8,
      passesMs: 0,
      hasShadow: false,
      hasPasses: false,
    });
    timer.destroy();
  });
});

describe('Renderer GPU instance culling', () => {
  it('compacts instances with a compute pass and draws them via drawIndexedIndirect', async () => {
    const gpu = createFakeGpu();
    const renderer = new Renderer(gpu.engine);
    const scene = new Scene();
    scene.add(new AmbientLight());
    const geometry = new Geometry(gpu.device, createBoxGeometryData(1));
    const mesh = new InstancedMesh(gpu.device, geometry, new LambertMaterial(), 3, { gpuCulling: true });
    mesh.setTransformAt(0, [0, 0, 0]);
    mesh.setTransformAt(1, [1, 0, 0]);
    mesh.setTransformAt(2, [0, 0, 500]);
    scene.add(mesh);

    const camera = new PerspectiveCamera({ position: [0, 0, 5] });
    renderer.render(scene, camera);

    expect(gpu.computePipelines).toHaveLength(1);
    expect(gpu.computePipelines[0].label).toBe('wgsl-engine:instance-cull');
    expect(gpu.computePipelines[0].layout).toBe('auto');
    expect(gpu.computePipelines[0].compute.entryPoint).toBe('main');
    expect(gpu.shaderModules.some((module) => module.code === INSTANCE_CULL_WGSL)).toBe(true);

    expect(gpu.computePasses).toHaveLength(1);
    expect(gpu.computePasses[0].dispatches).toHaveLength(1);
    const dispatch = gpu.computePasses[0].dispatches[0];
    expect(dispatch.pipeline!.label).toBe('wgsl-engine:instance-cull');
    expect(dispatch.workgroups).toEqual([1, 1, 1]);
    const entries = dispatch.bindGroup!.entries;
    expect(entries).toHaveLength(4);
    const resourceBuffer = (binding: number): GPUBuffer =>
      (entries.find((entry) => entry.binding === binding)!.resource as GPUBufferBinding).buffer;
    expect(gpu.labelOf(resourceBuffer(0))).toBe('wgsl-engine:instance-cull-uniform');
    expect(resourceBuffer(1)).toBe(mesh.instanceBuffer);
    const visibleBuffer = resourceBuffer(2);
    const indirectBuffer = resourceBuffer(3);
    expect(gpu.labelOf(visibleBuffer)).toBe('wgsl-engine:instance-visible');
    expect(gpu.labelOf(indirectBuffer)).toBe('wgsl-engine:instance-indirect');

    const visibleRecord = gpu.recordOf(visibleBuffer)!;
    expect(visibleRecord.descriptor.size).toBe(3 * INSTANCE_FLOATS * 4);
    expect(visibleRecord.descriptor.usage! & GPUBufferUsage.VERTEX).toBe(GPUBufferUsage.VERTEX);
    expect(visibleRecord.descriptor.usage! & GPUBufferUsage.STORAGE).toBe(GPUBufferUsage.STORAGE);

    const uniformWrite = gpu.bufferWrites.filter((w) => w.label === 'wgsl-engine:instance-cull-uniform').pop()!;
    const uniformFloats = bytesToFloats(uniformWrite.bytes);
    expect(uniformFloats).toHaveLength(32);
    expect(uniformFloats[24]).toBe(0);
    expect(uniformFloats[25]).toBe(0);
    expect(uniformFloats[26]).toBe(0);
    expect(uniformFloats[27]).toBeCloseTo(geometry.computeBoundingSphere().radius);
    const uniformUints = bytesToUint32(uniformWrite.bytes);
    expect(uniformUints[28]).toBe(3);
    expect(uniformUints[29]).toBe(3);
    const expectedPlanes = new Frustum()
      .setFromViewProjection(camera.updateViewProjection())
      .copyPlanesTo(new Float32Array(FRUSTUM_PLANE_FLOATS));
    expect(Array.from(uniformFloats.subarray(0, FRUSTUM_PLANE_FLOATS))).toEqual(Array.from(expectedPlanes));

    const indirectWrite = gpu.bufferWrites.filter((w) => w.label === 'wgsl-engine:instance-indirect').pop()!;
    expect(Array.from(bytesToUint32(indirectWrite.bytes))).toEqual([geometry.indexCount, 0, 0, 0, 0]);

    expect(gpu.renderPasses).toHaveLength(1);
    const draws = gpu.renderPasses[0].draws;
    expect(draws).toHaveLength(1);
    expect(draws[0].kind).toBe('indirect');
    expect(draws[0].indirectBuffer).toBe(indirectBuffer);
    expect(draws[0].indirectOffset).toBe(0);
    expect(draws[0].vertexBuffers.get(0)).toBe(geometry.vertexBuffer);
    expect(draws[0].vertexBuffers.get(1)).toBe(visibleBuffer);
    expect(draws[0].pipeline!.label).toBe('wgsl-engine:lambert:instanced');
    expect(draws[0].pipeline!.vertex!.buffers![1]).toBe(InstancedMesh.instanceLayout);

    // Simulate the compute shader claiming 2 visible slots, then read the stats back.
    const indirectRecord = gpu.recordOf(indirectBuffer)!;
    bytesToUint32(indirectRecord.bytes)[1] = 2;
    await expect(renderer.readInstanceCullingStats(mesh)).resolves.toEqual({ total: 3, visible: 2, culled: 1 });
    expect(
      gpu.copies.some(
        (copy) =>
          copy.srcLabel === 'wgsl-engine:instance-indirect' &&
          copy.dstLabel === 'wgsl-engine:instance-cull-readback' &&
          copy.size === 8,
      ),
    ).toBe(true);

    // Toggling gpuCulling off reuses the full instance buffer and a regular instanced draw.
    mesh.gpuCulling = false;
    renderer.render(scene, camera);
    expect(gpu.computePasses).toHaveLength(1);
    const plainDraw = gpu.renderPasses[gpu.renderPasses.length - 1].draws[0];
    expect(plainDraw.kind).toBe('indexed');
    expect(plainDraw.instanceCount).toBe(3);
    expect(plainDraw.vertexBuffers.get(1)).toBe(mesh.instanceBuffer);
    await expect(renderer.readInstanceCullingStats(mesh)).resolves.toBeNull();

    // Re-enabling with renderer frustum culling off skips the compute pass too.
    mesh.gpuCulling = true;
    renderer.frustumCulling = false;
    renderer.render(scene, camera);
    expect(gpu.computePasses).toHaveLength(1);
    expect(gpu.renderPasses[gpu.renderPasses.length - 1].draws[0].kind).toBe('indexed');
    await expect(renderer.readInstanceCullingStats(mesh)).resolves.toBeNull();

    // The compute pipeline and per-mesh resources are reused after toggling back on.
    renderer.frustumCulling = true;
    renderer.render(scene, camera);
    expect(gpu.computePipelines).toHaveLength(1);
    expect(gpu.computePasses).toHaveLength(2);
    expect(gpu.renderPasses[gpu.renderPasses.length - 1].draws[0].kind).toBe('indirect');
    renderer.destroy();
  });

  it('keeps the shadow pass on the full instance buffer while the main pass draws culled instances', () => {
    const gpu = createFakeGpu();
    const renderer = new Renderer(gpu.engine);
    const scene = new Scene();
    scene.add(new AmbientLight());
    scene.add(new DirectionalLight({ castShadow: true }));
    const geometry = new Geometry(gpu.device, createBoxGeometryData(1));
    const mesh = new InstancedMesh(gpu.device, geometry, new LambertMaterial(), 3, { gpuCulling: true });
    mesh.setTransformAt(0, [0, 0, 0]);
    mesh.setTransformAt(1, [1, 0, 0]);
    mesh.setTransformAt(2, [0, 0, 500]);
    scene.add(mesh);
    renderer.render(scene, new PerspectiveCamera({ position: [0, 0, 5] }));

    expect(gpu.renderPasses).toHaveLength(2);
    const shadowDraw = gpu.renderPasses[0].draws[0];
    expect(shadowDraw.pipeline!.label).toBe('wgsl-engine:shadow-instanced');
    expect(shadowDraw.instanceCount).toBe(3);
    expect(shadowDraw.vertexBuffers.get(1)).toBe(mesh.instanceBuffer);
    const mainDraw = gpu.renderPasses[1].draws[0];
    expect(mainDraw.kind).toBe('indirect');
    expect(mainDraw.vertexBuffers.get(1)).not.toBe(mesh.instanceBuffer);

    const computeIndex = gpu.events.indexOf('compute-dispatch');
    const firstRenderPass = gpu.events.indexOf('render-pass');
    expect(computeIndex).toBeGreaterThanOrEqual(0);
    expect(computeIndex).toBeLessThan(firstRenderPass);
    renderer.destroy();
  });

  it('rejects GPU culling when the instance storage buffer exceeds the device limit', () => {
    const gpu = createFakeGpu({ maxStorageBufferBindingSize: 1024 });
    const renderer = new Renderer(gpu.engine);
    const scene = new Scene();
    scene.add(new AmbientLight());
    const geometry = new Geometry(gpu.device, createBoxGeometryData(1));
    const mesh = new InstancedMesh(gpu.device, geometry, new LambertMaterial(), 10, { gpuCulling: true });
    scene.add(mesh);
    expect(() => renderer.render(scene, new PerspectiveCamera({ position: [0, 0, 5] }))).toThrow(
      /maxStorageBufferBindingSize/,
    );
    renderer.destroy();
  });
});

describe('Renderer GPU timing', () => {
  it('writes timestamp marks for frame start, shadow, scene and passes and exposes gpuTimings', async () => {
    const gpu = createFakeGpu({ timestampQuery: true });
    const renderer = new Renderer(gpu.engine, { timing: true });
    expect(renderer.supportsGpuTiming).toBe(true);
    expect(renderer.gpuTimings).toBeNull();

    const scene = new Scene();
    scene.add(new AmbientLight());
    scene.add(new DirectionalLight({ castShadow: true }));
    scene.add(new Mesh(new Geometry(gpu.device, createBoxGeometryData(1)), new LambertMaterial()));
    const passStub = { enabled: true, encode: () => undefined } as unknown as RenderPass;
    renderer.addPass(passStub);

    renderer.render(scene, new PerspectiveCamera({ position: [0, 3, 6] }));
    expect(gpu.timestampMarks.map((mark) => mark.index)).toEqual([
      TIMESTAMP_FRAME_START,
      TIMESTAMP_SHADOW_END,
      TIMESTAMP_SCENE_END,
      TIMESTAMP_PASSES_END,
    ]);

    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(renderer.gpuTimings).not.toBeNull();
    expect(renderer.gpuTimings!.hasShadow).toBe(true);
    expect(renderer.gpuTimings!.hasPasses).toBe(true);
    for (const value of [renderer.gpuTimings!.frameMs, renderer.gpuTimings!.shadowMs, renderer.gpuTimings!.sceneMs]) {
      expect(value).toBeGreaterThanOrEqual(0);
    }
    renderer.destroy();
  });

  it('warns and disables GPU timing when timestamp-query is unavailable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gpu = createFakeGpu();
    const renderer = new Renderer(gpu.engine, { timing: true });
    expect(renderer.supportsGpuTiming).toBe(false);
    expect(renderer.gpuTimings).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('timestamp-query');

    renderer.render(new Scene(), new PerspectiveCamera());
    expect(gpu.timestampMarks).toHaveLength(0);
    expect(gpu.resolveCalls).toHaveLength(0);
    renderer.destroy();
  });
});

describe('Engine timestampQuery', () => {
  it('requests the timestamp-query feature only when supported and asked for', async () => {
    const requestDevice = vi.fn(
      async (_descriptor: GPUDeviceDescriptor) =>
        ({ lost: new Promise<never>(() => undefined), destroy: () => undefined }) as unknown as GPUDevice,
    );
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({ features: new Set(['timestamp-query']), requestDevice }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    });
    const engine = new Engine({ timestampQuery: true, label: 'test-device' });
    await engine.init();
    expect(requestDevice).toHaveBeenCalledTimes(1);
    expect(requestDevice.mock.calls[0][0]).toEqual({
      label: 'test-device',
      requiredFeatures: ['timestamp-query'],
    });

    requestDevice.mockClear();
    const plain = new Engine();
    await plain.init();
    expect(requestDevice.mock.calls[0][0]).toEqual({ label: 'wgsl-engine', requiredFeatures: [] });

    requestDevice.mockClear();
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({ features: new Set<string>(), requestDevice }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    });
    const unsupported = new Engine({ timestampQuery: true });
    await unsupported.init();
    expect(requestDevice.mock.calls[0][0]).toEqual({ label: 'wgsl-engine', requiredFeatures: [] });
  });
});
