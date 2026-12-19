import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { LambertMaterial } from '../src/core/material/materials';
import type { Material } from '../src/core/material/Material';
import { Renderer } from '../src/core/Renderer';
import { AmbientLight, DirectionalLight } from '../src/core/scene/Light';
import { InstancedMesh } from '../src/core/scene/InstancedMesh';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';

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
}

interface DrawRecord {
  pipeline: GPURenderPipelineDescriptor | null;
  vertexBuffers: Map<number, GPUBuffer>;
  indexCount: number;
  instanceCount: number;
}

interface PassRecord {
  descriptor: GPURenderPassDescriptor;
  draws: DrawRecord[];
  bindGroups: Map<number, GPUBindGroupDescriptor>;
}

interface FakePipelineLayout {
  descriptor: { label?: string; bindGroupLayouts: unknown[] };
}

interface FakeShaderModule {
  descriptor: { label?: string; code?: string };
}

interface FakeBuffer {
  descriptor: GPUBufferDescriptor;
}

interface FakeDevice {
  device: GPUDevice;
  pipelines: GPURenderPipelineDescriptor[];
  shaderModules: FakeShaderModule[];
  passes: PassRecord[];
  buffers: FakeBuffer[];
  uploads: Array<{ label: string | undefined; data: Float32Array }>;
  labelOf: (buffer: GPUBuffer) => string | undefined;
  lastPass: () => PassRecord;
}

function createFakeDevice(): FakeDevice {
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const shaderModules: FakeShaderModule[] = [];
  const passes: PassRecord[] = [];
  const buffers: FakeBuffer[] = [];
  const uploads: Array<{ label: string | undefined; data: Float32Array }> = [];
  const pipelineRecords = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();
  const bufferRecords = new Map<GPUBuffer, FakeBuffer>();

  const device = {
    queue: {
      writeBuffer: (buffer: GPUBuffer, _offset: number, data: ArrayBufferView) => {
        const record = bufferRecords.get(buffer);
        if (!record) return;
        if (record.descriptor.label === 'wgsl-engine:instances') {
          uploads.push({
            label: record.descriptor.label,
            data: new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
          });
        }
      },
      writeTexture: () => undefined,
      submit: () => undefined,
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: FakePipelineLayout['descriptor']) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: GPUBufferDescriptor) => {
      const record: FakeBuffer = { descriptor };
      buffers.push(record);
      const handle = {
        label: descriptor.label,
        getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
        unmap: () => undefined,
        destroy: () => undefined,
      };
      bufferRecords.set(handle as unknown as GPUBuffer, record);
      return handle as unknown as GPUBuffer;
    },
    createBindGroup: (descriptor: GPUBindGroupDescriptor) => ({ descriptor }),
    createShaderModule: (descriptor: FakeShaderModule['descriptor']) => {
      const module = { descriptor };
      shaderModules.push(module);
      return module;
    },
    createTexture: (descriptor: GPUTextureDescriptor) => {
      const handle = {
        descriptor,
        createView: () => ({}) as GPUTextureView,
        destroy: () => undefined,
      };
      return handle;
    },
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      pipelines.push(descriptor);
      const pipeline = { label: descriptor.label } as unknown as GPURenderPipeline;
      pipelineRecords.set(pipeline, descriptor);
      return pipeline;
    },
    createCommandEncoder: () => ({
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        const record: PassRecord = { descriptor, draws: [], bindGroups: new Map() };
        passes.push(record);
        let currentPipeline: GPURenderPipelineDescriptor | null = null;
        const currentVertexBuffers = new Map<number, GPUBuffer>();
        return {
          descriptor,
          setBindGroup: (slot: number, group: { descriptor: GPUBindGroupDescriptor }) => {
            record.bindGroups.set(slot, group.descriptor);
          },
          setPipeline: (pipeline: GPURenderPipeline) => {
            currentPipeline = pipelineRecords.get(pipeline) ?? null;
          },
          setVertexBuffer: (slot: number, buffer: GPUBuffer) => {
            currentVertexBuffers.set(slot, buffer);
          },
          setIndexBuffer: () => undefined,
          drawIndexed: (indexCount: number, instanceCount = 1) => {
            record.draws.push({
              pipeline: currentPipeline,
              vertexBuffers: new Map(currentVertexBuffers),
              indexCount,
              instanceCount,
            });
          },
          end: () => undefined,
        } as unknown as GPURenderPassEncoder;
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };

  return {
    device: device as unknown as GPUDevice,
    pipelines,
    shaderModules,
    passes,
    buffers,
    uploads,
    labelOf: (buffer) => bufferRecords.get(buffer)?.descriptor.label,
    lastPass: () => passes[passes.length - 1],
  };
}

function createFakeEngine(device: GPUDevice): Engine {
  return {
    device,
    format: 'bgra8unorm',
    canvas: { width: 320, height: 240 },
    getCurrentTextureView: () => ({ id: 'canvas-view' }) as unknown as GPUTextureView,
    getClearColor: () => ({ r: 0, g: 0, b: 0, a: 1 }),
  } as unknown as Engine;
}

function createGeometry(device: GPUDevice, label = 'quad'): Geometry {
  return new Geometry(device, {
    label,
    vertices: new Float32Array(11 * 3),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  });
}

function createStaticMesh(device: GPUDevice, material: Material): Mesh {
  const mesh = new Mesh(createGeometry(device, 'static'), material);
  mesh.position.set(0, 0, -3);
  return mesh;
}

function createInstancedMesh(
  device: GPUDevice,
  material: Material,
  count: number,
  capacity = count,
): InstancedMesh {
  return new InstancedMesh(device, createGeometry(device, 'instanced'), material, capacity);
}

function camera(): PerspectiveCamera {
  return new PerspectiveCamera();
}

beforeAll(() => ensureWebGpuGlobals());

describe('Renderer instancing', () => {
  it('draws an InstancedMesh with the instanced pipeline, second vertex buffer and instance count', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new AmbientLight());
    const mesh = createInstancedMesh(gpu.device, new LambertMaterial(), 4);
    mesh.setColorAt(0, 0xff0000);
    scene.add(mesh);

    renderer.render(scene, camera());
    expect(gpu.passes).toHaveLength(1);
    const draw = gpu.lastPass().draws[0];
    expect(gpu.lastPass().draws).toHaveLength(1);
    expect(draw.pipeline!.label).toBe('wgsl-engine:lambert:instanced');
    expect(draw.pipeline!.vertex!.buffers).toHaveLength(2);
    expect(draw.pipeline!.vertex!.buffers![1]).toBe(InstancedMesh.instanceLayout);
    expect(draw.pipeline!.vertex!.buffers![0]).toBe(Geometry.vertexLayout);
    expect(draw.indexCount).toBe(6);
    expect(draw.instanceCount).toBe(4);
    expect(draw.vertexBuffers.get(0)).toBe(mesh.geometry.vertexBuffer);
    expect(draw.vertexBuffers.get(1)).toBe(mesh.instanceBuffer);
    expect(gpu.labelOf(draw.vertexBuffers.get(1)!)).toBe('wgsl-engine:instances');
    expect(gpu.uploads).toHaveLength(1);
    expect(gpu.uploads[0].data).toHaveLength(4 * 36);
    expect(gpu.uploads[0].data[32]).toBe(1); // instance 0 red
    expect(gpu.uploads[0].data[33]).toBe(0);

    // A second frame reuses the pipeline and does not re-upload clean instance data.
    renderer.render(scene, camera());
    expect(gpu.pipelines.filter((p) => p.label === 'wgsl-engine:lambert:instanced')).toHaveLength(1);
    expect(gpu.lastPass().draws[0].pipeline!.label).toBe('wgsl-engine:lambert:instanced');
    expect(gpu.uploads).toHaveLength(1);

    // Changing the active count only changes the draw's instanceCount.
    mesh.setCount(2);
    renderer.render(scene, camera());
    expect(gpu.lastPass().draws[0].instanceCount).toBe(2);
    expect(gpu.pipelines).toHaveLength(1);
    expect(gpu.uploads).toHaveLength(1);

    // Editing instance data marks it dirty and uploads again on the next frame.
    mesh.setColorAt(1, 0x00ff00);
    renderer.render(scene, camera());
    expect(gpu.uploads).toHaveLength(2);
    expect(gpu.uploads[1].data[36 + 33]).toBe(1);

    // count = 0 skips the draw entirely.
    mesh.setCount(0);
    renderer.render(scene, camera());
    expect(gpu.lastPass().draws).toHaveLength(0);
  });

  it('keeps static and instanced pipelines apart when sharing a material definition', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new AmbientLight());
    const staticMesh = createStaticMesh(gpu.device, new LambertMaterial());
    const instanced = createInstancedMesh(gpu.device, new LambertMaterial(), 3);
    scene.add(staticMesh);
    scene.add(instanced);

    renderer.render(scene, camera());
    const draws = gpu.lastPass().draws;
    expect(draws).toHaveLength(2);

    expect(draws[0].pipeline!.label).toBe('wgsl-engine:lambert');
    expect(draws[0].pipeline!.vertex!.buffers).toHaveLength(1);
    expect(draws[0].instanceCount).toBe(1);
    expect(draws[0].vertexBuffers.has(1)).toBe(false);

    expect(draws[1].pipeline!.label).toBe('wgsl-engine:lambert:instanced');
    expect(draws[1].pipeline!.vertex!.buffers).toHaveLength(2);
    expect(draws[1].instanceCount).toBe(3);
    expect(draws[1].vertexBuffers.get(1)).toBe(instanced.instanceBuffer);

    const moduleLabels = gpu.shaderModules.map((m) => m.descriptor.label);
    expect(moduleLabels).toContain('wgsl-engine:lambert');
    expect(moduleLabels).toContain('wgsl-engine:lambert:instanced');
    const staticModule = gpu.shaderModules.find((m) => m.descriptor.label === 'wgsl-engine:lambert')!;
    const instancedModule = gpu.shaderModules.find((m) => m.descriptor.label === 'wgsl-engine:lambert:instanced')!;
    expect(staticModule.descriptor.code).toContain('object.model * vec4<f32>(input.position, 1.0)');
    expect(staticModule.descriptor.code).not.toContain('instanceModel0');
    expect(instancedModule.descriptor.code).toContain('instanceModel0');
    expect(instancedModule.descriptor.code).toContain('input.instanceColor.rgb');
  });

  it('casts instanced shadows with a dedicated instanced shadow pipeline', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new AmbientLight());
    scene.add(new DirectionalLight({ castShadow: true }));

    const staticMesh = createStaticMesh(gpu.device, new LambertMaterial());
    const opaqueInstanced = createInstancedMesh(gpu.device, new LambertMaterial(), 3);
    opaqueInstanced.setColorAt(0, 0x336699);
    const hiddenInstanced = createInstancedMesh(gpu.device, new LambertMaterial(), 2);
    hiddenInstanced.castShadow = false;
    const transparentInstanced = createInstancedMesh(
      gpu.device,
      new LambertMaterial({ opacity: 0.5 }),
      2,
    );
    transparentInstanced.setColorAt(1, 0xaabbcc);

    scene.add(staticMesh);
    scene.add(opaqueInstanced);
    scene.add(hiddenInstanced);
    scene.add(transparentInstanced);

    renderer.render(scene, camera());
    expect(gpu.passes).toHaveLength(2);
    const shadowPass = gpu.passes[0];
    const mainPass = gpu.passes[1];

    // Shadow pass: static + opaque instanced casters only.
    expect(shadowPass.draws).toHaveLength(2);
    const staticShadow = shadowPass.draws[0];
    const instancedShadow = shadowPass.draws[1];
    expect(staticShadow.pipeline!.label).toBe('wgsl-engine:shadow');
    expect(staticShadow.instanceCount).toBe(1);
    expect(instancedShadow.pipeline!.label).toBe('wgsl-engine:shadow-instanced');
    expect(instancedShadow.pipeline!.fragment).toBeUndefined();
    expect(instancedShadow.pipeline!.vertex!.buffers).toHaveLength(2);
    expect(instancedShadow.pipeline!.vertex!.buffers![1]).toBe(InstancedMesh.instanceLayout);
    expect(instancedShadow.instanceCount).toBe(3);
    expect(instancedShadow.indexCount).toBe(6);
    expect(instancedShadow.vertexBuffers.get(0)).toBe(opaqueInstanced.geometry.vertexBuffer);
    expect(instancedShadow.vertexBuffers.get(1)).toBe(opaqueInstanced.instanceBuffer);

    const shadowPipelines = gpu.pipelines.filter((p) => p.label === 'wgsl-engine:shadow');
    const instancedShadowPipelines = gpu.pipelines.filter(
      (p) => p.label === 'wgsl-engine:shadow-instanced',
    );
    expect(shadowPipelines).toHaveLength(1);
    expect(instancedShadowPipelines).toHaveLength(1);
    const staticLayout = shadowPipelines[0].layout as unknown as FakePipelineLayout;
    const instancedLayout = instancedShadowPipelines[0].layout as unknown as FakePipelineLayout;
    expect(staticLayout.descriptor.bindGroupLayouts).toHaveLength(2);
    expect(instancedLayout.descriptor.bindGroupLayouts).toHaveLength(1);

    // Main pass still draws all four meshes; transparent instanced uses blending.
    expect(mainPass.draws).toHaveLength(4);
    expect(mainPass.draws.map((d) => d.pipeline!.label)).toEqual([
      'wgsl-engine:lambert',
      'wgsl-engine:lambert:instanced',
      'wgsl-engine:lambert:instanced',
      'wgsl-engine:lambert:instanced',
    ]);
    const transparentDraw = mainPass.draws[3];
    expect(transparentDraw.pipeline!.fragment!.targets[0]?.blend).toBeDefined();
    expect(transparentDraw.instanceCount).toBe(2);
    expect(transparentDraw.vertexBuffers.get(1)).toBe(transparentInstanced.instanceBuffer);

    // Each dirty instanced mesh uploads exactly once per frame (shadow pass clears dirty first).
    expect(gpu.uploads).toHaveLength(2);

    // Second frame reuses the cached instanced shadow pipeline and uploads nothing.
    renderer.render(scene, camera());
    expect(gpu.pipelines.filter((p) => p.label === 'wgsl-engine:shadow-instanced')).toHaveLength(1);
    expect(gpu.uploads).toHaveLength(2);
  });

  it('skips zero-count InstancedMesh in the shadow pass and main pass', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new DirectionalLight({ castShadow: true }));
    const mesh = createInstancedMesh(gpu.device, new LambertMaterial(), 3);
    mesh.setCount(0);
    scene.add(mesh);

    renderer.render(scene, camera());
    expect(gpu.passes).toHaveLength(2);
    expect(gpu.passes[0].draws).toHaveLength(0);
    expect(gpu.passes[1].draws).toHaveLength(0);
    // Zero-count meshes do not upload instance data.
    expect(gpu.uploads).toHaveLength(0);
  });
});
