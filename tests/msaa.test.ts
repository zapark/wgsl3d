import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { RenderTarget } from '../src/core/gpu/RenderTarget';
import { LambertMaterial } from '../src/core/material/materials';
import { Renderer } from '../src/core/Renderer';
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

interface FakeTexture {
  descriptor: GPUTextureDescriptor;
  view: GPUTextureView;
  destroyed: boolean;
}

interface FakePass {
  descriptor: GPURenderPassDescriptor;
}

interface FakeDevice {
  device: GPUDevice;
  textures: FakeTexture[];
  passes: FakePass[];
  pipelines: Array<{ label?: string; descriptor: GPURenderPipelineDescriptor }>;
  submissions: string[][];
}

function createFakeDevice(): FakeDevice {
  const textures: FakeTexture[] = [];
  const passes: FakePass[] = [];
  const pipelines: Array<{ label?: string; descriptor: GPURenderPipelineDescriptor }> = [];
  const submissions: string[][] = [];
  let nextId = 0;

  const device = {
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      submit: (buffers: GPUCommandBuffer[]) => {
        submissions.push(buffers.map((buffer) => (buffer as unknown as { label?: string }).label ?? ''));
      },
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor, id: `layout-${nextId++}` }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor, id: `sampler-${nextId++}` }),
    createBuffer: (descriptor: { size?: number }) => ({
      descriptor,
      getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
      unmap: () => undefined,
      destroy: () => undefined,
    }),
    createBindGroup: (descriptor: unknown) => ({ descriptor }),
    createShaderModule: (descriptor: unknown) => ({ descriptor }),
    createTexture: (descriptor: GPUTextureDescriptor) => {
      const record: FakeTexture = {
        descriptor,
        view: undefined as unknown as GPUTextureView,
        destroyed: false,
      };
      const texture = {
        gpu: record,
        createView: () => {
          const view = { texture: record, id: `view-${nextId++}` } as unknown as GPUTextureView;
          if (!record.view) record.view = view;
          return view;
        },
        destroy: () => {
          record.destroyed = true;
        },
      };
      textures.push(record);
      return texture as unknown as GPUTexture;
    },
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      pipelines.push({ label: descriptor.label, descriptor });
      return { label: descriptor.label } as unknown as GPURenderPipeline;
    },
    createCommandEncoder: (encoderDescriptor?: { label?: string }) => ({
      label: encoderDescriptor?.label,
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        passes.push({ descriptor });
        return {
          setPipeline: () => undefined,
          setBindGroup: () => undefined,
          setVertexBuffer: () => undefined,
          setIndexBuffer: () => undefined,
          drawIndexed: () => undefined,
          draw: () => undefined,
          end: () => undefined,
        };
      },
      finish: () => ({ label: encoderDescriptor?.label }) as unknown as GPUCommandBuffer,
    }),
  };

  return {
    device: device as unknown as GPUDevice,
    textures,
    passes,
    pipelines,
    submissions,
  };
}

function createFakeEngine(device: GPUDevice, canvas = { width: 320, height: 240 }) {
  const canvasView = { id: 'canvas-view' } as unknown as GPUTextureView;
  const engine = {
    device,
    format: 'bgra8unorm',
    canvas,
    getCurrentTextureView: () => canvasView,
    getClearColor: () => ({ r: 0, g: 0, b: 0, a: 1 }),
  } as unknown as Engine;
  return { engine, canvasView, canvas };
}

function createScene(device: GPUDevice): Scene {
  const geometry = new Geometry(device, {
    vertices: new Float32Array(3 * 3),
    indices: new Uint16Array([0, 1, 2]),
  });
  const scene = new Scene();
  scene.add(new Mesh(geometry, new LambertMaterial()));
  return scene;
}

function framePass(gpu: FakeDevice): FakePass {
  const pass = gpu.passes.find((entry) => entry.descriptor.label === 'wgsl-engine:frame-pass');
  if (!pass) throw new Error('frame pass was not recorded');
  return pass;
}

function msaaTextures(gpu: FakeDevice): FakeTexture[] {
  return gpu.textures.filter((texture) => texture.descriptor.label?.startsWith('wgsl-engine:msaa-') === true);
}

beforeAll(() => ensureWebGpuGlobals());

describe('Renderer MSAA', () => {
  it('rejects unsupported sample counts and defaults to 1', () => {
    const gpu = createFakeDevice();
    const { engine } = createFakeEngine(gpu.device);
    expect(() => new Renderer(engine, { msaa: 3 as never })).toThrow(
      '[wgsl-engine] Renderer msaa must be 1 or 4, got 3.',
    );
    const renderer = new Renderer(engine);
    expect(renderer.msaa).toBe(1);
    renderer.destroy();
  });

  it('renders through internal multisampled targets and resolves into the canvas view', () => {
    const gpu = createFakeDevice();
    const { engine, canvasView, canvas } = createFakeEngine(gpu.device);
    const renderer = new Renderer(engine, { frustumCulling: false, msaa: 4 });
    const scene = createScene(gpu.device);
    const camera = new PerspectiveCamera();

    renderer.render(scene, camera);

    const created = msaaTextures(gpu);
    expect(created.map((texture) => texture.descriptor.label)).toEqual([
      'wgsl-engine:msaa-color',
      'wgsl-engine:msaa-depth',
    ]);
    const [color, depth] = created;
    expect(color.descriptor).toMatchObject({
      label: 'wgsl-engine:msaa-color',
      size: [320, 240],
      format: 'bgra8unorm',
      sampleCount: 4,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    expect(depth.descriptor).toMatchObject({
      label: 'wgsl-engine:msaa-depth',
      size: [320, 240],
      format: 'depth24plus-stencil8',
      sampleCount: 4,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });

    const attachment = framePass(gpu).descriptor.colorAttachments[0] as GPURenderPassColorAttachment;
    expect(attachment.view).toBe(color.view);
    expect(attachment.resolveTarget).toBe(canvasView);
    expect(attachment.storeOp).toBe('discard');
    expect(attachment.loadOp).toBe('clear');
    const depthAttachment = framePass(gpu).descriptor.depthStencilAttachment as GPURenderPassDepthStencilAttachment;
    expect(depthAttachment!.view).toBe(depth.view);

    const pipeline = gpu.pipelines.find((entry) => entry.label?.includes('lambert'))!;
    expect(pipeline).toBeDefined();
    expect(pipeline.descriptor.multisample).toEqual({ count: 4 });
    expect(gpu.submissions).toEqual([['wgsl-engine:frame']]);

    // A second frame at the same size reuses the targets and the pipeline.
    const textureCount = gpu.textures.length;
    const pipelineCount = gpu.pipelines.length;
    renderer.render(scene, camera);
    expect(gpu.textures).toHaveLength(textureCount);
    expect(gpu.pipelines).toHaveLength(pipelineCount);
    expect(msaaTextures(gpu).some((texture) => texture.destroyed)).toBe(false);

    // Resizing recreates the targets and destroys the previous ones.
    canvas.width = 640;
    canvas.height = 480;
    renderer.render(scene, camera);
    expect(color.destroyed).toBe(true);
    expect(depth.destroyed).toBe(true);
    const recreated = msaaTextures(gpu).filter((texture) => !texture.destroyed);
    expect(recreated).toHaveLength(2);
    expect(recreated.every((texture) => (texture.descriptor.size as number[]).join('x') === '640x480')).toBe(true);

    renderer.destroy();
    expect(recreated.every((texture) => texture.destroyed)).toBe(true);
  });

  it('keeps single-sample rendering untouched when msaa is 1', () => {
    const gpu = createFakeDevice();
    const { engine, canvasView } = createFakeEngine(gpu.device);
    const renderer = new Renderer(engine, { frustumCulling: false });
    renderer.render(createScene(gpu.device), new PerspectiveCamera());

    expect(msaaTextures(gpu)).toHaveLength(0);
    const attachment = framePass(gpu).descriptor.colorAttachments[0] as GPURenderPassColorAttachment;
    expect(attachment.view).toBe(canvasView);
    expect(attachment.resolveTarget).toBeUndefined();
    expect(attachment.storeOp).toBe('store');
    const pipeline = gpu.pipelines.find((entry) => entry.label?.includes('lambert'))!;
    expect(pipeline.descriptor.multisample).toEqual({ count: 1 });
    renderer.destroy();
  });

  it('resolves into RenderTarget views with the target format and size', () => {
    const gpu = createFakeDevice();
    const { engine } = createFakeEngine(gpu.device);
    const renderer = new Renderer(engine, { frustumCulling: false, msaa: 4 });
    const target = new RenderTarget(gpu.device, { width: 128, height: 64, label: 'pbr-target' });
    renderer.render(createScene(gpu.device), new PerspectiveCamera(), target);

    const [color, depth] = msaaTextures(gpu);
    expect(color.descriptor).toMatchObject({ size: [128, 64], format: 'rgba8unorm', sampleCount: 4 });
    expect(depth.descriptor).toMatchObject({ size: [128, 64], sampleCount: 4 });
    const attachment = framePass(gpu).descriptor.colorAttachments[0] as GPURenderPassColorAttachment;
    expect(attachment.view).toBe(color.view);
    expect(attachment.resolveTarget).toBe(target.view);
    expect(attachment.storeOp).toBe('discard');
    const pipeline = gpu.pipelines.find((entry) => entry.label?.includes('lambert'))!;
    expect(pipeline.descriptor.fragment?.targets?.[0]?.format).toBe('rgba8unorm');
    expect(pipeline.descriptor.multisample).toEqual({ count: 4 });

    renderer.destroy();
    target.destroy();
  });
});
