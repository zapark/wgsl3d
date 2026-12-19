import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { RenderTarget } from '../src/core/gpu/RenderTarget';
import { LambertMaterial } from '../src/core/material/materials';
import { Renderer } from '../src/core/Renderer';
import { AmbientLight } from '../src/core/scene/Light';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';
import {
  assembleCustomPostShader,
  assembleFullscreenFragmentShader,
  BLOOM_EXTRACT_FRAGMENT_WGSL,
  BLUR_FRAGMENT_WGSL,
  COMPOSITE_FRAGMENT_WGSL,
  CUSTOM_POST_INTERFACE_WGSL,
  FULLSCREEN_VERTEX_WGSL,
  FXAA_FRAGMENT_WGSL,
} from '../src/core/post/shaders';
import type { CustomPostPass } from '../src/core/post/PostProcessing';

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
  kind: 'draw' | 'drawIndexed';
  pipeline: GPURenderPipelineDescriptor | null;
  bindGroups: Map<number, GPUBindGroupDescriptor>;
  vertexBuffers: Map<number, GPUBuffer>;
  vertexCount: number;
  indexCount: number;
  instanceCount: number;
}

interface PassRecord {
  descriptor: GPURenderPassDescriptor;
  draws: DrawRecord[];
}

interface FakeView {
  texture?: FakeTextureRecord;
  descriptor?: GPUTextureViewDescriptor;
}

interface FakeTextureRecord {
  descriptor: GPUTextureDescriptor;
  label: string | undefined;
  size: [number, number];
  format: string;
  usage: number;
  destroyed: boolean;
  createView: (descriptor?: GPUTextureViewDescriptor) => FakeView;
  destroy: () => void;
}

interface FakeBufferRecord {
  descriptor: GPUBufferDescriptor;
  label: string | undefined;
  destroyed: boolean;
  writes: Uint8Array[];
}

interface ShaderModuleDescriptorLike {
  label?: string;
  code?: string;
}

interface FakeDevice {
  device: GPUDevice;
  canvasView: FakeView;
  canvasViewCalls: number;
  pipelines: GPURenderPipelineDescriptor[];
  shaderModules: Array<{ descriptor: ShaderModuleDescriptorLike }>;
  passes: PassRecord[];
  textures: FakeTextureRecord[];
  buffers: FakeBufferRecord[];
  submits: string[];
  textureByLabel: (label: string) => FakeTextureRecord | undefined;
  texturesByLabel: (label: string) => FakeTextureRecord[];
  bufferByLabel: (label: string) => FakeBufferRecord | undefined;
  lastWriteFloats: (label: string) => Float32Array | null;
}

function textureSize(descriptor: GPUTextureDescriptor): [number, number] {
  const size = Array.isArray(descriptor.size) ? descriptor.size : [descriptor.size, descriptor.size, 1];
  return [Number(size[0] ?? 1), Number(size[1] ?? 1)];
}

function createFakeDevice(): FakeDevice {
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const shaderModules: Array<{ descriptor: ShaderModuleDescriptorLike }> = [];
  const passes: PassRecord[] = [];
  const textures: FakeTextureRecord[] = [];
  const buffers: FakeBufferRecord[] = [];
  const submits: string[] = [];
  const pipelineRecords = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();
  const bufferRecords = new Map<GPUBuffer, FakeBufferRecord>();

  const canvasView: FakeView = { texture: undefined, descriptor: { label: 'canvas-view' } as GPUTextureViewDescriptor };

  const device = {
    queue: {
      writeBuffer: (buffer: GPUBuffer, _offset: number, data: ArrayBufferView | ArrayBuffer) => {
        const record = bufferRecords.get(buffer);
        if (!record) return;
        const bytes =
          data instanceof ArrayBuffer
            ? new Uint8Array(data.slice(0))
            : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        record.writes.push(bytes);
      },
      writeTexture: () => undefined,
      submit: (commandBuffers: Array<{ label?: string }>) => {
        for (const commandBuffer of commandBuffers) submits.push(commandBuffer?.label ?? 'unnamed');
      },
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: GPUBufferDescriptor) => {
      const record: FakeBufferRecord = {
        descriptor,
        label: descriptor.label,
        destroyed: false,
        writes: [],
      };
      buffers.push(record);
      const handle = {
        label: descriptor.label,
        getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
        unmap: () => undefined,
        destroy: () => {
          record.destroyed = true;
        },
      };
      bufferRecords.set(handle as unknown as GPUBuffer, record);
      return handle as unknown as GPUBuffer;
    },
    createBindGroup: (descriptor: GPUBindGroupDescriptor) => ({ descriptor }),
    createShaderModule: (descriptor: ShaderModuleDescriptorLike) => {
      const module = { descriptor };
      shaderModules.push(module);
      return module;
    },
    createTexture: (descriptor: GPUTextureDescriptor) => {
      const record: FakeTextureRecord = {
        descriptor,
        label: descriptor.label,
        size: textureSize(descriptor),
        format: String(descriptor.format),
        usage: Number(descriptor.usage),
        destroyed: false,
        createView: (viewDescriptor?: GPUTextureViewDescriptor) => ({ texture: record, descriptor: viewDescriptor }),
        destroy: () => {
          record.destroyed = true;
        },
      };
      textures.push(record);
      return record;
    },
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      pipelines.push(descriptor);
      const pipeline = { label: descriptor.label } as unknown as GPURenderPipeline;
      pipelineRecords.set(pipeline, descriptor);
      return pipeline;
    },
    createCommandEncoder: (options?: GPUCommandEncoderDescriptor) => {
      const label = options?.label;
      return {
        beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
          const record: PassRecord = { descriptor, draws: [] };
          passes.push(record);
          let currentPipeline: GPURenderPipelineDescriptor | null = null;
          const currentBindGroups = new Map<number, GPUBindGroupDescriptor>();
          const currentVertexBuffers = new Map<number, GPUBuffer>();
          const pass = {
            setBindGroup: (slot: number, group: { descriptor: GPUBindGroupDescriptor }) => {
              currentBindGroups.set(slot, group.descriptor);
            },
            setPipeline: (pipeline: GPURenderPipeline) => {
              currentPipeline = pipelineRecords.get(pipeline) ?? null;
            },
            setVertexBuffer: (slot: number, buffer: GPUBuffer) => {
              currentVertexBuffers.set(slot, buffer);
            },
            setIndexBuffer: () => undefined,
            draw: (vertexCount: number, instanceCount = 1) => {
              record.draws.push({
                kind: 'draw',
                pipeline: currentPipeline,
                bindGroups: new Map(currentBindGroups),
                vertexBuffers: new Map(currentVertexBuffers),
                vertexCount,
                indexCount: 0,
                instanceCount,
              });
            },
            drawIndexed: (indexCount: number, instanceCount = 1) => {
              record.draws.push({
                kind: 'drawIndexed',
                pipeline: currentPipeline,
                bindGroups: new Map(currentBindGroups),
                vertexBuffers: new Map(currentVertexBuffers),
                vertexCount: 0,
                indexCount,
                instanceCount,
              });
            },
            end: () => undefined,
          } as unknown as GPURenderPassEncoder;
          return pass;
        },
        finish: () => ({ label }) as unknown as GPUCommandBuffer,
      };
    },
  };

  return {
    device: device as unknown as GPUDevice,
    canvasView,
    canvasViewCalls: 0,
    pipelines,
    shaderModules,
    passes,
    textures,
    buffers,
    submits,
    textureByLabel: (label) => textures.filter((texture) => texture.label === label).at(-1),
    texturesByLabel: (label) => textures.filter((texture) => texture.label === label),
    bufferByLabel: (label) => buffers.find((buffer) => buffer.label === label),
    lastWriteFloats: (label) => {
      for (let i = buffers.length - 1; i >= 0; i -= 1) {
        const record = buffers[i];
        if (record.label !== label || record.writes.length === 0) continue;
        const bytes = record.writes[record.writes.length - 1];
        const copy = new Uint8Array(bytes);
        return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
      }
      return null;
    },
  };
}

function createFakeEngine(gpu: FakeDevice): Engine {
  return {
    device: gpu.device,
    format: 'bgra8unorm',
    canvas: { width: 320, height: 240 },
    getCurrentTextureView: () => {
      gpu.canvasViewCalls += 1;
      return gpu.canvasView as unknown as GPUTextureView;
    },
    getClearColor: () => ({ r: 0, g: 0, b: 0, a: 1 }),
  } as unknown as Engine;
}

function createScene(device: GPUDevice): Scene {
  const scene = new Scene();
  scene.add(new AmbientLight());
  const geometry = new Geometry(device, {
    label: 'quad',
    vertices: new Float32Array(11 * 3),
    indices: new Uint16Array([0, 1, 2]),
  });
  const mesh = new Mesh(geometry, new LambertMaterial());
  mesh.position.set(0, 0, -3);
  scene.add(mesh);
  return scene;
}

function viewLabel(view: unknown): string | undefined {
  const fakeView = view as FakeView | undefined;
  return fakeView?.texture?.label ?? fakeView?.descriptor?.label;
}

function expectVec(actual: Float32Array | null, expected: number[]): void {
  expect(actual).not.toBeNull();
  expect(actual!).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    expect(actual![i]).toBeCloseTo(expected[i], 5);
  }
}


function entryBufferLabel(draw: DrawRecord, binding: number): string | undefined {
  const group = draw.bindGroups.get(0);
  const entry = group?.entries.find((candidate) => candidate.binding === binding);
  const resource = entry?.resource as { buffer?: { label?: string } } | undefined;
  return resource?.buffer?.label;
}

function fragmentTargetFormat(pipeline: GPURenderPipelineDescriptor | null): string | undefined {
  const targets = pipeline?.fragment?.targets;
  return targets && targets.length > 0 ? String(targets[0]!.format) : undefined;
}

function entryLabel(draw: DrawRecord, binding: number): string | undefined {
  const group = draw.bindGroups.get(0);
  const entry = group?.entries.find((candidate) => candidate.binding === binding);
  const resource = entry?.resource as { buffer?: GPUBuffer } | GPUTextureView | undefined;
  if (!resource) return undefined;
  if ('texture' in (resource as FakeView)) return viewLabel(resource);
  const fakeBuffer = resource as { label?: string; buffer?: { label?: string } };
  return fakeBuffer.buffer?.label ?? fakeBuffer.label;
}

beforeAll(() => ensureWebGpuGlobals());

describe('Post-processing chain', () => {
  it('leaves rendering untouched unless postProcessing options are provided', () => {
    const gpu = createFakeDevice();
    const engine = createFakeEngine(gpu);
    const renderer = new Renderer(engine);
    expect(renderer.postProcessing).toBeNull();

    renderer.render(createScene(gpu.device), new PerspectiveCamera());
    expect(gpu.passes).toHaveLength(1);
    expect(gpu.passes[0].descriptor.label).toBe('wgsl-engine:frame-pass');
    expect(gpu.textureByLabel('wgsl-engine:hdr-target:color')).toBeUndefined();
    expect(gpu.submits).toEqual(['wgsl-engine:frame']);
  });

  it('renders the scene to an HDR target, then extracts, blurs and composites bloom', () => {
    const gpu = createFakeDevice();
    const engine = createFakeEngine(gpu);
    const renderer = new Renderer(engine, { postProcessing: {} });
    const post = renderer.postProcessing!;
    expect(post.enabled).toBe(true);
    expect(post.bloom).toBe(true);
    expect(post.bloomThreshold).toBe(0.8);
    expect(post.bloomIntensity).toBe(0.6);
    expect(post.bloomIterations).toBe(2);
    expect(post.exposure).toBe(1);
    expect(post.tonemap).toBe('aces');
    expect(post.gamma).toBe(true);
    expect(post.fxaa).toBe(true);
    expect(post.vignette).toBe(0);
    expect(post.grain).toBe(0);
    expect(post.contrast).toBe(1);
    expect(post.saturation).toBe(1);
    expect(post.tint).toEqual([1, 1, 1]);
    expect(post.time).toBe(0);

    renderer.render(createScene(gpu.device), new PerspectiveCamera());

    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-extract',
      'wgsl-engine:post-blur-h',
      'wgsl-engine:post-blur-v',
      'wgsl-engine:post-blur-h',
      'wgsl-engine:post-blur-v',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-fxaa',
    ]);
    expect(gpu.submits).toEqual(['wgsl-engine:frame', 'wgsl-engine:post']);

    const hdrColor = gpu.textureByLabel('wgsl-engine:hdr-target:color')!;
    const hdrDepth = gpu.textureByLabel('wgsl-engine:hdr-target:depth')!;
    expect(hdrColor.size).toEqual([320, 240]);
    expect(hdrColor.format).toBe('rgba16float');
    expect(hdrColor.usage).toBe(GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC);
    expect(hdrDepth.size).toEqual([320, 240]);
    expect(hdrDepth.format).toBe('depth24plus-stencil8');

    const bloomA = gpu.textureByLabel('wgsl-engine:bloom-a')!;
    const bloomB = gpu.textureByLabel('wgsl-engine:bloom-b')!;
    for (const bloom of [bloomA, bloomB]) {
      expect(bloom.size).toEqual([160, 120]);
      expect(bloom.format).toBe('rgba16float');
      expect(bloom.usage).toBe(GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    }

    const chainA = gpu.textureByLabel('wgsl-engine:post-chain-a')!;
    const chainB = gpu.textureByLabel('wgsl-engine:post-chain-b')!;
    for (const chain of [chainA, chainB]) {
      expect(chain.size).toEqual([320, 240]);
      expect(chain.format).toBe('rgba16float');
      expect(chain.usage).toBe(GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    }

    const [scenePass, extractPass, blurH1, blurV1, blurH2, blurV2, compositePass, fxaaPass] = gpu.passes as [
      PassRecord,
      PassRecord,
      PassRecord,
      PassRecord,
      PassRecord,
      PassRecord,
      PassRecord,
      PassRecord,
    ];
    const sceneDraw = scenePass.draws[0]!;
    expect(viewLabel(scenePass.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:hdr-target:color');
    expect(viewLabel(scenePass.descriptor.depthStencilAttachment!.view)).toBe('wgsl-engine:hdr-target:depth');
    expect(fragmentTargetFormat(sceneDraw.pipeline)).toBe('rgba16float');

    expect(viewLabel(extractPass.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:bloom-a');
    expect(extractPass.draws).toHaveLength(1);
    const extractDraw = extractPass.draws[0]!;
    expect(extractDraw.kind).toBe('draw');
    expect(extractDraw.vertexCount).toBe(3);
    expect(extractDraw.pipeline!.label).toBe('wgsl-engine:post-extract');
    expect(extractDraw.pipeline!.primitive!.cullMode).toBe('none');
    expect(fragmentTargetFormat(extractDraw.pipeline)).toBe('rgba16float');
    expect(extractDraw.pipeline!.vertex!.buffers ?? []).toHaveLength(0);
    expect(entryLabel(extractDraw, 0)).toBe('wgsl-engine:hdr-target:color');
    expect(entryLabel(extractDraw, 2)).toBe('wgsl-engine:post-extract-uniforms');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-extract-uniforms'), [0.8, 0, 0, 0]);

    expect(viewLabel(blurH1.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:bloom-b');
    expect(entryLabel(blurH1.draws[0]!, 0)).toBe('wgsl-engine:bloom-a');
    expect(entryLabel(blurH1.draws[0]!, 2)).toBe('wgsl-engine:post-blur-h-uniforms');
    expect(blurH1.draws[0]!.pipeline!.label).toBe('wgsl-engine:post-blur');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-blur-h-uniforms'), [1 / 160, 0, 0, 0]);

    expect(viewLabel(blurV1.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:bloom-a');
    expect(entryLabel(blurV1.draws[0]!, 0)).toBe('wgsl-engine:bloom-b');
    expect(entryLabel(blurV1.draws[0]!, 2)).toBe('wgsl-engine:post-blur-v-uniforms');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-blur-v-uniforms'), [0, 1 / 120, 0, 0]);

    expect(viewLabel(blurH2.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:bloom-b');
    expect(viewLabel(blurV2.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:bloom-a');
    expect(blurH2.draws[0]!.pipeline).toBe(blurH1.draws[0]!.pipeline);
    expect(blurV2.draws[0]!.pipeline).toBe(blurH1.draws[0]!.pipeline);

    expect(viewLabel(compositePass.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:post-chain-a');
    const compositeDraw = compositePass.draws[0]!;
    expect(compositeDraw.pipeline!.label).toBe('wgsl-engine:post-composite:rgba16float');
    expect(fragmentTargetFormat(compositeDraw.pipeline)).toBe('rgba16float');
    expect(entryLabel(compositeDraw, 0)).toBe('wgsl-engine:hdr-target:color');
    expect(entryLabel(compositeDraw, 1)).toBe('wgsl-engine:bloom-a');
    expect(entryLabel(compositeDraw, 3)).toBe('wgsl-engine:post-composite-uniforms');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-composite-uniforms'), [
      1, 0.6, 2, 1,
      1, 1, 0, 0,
      1, 1, 1, 0,
      320, 240, 320 / 240, 0,
    ]);

    expect(fxaaPass.descriptor.colorAttachments[0]!.view).toBe(gpu.canvasView as unknown as GPUTextureView);
    const fxaaDraw = fxaaPass.draws[0]!;
    expect(fxaaDraw.kind).toBe('draw');
    expect(fxaaDraw.vertexCount).toBe(3);
    expect(fxaaDraw.pipeline!.label).toBe('wgsl-engine:post-fxaa:bgra8unorm');
    expect(fragmentTargetFormat(fxaaDraw.pipeline)).toBe('bgra8unorm');
    expect(entryLabel(fxaaDraw, 0)).toBe('wgsl-engine:post-chain-a');
    expect(entryLabel(fxaaDraw, 2)).toBe('wgsl-engine:post-fxaa-uniforms');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-fxaa-uniforms'), [1 / 320, 1 / 240, 0, 0]);

    const postPipelines = gpu.pipelines.filter((pipeline) => pipeline.label?.startsWith('wgsl-engine:post'));
    expect(postPipelines.map((pipeline) => pipeline.label).sort()).toEqual([
      'wgsl-engine:post-blur',
      'wgsl-engine:post-composite:rgba16float',
      'wgsl-engine:post-extract',
      'wgsl-engine:post-fxaa:bgra8unorm',
    ]);
    const postModuleLabels = gpu.shaderModules
      .map((module) => module.descriptor.label)
      .filter((label) => label?.startsWith('wgsl-engine:post'))
      .sort();
    expect(postModuleLabels).toEqual([
      'wgsl-engine:post-blur',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-extract',
      'wgsl-engine:post-fxaa',
    ]);
  });

  it('honors options and runtime changes (bloom toggle, tonemap, gamma, iteration clamping)', () => {
    const gpu = createFakeDevice();
    const engine = createFakeEngine(gpu);
    const renderer = new Renderer(engine, {
      postProcessing: {
        bloom: false,
        bloomThreshold: 1.2,
        bloomIntensity: 0.9,
        bloomIterations: 1,
        exposure: 1.5,
        tonemap: 'reinhard',
        gamma: false,
        fxaa: false,
      },
    });
    const post = renderer.postProcessing!;
    const scene = createScene(gpu.device);
    const camera = new PerspectiveCamera();

    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
    ]);
    expect(gpu.textureByLabel('wgsl-engine:post-chain-a')).toBeUndefined();
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-extract-uniforms'), [1.2, 0, 0, 0]);
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-composite-uniforms'), [
      1.5, 0, 1, 0,
      1, 1, 0, 0,
      1, 1, 1, 0,
      320, 240, 320 / 240, 0,
    ]);

    post.bloom = true;
    post.tonemap = 'aces';
    post.gamma = true;
    post.bloomIterations = 3;
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-extract',
      'wgsl-engine:post-blur-h',
      'wgsl-engine:post-blur-v',
      'wgsl-engine:post-blur-h',
      'wgsl-engine:post-blur-v',
      'wgsl-engine:post-blur-h',
      'wgsl-engine:post-blur-v',
      'wgsl-engine:post-composite',
    ]);
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-composite-uniforms'), [
      1.5, 0.9, 2, 1,
      1, 1, 0, 0,
      1, 1, 1, 0,
      320, 240, 320 / 240, 0,
    ]);
    const postPipelines = gpu.pipelines.filter((pipeline) => pipeline.label?.startsWith('wgsl-engine:post'));
    expect(postPipelines).toHaveLength(3);

    post.bloomIterations = 10;
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    // frame + extract + 4 iterations * 2 blur passes + composite
    expect(gpu.passes).toHaveLength(1 + 1 + 8 + 1);
    expect(gpu.pipelines.filter((pipeline) => pipeline.label?.startsWith('wgsl-engine:post'))).toHaveLength(3);

    post.bloomIterations = 0;
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes).toHaveLength(1 + 1 + 2 + 1);

    post.tonemap = 'none';
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.lastWriteFloats('wgsl-engine:post-composite-uniforms')![2]).toBe(0);

    post.enabled = false;
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual(['wgsl-engine:frame-pass']);
    expect(gpu.passes[0]!.descriptor.colorAttachments[0]!.view).toBe(gpu.canvasView as unknown as GPUTextureView);
    expect(fragmentTargetFormat(gpu.passes[0]!.draws[0]!!.pipeline)).toBe('bgra8unorm');
  });

  it('renders into offscreen targets, resizes internal buffers and caches composite pipelines per format', () => {
    const gpu = createFakeDevice();
    const engine = createFakeEngine(gpu);
    const renderer = new Renderer(engine, { postProcessing: { fxaa: false } });
    const scene = createScene(gpu.device);
    const camera = new PerspectiveCamera();

    const targetA = new RenderTarget(gpu.device, { width: 640, height: 480 });
    renderer.render(scene, camera, targetA);
    expect(gpu.textureByLabel('wgsl-engine:post-chain-a')).toBeUndefined();
    expect(gpu.textureByLabel('wgsl-engine:hdr-target:color')!.size).toEqual([640, 480]);
    expect(gpu.textureByLabel('wgsl-engine:bloom-a')!.size).toEqual([320, 240]);
    expect(viewLabel(gpu.passes[0]!.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:hdr-target:color');
    const compositeA = gpu.passes[gpu.passes.length - 1]!;
    expect(compositeA.descriptor.colorAttachments[0]!.view).toBe(targetA.view as unknown as GPUTextureView);
    expect(compositeA.draws[0]!.pipeline!.label).toBe('wgsl-engine:post-composite:rgba8unorm');
    expect(fragmentTargetFormat(compositeA.draws[0]!.pipeline)).toBe('rgba8unorm');

    const textureCountAfterA = gpu.textures.length;
    const pipelineCountAfterA = gpu.pipelines.length;
    gpu.passes.length = 0;
    renderer.render(scene, camera, targetA);
    expect(gpu.textures).toHaveLength(textureCountAfterA);
    expect(gpu.pipelines).toHaveLength(pipelineCountAfterA);

    const oldHdrColor = gpu.textureByLabel('wgsl-engine:hdr-target:color')!;
    const oldHdrDepth = gpu.textureByLabel('wgsl-engine:hdr-target:depth')!;
    const oldBloomA = gpu.textureByLabel('wgsl-engine:bloom-a')!;
    const oldBloomB = gpu.textureByLabel('wgsl-engine:bloom-b')!;
    const targetB = new RenderTarget(gpu.device, { width: 800, height: 300, format: 'bgra8unorm' });
    gpu.passes.length = 0;
    renderer.render(scene, camera, targetB);
    expect(oldHdrColor.destroyed).toBe(true);
    expect(oldHdrDepth.destroyed).toBe(true);
    expect(oldBloomA.destroyed).toBe(true);
    expect(oldBloomB.destroyed).toBe(true);
    expect(gpu.texturesByLabel('wgsl-engine:hdr-target:color').filter((texture) => !texture.destroyed)[0]!.size).toEqual([800, 300]);
    expect(gpu.texturesByLabel('wgsl-engine:bloom-a').filter((texture) => !texture.destroyed)[0]!.size).toEqual([400, 150]);
    const compositeB = gpu.passes[gpu.passes.length - 1]!;
    expect(compositeB.descriptor.colorAttachments[0]!.view).toBe(targetB.view as unknown as GPUTextureView);
    expect(compositeB.draws[0]!.pipeline!.label).toBe('wgsl-engine:post-composite:bgra8unorm');
    const compositePipelines = gpu.pipelines.filter((pipeline) => pipeline.label?.startsWith('wgsl-engine:post-composite'));
    expect(compositePipelines.map((pipeline) => pipeline.label).sort()).toEqual([
      'wgsl-engine:post-composite:bgra8unorm',
      'wgsl-engine:post-composite:rgba8unorm',
    ]);

    const textureCountAfterB = gpu.textures.length;
    const pipelineCountAfterB = gpu.pipelines.length;
    gpu.passes.length = 0;
    renderer.render(scene, camera, targetB);
    expect(gpu.textures).toHaveLength(textureCountAfterB);
    expect(gpu.pipelines).toHaveLength(pipelineCountAfterB);
  });

  it('destroys post-processing GPU resources with the renderer', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu), { postProcessing: {} });
    const post = renderer.postProcessing!;
    post.addCustomPass({ name: 'grade-extra', wgsl: '@fragment fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32> { return textureSample(sourceTexture, postSampler, input.uv); }' });
    renderer.render(createScene(gpu.device), new PerspectiveCamera());

    const hdrColor = gpu.textureByLabel('wgsl-engine:hdr-target:color')!;
    const hdrDepth = gpu.textureByLabel('wgsl-engine:hdr-target:depth')!;
    const bloomA = gpu.textureByLabel('wgsl-engine:bloom-a')!;
    const bloomB = gpu.textureByLabel('wgsl-engine:bloom-b')!;
    const chainA = gpu.textureByLabel('wgsl-engine:post-chain-a')!;
    const chainB = gpu.textureByLabel('wgsl-engine:post-chain-b')!;
    const uniformLabels = [
      'wgsl-engine:post-extract-uniforms',
      'wgsl-engine:post-blur-h-uniforms',
      'wgsl-engine:post-blur-v-uniforms',
      'wgsl-engine:post-composite-uniforms',
      'wgsl-engine:post-fxaa-uniforms',
      'wgsl-engine:post-custom-uniforms:grade-extra',
    ];
    const uniforms = uniformLabels.map((label) => gpu.bufferByLabel(label)!);
    expect(uniforms.every((buffer) => buffer !== undefined && !buffer.destroyed)).toBe(true);
    expect(gpu.bufferByLabel('wgsl-engine:post-composite-uniforms')!.descriptor.size).toBe(64);
    expect(gpu.bufferByLabel('wgsl-engine:post-extract-uniforms')!.descriptor.size).toBe(16);
    expect(gpu.bufferByLabel('wgsl-engine:post-custom-uniforms:grade-extra')!.descriptor.size).toBe(64);

    renderer.destroy();
    expect(hdrColor.destroyed).toBe(true);
    expect(hdrDepth.destroyed).toBe(true);
    expect(bloomA.destroyed).toBe(true);
    expect(bloomB.destroyed).toBe(true);
    expect(chainA.destroyed).toBe(true);
    expect(chainB.destroyed).toBe(true);
    expect(uniforms.every((buffer) => buffer.destroyed)).toBe(true);
    expect(post.customPasses).toHaveLength(0);
  });

  it('packs color grading options, vignette, grain, tint and time and clamps invalid values', () => {
    const gpu = createFakeDevice();
    const engine = createFakeEngine(gpu);
    const renderer = new Renderer(engine, {
      postProcessing: {
        bloom: false,
        fxaa: false,
        vignette: 0.45,
        grain: 0.25,
        contrast: 1.2,
        saturation: 0.8,
        tint: [1, 0.9, 0.8],
      },
    });
    const post = renderer.postProcessing!;
    const scene = createScene(gpu.device);
    const camera = new PerspectiveCamera();
    post.time = 2.5;
    renderer.render(scene, camera);
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-composite-uniforms'), [
      1, 0, 2, 1,
      1.2, 0.8, 0.45, 0.25,
      1, 0.9, 0.8, 2.5,
      320, 240, 320 / 240, 0,
    ]);

    post.vignette = 5;
    post.grain = -2;
    post.contrast = -1;
    post.saturation = -3;
    post.tint = [Number.NaN, 2, Number.POSITIVE_INFINITY];
    post.time = Number.NaN;
    post.exposure = Number.NaN;
    post.bloomIntensity = Number.NaN;
    post.bloom = true;
    renderer.render(scene, camera);
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-composite-uniforms'), [
      1, 0, 2, 1,
      0, 0, 1, 0,
      1, 2, 1, 0,
      320, 240, 320 / 240, 0,
    ]);

    post.vignette = Number.NaN;
    post.grain = Number.NaN;
    post.contrast = Number.NaN;
    post.saturation = Number.NaN;
    renderer.render(scene, camera);
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-composite-uniforms'), [
      1, 0, 2, 1,
      1, 1, 0, 0,
      1, 2, 1, 0,
      320, 240, 320 / 240, 0,
    ]);
  });

  it('toggles FXAA at runtime and keeps the direct composite path when it is off', () => {
    const gpu = createFakeDevice();
    const engine = createFakeEngine(gpu);
    const renderer = new Renderer(engine, { postProcessing: { bloom: false } });
    const post = renderer.postProcessing!;
    const scene = createScene(gpu.device);
    const camera = new PerspectiveCamera();

    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-fxaa',
    ]);
    expect(viewLabel(gpu.passes[1]!.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:post-chain-a');
    expect(gpu.passes[2]!.descriptor.colorAttachments[0]!.view).toBe(gpu.canvasView as unknown as GPUTextureView);

    post.fxaa = false;
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
    ]);
    expect(gpu.passes[1]!.descriptor.colorAttachments[0]!.view).toBe(gpu.canvasView as unknown as GPUTextureView);
    expect(gpu.passes[1]!.draws[0]!.pipeline!.label).toBe('wgsl-engine:post-composite:bgra8unorm');

    post.fxaa = true;
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-fxaa',
    ]);
  });

  it('requires prepare() before render() when FXAA or custom passes are active', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu), { postProcessing: {} });
    const post = renderer.postProcessing!;
    expect(() => post.render(gpu.canvasView as unknown as GPUTextureView, 'bgra8unorm')).toThrow(
      'PostProcessing.prepare() must be called before render() when FXAA or custom passes are active.',
    );
  });

  it('validates custom post passes', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu), { postProcessing: {} });
    const post = renderer.postProcessing!;
    expect(() => post.addCustomPass({ wgsl: '' })).toThrow(
      '[wgsl-engine] Custom post pass WGSL must be a non-empty string.',
    );
    expect(() => post.addCustomPass({ wgsl: '   \n ' })).toThrow(
      '[wgsl-engine] Custom post pass WGSL must be a non-empty string.',
    );
    expect(() => post.addCustomPass({ wgsl: 'fn fs_post() {}', params: new Array(17).fill(0) })).toThrow(
      '[wgsl-engine] Custom post pass accepts at most 16 params, got 17.',
    );
    expect(() => post.addCustomPass({ wgsl: 'fn fs_post() {}', params: [1, Number.NaN] })).toThrow(
      '[wgsl-engine] Custom post pass params must be finite numbers.',
    );
    expect(() => post.addCustomPass({ wgsl: 'fn fs_post() {}', params: [Number.POSITIVE_INFINITY] })).toThrow(
      '[wgsl-engine] Custom post pass params must be finite numbers.',
    );
    expect(post.customPasses).toHaveLength(0);
  });

  it('runs custom post passes before FXAA, ping-pongs chain targets, updates params and caches pipelines', () => {
    const gpu = createFakeDevice();
    const engine = createFakeEngine(gpu);
    const renderer = new Renderer(engine, { postProcessing: { bloom: false } });
    const post = renderer.postProcessing!;
    const scene = createScene(gpu.device);
    const camera = new PerspectiveCamera();

    const first: CustomPostPass = {
      name: 'sharpen',
      wgsl: `
@fragment
fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32> {
  let center = textureSample(sourceTexture, postSampler, input.uv).rgb;
  let amount = params.values[0].x;
  return vec4<f32>(center * amount, 1.0);
}
`,
      params: [0.5, 1, 2, 3, 4],
    };
    const second: CustomPostPass = {
      wgsl: `
@fragment
fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32> {
  return textureSample(sourceTexture, postSampler, input.uv);
}
`,
    };
    post.addCustomPass(first);
    post.addCustomPass(second);
    expect(post.customPasses).toEqual([first, second]);

    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-custom:sharpen',
      'wgsl-engine:post-custom:custom-2',
      'wgsl-engine:post-fxaa',
    ]);
    const [, compositePass, sharpenPass, secondPass, fxaaPass] = gpu.passes;
    expect(viewLabel(compositePass!.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:post-chain-a');
    expect(compositePass!.draws[0]!.pipeline!.label).toBe('wgsl-engine:post-composite:rgba16float');

    expect(viewLabel(sharpenPass!.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:post-chain-b');
    const sharpenDraw = sharpenPass!.draws[0]!;
    expect(sharpenDraw.pipeline!.label).toBe('wgsl-engine:post-custom:sharpen:rgba16float');
    expect(fragmentTargetFormat(sharpenDraw.pipeline)).toBe('rgba16float');
    expect(entryLabel(sharpenDraw, 0)).toBe('wgsl-engine:post-chain-a');
    expect(entryLabel(sharpenDraw, 1)).toBeUndefined();
    expect(entryBufferLabel(sharpenDraw, 2)).toBe('wgsl-engine:post-custom-uniforms:sharpen');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-custom-uniforms:sharpen'), [
      0.5, 1, 2, 3,
      4, 0, 0, 0,
      0, 0, 0, 0,
      0, 0, 0, 0,
    ]);

    expect(viewLabel(secondPass!.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:post-chain-a');
    const secondDraw = secondPass!.draws[0]!;
    expect(secondDraw.pipeline!.label).toBe('wgsl-engine:post-custom:custom-2:rgba16float');
    expect(entryLabel(secondDraw, 0)).toBe('wgsl-engine:post-chain-b');
    expect(entryBufferLabel(secondDraw, 2)).toBe('wgsl-engine:post-custom-uniforms:custom-2');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-custom-uniforms:custom-2'), new Array(16).fill(0));

    expect(fxaaPass!.descriptor.colorAttachments[0]!.view).toBe(gpu.canvasView as unknown as GPUTextureView);
    const fxaaDraw = fxaaPass!.draws[0]!;
    expect(fxaaDraw.pipeline!.label).toBe('wgsl-engine:post-fxaa:bgra8unorm');
    expect(entryLabel(fxaaDraw, 0)).toBe('wgsl-engine:post-chain-a');
    expect(entryLabel(fxaaDraw, 2)).toBe('wgsl-engine:post-fxaa-uniforms');

    const sharpenModule = gpu.shaderModules.find(
      (module) => module.descriptor.label === 'wgsl-engine:post-custom:sharpen',
    );
    expect(sharpenModule).toBeDefined();
    expect(sharpenModule!.descriptor.code).toContain('fn vs_fullscreen');
    expect(sharpenModule!.descriptor.code).toContain('struct CustomPostParams');
    expect(sharpenModule!.descriptor.code).toContain('fn fs_post');
    expect(sharpenModule!.descriptor.code).toContain('params.values[0].x');
    expect(
      gpu.shaderModules.some((module) => module.descriptor.label === 'wgsl-engine:post-custom:custom-2'),
    ).toBe(true);

    const textureCount = gpu.textures.length;
    const pipelineCount = gpu.pipelines.length;
    const moduleCount = gpu.shaderModules.length;

    // Params are re-read every prepare, and non-finite values are sanitized to 0.
    first.params = [0.25, Number.NaN];
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.textures).toHaveLength(textureCount);
    expect(gpu.pipelines).toHaveLength(pipelineCount);
    expect(gpu.shaderModules).toHaveLength(moduleCount);
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-custom-uniforms:sharpen')!.slice(0, 2), [0.25, 0]);

    // Turning FXAA off makes the last custom pass write the destination directly.
    post.fxaa = false;
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-custom:sharpen',
      'wgsl-engine:post-custom:custom-2',
    ]);
    expect(viewLabel(gpu.passes[2]!.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:post-chain-b');
    const finalDraw = gpu.passes[3]!.draws[0]!;
    expect(gpu.passes[3]!.descriptor.colorAttachments[0]!.view).toBe(gpu.canvasView as unknown as GPUTextureView);
    expect(finalDraw.pipeline!.label).toBe('wgsl-engine:post-custom:custom-2:bgra8unorm');
    expect(fragmentTargetFormat(finalDraw.pipeline)).toBe('bgra8unorm');
    expect(entryLabel(finalDraw, 0)).toBe('wgsl-engine:post-chain-b');
    expect(gpu.pipelines.filter((pipeline) => pipeline.label === 'wgsl-engine:post-custom:custom-2:bgra8unorm')).toHaveLength(1);

    // Removing a pass destroys its uniform buffer and shortens the chain.
    expect(post.removeCustomPass({ wgsl: 'x' })).toBe(false);
    expect(post.removeCustomPass(first)).toBe(true);
    expect(gpu.bufferByLabel('wgsl-engine:post-custom-uniforms:sharpen')!.destroyed).toBe(true);
    expect(post.customPasses).toEqual([second]);
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-custom:custom-2',
    ]);
    const singleDraw = gpu.passes[2]!.draws[0]!;
    expect(gpu.passes[2]!.descriptor.colorAttachments[0]!.view).toBe(gpu.canvasView as unknown as GPUTextureView);
    expect(singleDraw.pipeline!.label).toBe('wgsl-engine:post-custom:custom-2:bgra8unorm');
    expect(entryLabel(singleDraw, 0)).toBe('wgsl-engine:post-chain-a');

    // Clearing custom passes returns to the direct composite path when FXAA is off.
    post.clearCustomPasses();
    expect(gpu.bufferByLabel('wgsl-engine:post-custom-uniforms:custom-2')!.destroyed).toBe(true);
    expect(post.customPasses).toHaveLength(0);
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
    ]);
    expect(gpu.passes[1]!.draws[0]!.pipeline!.label).toBe('wgsl-engine:post-composite:bgra8unorm');

    post.fxaa = true;
    gpu.passes.length = 0;
    renderer.render(scene, camera);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-fxaa',
    ]);
  });

  it('runs FXAA and custom passes into offscreen targets with per-format pipelines and resized chain targets', () => {
    const gpu = createFakeDevice();
    const engine = createFakeEngine(gpu);
    const renderer = new Renderer(engine, { postProcessing: { bloom: false } });
    const post = renderer.postProcessing!;
    const extra: CustomPostPass = {
      name: 'extra',
      wgsl: `
@fragment
fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32> {
  return textureSample(sourceTexture, postSampler, input.uv);
}
`,
    };
    post.addCustomPass(extra);
    const scene = createScene(gpu.device);
    const camera = new PerspectiveCamera();

    const targetA = new RenderTarget(gpu.device, { width: 640, height: 480 });
    renderer.render(scene, camera, targetA);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-custom:extra',
      'wgsl-engine:post-fxaa',
    ]);
    expect(gpu.textureByLabel('wgsl-engine:post-chain-a')!.size).toEqual([640, 480]);
    expect(gpu.textureByLabel('wgsl-engine:post-chain-b')!.size).toEqual([640, 480]);
    const extraDraw = gpu.passes[2]!.draws[0]!;
    expect(viewLabel(gpu.passes[2]!.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:post-chain-b');
    expect(extraDraw.pipeline!.label).toBe('wgsl-engine:post-custom:extra:rgba16float');
    const fxaaA = gpu.passes[3]!;
    expect(fxaaA.descriptor.colorAttachments[0]!.view).toBe(targetA.view as unknown as GPUTextureView);
    expect(fxaaA.draws[0]!.pipeline!.label).toBe('wgsl-engine:post-fxaa:rgba8unorm');
    expect(fragmentTargetFormat(fxaaA.draws[0]!.pipeline)).toBe('rgba8unorm');
    expect(entryLabel(fxaaA.draws[0]!, 0)).toBe('wgsl-engine:post-chain-b');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-fxaa-uniforms'), [1 / 640, 1 / 480, 0, 0]);

    const textureCount = gpu.textures.length;
    const pipelineCount = gpu.pipelines.length;
    gpu.passes.length = 0;
    renderer.render(scene, camera, targetA);
    expect(gpu.textures).toHaveLength(textureCount);
    expect(gpu.pipelines).toHaveLength(pipelineCount);
    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:frame-pass',
      'wgsl-engine:post-composite',
      'wgsl-engine:post-custom:extra',
      'wgsl-engine:post-fxaa',
    ]);

    const oldChainA = gpu.textureByLabel('wgsl-engine:post-chain-a')!;
    const oldChainB = gpu.textureByLabel('wgsl-engine:post-chain-b')!;
    const targetB = new RenderTarget(gpu.device, { width: 800, height: 300, format: 'bgra8unorm' });
    gpu.passes.length = 0;
    renderer.render(scene, camera, targetB);
    expect(oldChainA.destroyed).toBe(true);
    expect(oldChainB.destroyed).toBe(true);
    expect(gpu.texturesByLabel('wgsl-engine:post-chain-a').filter((texture) => !texture.destroyed)[0]!.size).toEqual([
      800, 300,
    ]);
    const fxaaB = gpu.passes[gpu.passes.length - 1]!;
    expect(fxaaB.descriptor.colorAttachments[0]!.view).toBe(targetB.view as unknown as GPUTextureView);
    expect(fxaaB.draws[0]!.pipeline!.label).toBe('wgsl-engine:post-fxaa:bgra8unorm');
    expect(fragmentTargetFormat(fxaaB.draws[0]!.pipeline)).toBe('bgra8unorm');
    expectVec(gpu.lastWriteFloats('wgsl-engine:post-fxaa-uniforms'), [1 / 800, 1 / 300, 0, 0]);
    expect(
      gpu.pipelines
        .filter((pipeline) => pipeline.label?.startsWith('wgsl-engine:post-composite'))
        .map((pipeline) => pipeline.label),
    ).toEqual(['wgsl-engine:post-composite:rgba16float']);
    expect(
      gpu.pipelines
        .filter((pipeline) => pipeline.label?.startsWith('wgsl-engine:post-fxaa'))
        .map((pipeline) => pipeline.label)
        .sort(),
    ).toEqual(['wgsl-engine:post-fxaa:bgra8unorm', 'wgsl-engine:post-fxaa:rgba8unorm']);

    const extraAfterResize = gpu.passes[2]!.draws[0]!;
    expect(entryLabel(extraAfterResize, 0)).toBe('wgsl-engine:post-chain-a');
    expect(viewLabel(gpu.passes[2]!.descriptor.colorAttachments[0]!.view)).toBe('wgsl-engine:post-chain-b');
  });
});

describe('Post-processing shaders', () => {
  it('uses a vertex-index fullscreen triangle with top-left UVs', () => {
    expect(FULLSCREEN_VERTEX_WGSL).toContain('@builtin(vertex_index)');
    expect(FULLSCREEN_VERTEX_WGSL).toContain('array<vec2<f32>, 3>');
    expect(FULLSCREEN_VERTEX_WGSL).toContain('clip.x * 0.5 + 0.5');
    expect(FULLSCREEN_VERTEX_WGSL).toContain('0.5 - clip.y * 0.5');
  });

  it('contains the bright-pass, gaussian blur and tonemap composite stages', () => {
    expect(assembleFullscreenFragmentShader(BLOOM_EXTRACT_FRAGMENT_WGSL)).toContain('fn vs_fullscreen');
    expect(assembleFullscreenFragmentShader(BLOOM_EXTRACT_FRAGMENT_WGSL)).toContain('fn fs_extract');
    expect(BLOOM_EXTRACT_FRAGMENT_WGSL).toContain('smoothstep(threshold, threshold + 0.25, brightness)');
    expect(BLUR_FRAGMENT_WGSL).toContain('let step = params.values.xy;');
    expect(BLUR_FRAGMENT_WGSL).toContain('0.2270270270');
    expect(BLUR_FRAGMENT_WGSL).toContain('input.uv + step * 1.3846153846');
    expect(BLUR_FRAGMENT_WGSL).toContain('input.uv - step * 3.2307692308');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('fn reinhardTonemap');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('fn acesTonemap');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('2.51 * x + 0.03');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('(scene + bloom * params.frame.y) * params.frame.x');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('struct CompositeParams');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('fn srgbEncodeComponent');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('0.0031308');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('1.0 / 2.4');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('fn srgbEncode');
    expect(COMPOSITE_FRAGMENT_WGSL).not.toContain('1.0 / 2.2');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('fn grainNoise');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('var graded = color * params.tint.rgb;');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('params.grade.x + vec3<f32>(0.5)');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('vec3<f32>(0.2126, 0.7152, 0.0722)');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('params.grade.y');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('smoothstep(0.35, 1.15, radial)');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('input.uv * params.viewport.xy');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('params.tint.w * 61.0');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('params.grade.w');
    expect(COMPOSITE_FRAGMENT_WGSL).toContain('clamp(graded, vec3<f32>(0.0), vec3<f32>(1.0))');
  });

  it('contains the FXAA console pass', () => {
    expect(assembleFullscreenFragmentShader(FXAA_FRAGMENT_WGSL)).toContain('fn vs_fullscreen');
    expect(FXAA_FRAGMENT_WGSL).toContain('fn fs_fxaa');
    expect(FXAA_FRAGMENT_WGSL).toContain('vec3<f32>(0.299, 0.587, 0.114)');
    expect(FXAA_FRAGMENT_WGSL).toContain('let dirReduce');
    expect(FXAA_FRAGMENT_WGSL).toContain('1.0 / 128.0');
    expect(FXAA_FRAGMENT_WGSL).toContain('vec2<f32>(-8.0), vec2<f32>(8.0)');
    expect(FXAA_FRAGMENT_WGSL).toContain('if (lumaB < lumaMin || lumaB > lumaMax)');
    expect(FXAA_FRAGMENT_WGSL).toContain('return vec4<f32>(rgbA, 1.0);');
    expect(FXAA_FRAGMENT_WGSL).toContain('return vec4<f32>(rgbB, 1.0);');
  });

  it('provides the custom pass interface and assembles user fragments after it', () => {
    expect(CUSTOM_POST_INTERFACE_WGSL).toContain('struct CustomPostParams');
    expect(CUSTOM_POST_INTERFACE_WGSL).toContain('array<vec4<f32>, 4>');
    expect(CUSTOM_POST_INTERFACE_WGSL).toContain('var sourceTexture: texture_2d<f32>');
    expect(CUSTOM_POST_INTERFACE_WGSL).toContain('var postSampler: sampler');
    expect(CUSTOM_POST_INTERFACE_WGSL).toContain('var<uniform> params: CustomPostParams');
    const userFragment = '@fragment\nfn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32> {\n  return textureSample(sourceTexture, postSampler, input.uv);\n}';
    const assembled = assembleCustomPostShader(userFragment);
    expect(assembled).toContain('fn vs_fullscreen');
    expect(assembled).toContain(userFragment);
    expect(assembled.indexOf('fn vs_fullscreen')).toBeLessThan(assembled.indexOf('struct CustomPostParams'));
    expect(assembled.indexOf('struct CustomPostParams')).toBeLessThan(assembled.indexOf('fn fs_post'));
  });
});
