import { beforeAll, describe, expect, it } from 'vitest';
import type { Engine } from '../src/core/gpu/Engine';
import { RenderTarget } from '../src/core/gpu/RenderTarget';
import { Geometry } from '../src/core/buffer/Geometry';
import { Renderer } from '../src/core/Renderer';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { BlinnPhongMaterial } from '../src/core/material/materials';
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

interface RenderPassRecord {
  descriptor: GPURenderPassDescriptor;
  draws: number;
}

function createFakeDevice(): {
  device: GPUDevice;
  pipelines: GPURenderPipelineDescriptor[];
  passes: RenderPassRecord[];
  textures: Array<{ descriptor: GPUTextureDescriptor; destroyed: boolean }>;
} {
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const passes: RenderPassRecord[] = [];
  const textures: Array<{ descriptor: GPUTextureDescriptor; destroyed: boolean }> = [];

  const device = {
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      submit: () => undefined,
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: { size?: number }) => ({
      descriptor,
      getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
      unmap: () => undefined,
      destroy: () => undefined,
    }),
    createBindGroup: (descriptor: unknown) => ({ descriptor }),
    createShaderModule: (descriptor: unknown) => ({ descriptor }),
    createTexture: (descriptor: GPUTextureDescriptor) => {
      const record = { descriptor, destroyed: false };
      textures.push(record);
      return {
        createView: () => ({ owner: record }) as unknown as GPUTextureView,
        destroy: () => {
          record.destroyed = true;
        },
      } as unknown as GPUTexture;
    },
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      pipelines.push(descriptor);
      return { label: descriptor.label } as unknown as GPURenderPipeline;
    },
    createCommandEncoder: () => ({
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        const record: RenderPassRecord = { descriptor, draws: 0 };
        passes.push(record);
        return {
          setBindGroup: () => undefined,
          setPipeline: () => undefined,
          setVertexBuffer: () => undefined,
          setIndexBuffer: () => undefined,
          drawIndexed: () => {
            record.draws++;
          },
          end: () => undefined,
        } as unknown as GPURenderPassEncoder;
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };

  return { device: device as unknown as GPUDevice, pipelines, passes, textures };
}

function createFakeEngine(device: GPUDevice): { engine: Engine; canvasView: GPUTextureView } {
  const canvasView = { label: 'canvas-view' } as unknown as GPUTextureView;
  const engine = {
    device,
    format: 'bgra8unorm',
    canvas: { width: 320, height: 240 },
    getCurrentTextureView: () => canvasView,
    getClearColor: () => ({ r: 0, g: 0, b: 0, a: 1 }),
  };
  return { engine: engine as unknown as Engine, canvasView };
}

beforeAll(() => ensureWebGpuGlobals());

describe('Renderer render targets', () => {
  it('renders into a RenderTarget using its views and format, and caches pipelines per format', () => {
    const gpu = createFakeDevice();
    const { engine, canvasView } = createFakeEngine(gpu.device);
    const renderer = new Renderer(engine, { frustumCulling: false });

    const geometry = new Geometry(gpu.device, {
      vertices: new Float32Array(11 * 3),
      indices: new Uint16Array([0, 1, 2]),
    });
    const scene = new Scene();
    scene.add(new Mesh(geometry, new BlinnPhongMaterial({ color: 0xf2735c })));
    const camera = new PerspectiveCamera();

    const target = new RenderTarget(gpu.device, { width: 64, height: 48, label: 'test-target' });

    renderer.render(scene, camera, target);

    expect(gpu.passes).toHaveLength(1);
    const pass = gpu.passes[0];
    expect(pass.draws).toBe(1);
    const colorAttachment = (pass.descriptor.colorAttachments as GPURenderPassColorAttachment[])[0];
    expect(colorAttachment.view).toBe(target.view);
    const depthAttachment = pass.descriptor.depthStencilAttachment!;
    expect(depthAttachment.view).toBe(target.depthTextureView);
    expect(gpu.pipelines).toHaveLength(1);
    expect(gpu.pipelines[0].fragment!.targets![0]!.format).toBe('rgba8unorm');

    // Same target format again: pipeline cache hit.
    renderer.render(scene, camera, target);
    expect(gpu.pipelines).toHaveLength(1);

    // Canvas path uses the engine format and gets its own pipeline.
    renderer.render(scene, camera);
    expect(gpu.passes).toHaveLength(3);
    const canvasColorAttachment = (gpu.passes[2].descriptor.colorAttachments as GPURenderPassColorAttachment[])[0];
    expect(canvasColorAttachment.view).toBe(canvasView);
    expect(gpu.pipelines).toHaveLength(2);
    expect(gpu.pipelines[1].fragment!.targets![0]!.format).toBe('bgra8unorm');
  });

  it('lets renderFrame draw into a RenderTarget', () => {
    const gpu = createFakeDevice();
    const { engine, canvasView } = createFakeEngine(gpu.device);
    const renderer = new Renderer(engine);
    const target = new RenderTarget(gpu.device, { width: 32, height: 32 });

    renderer.renderFrame(() => undefined, target);
    expect(gpu.passes).toHaveLength(1);
    const view = (gpu.passes[0].descriptor.colorAttachments as GPURenderPassColorAttachment[])[0].view;
    expect(view).toBe(target.view);
    expect(gpu.passes[0].descriptor.depthStencilAttachment).toBeUndefined();

    renderer.renderFrame(() => undefined);
    const canvasViewUsed = (gpu.passes[1].descriptor.colorAttachments as GPURenderPassColorAttachment[])[0].view;
    expect(canvasViewUsed).toBe(canvasView);
  });
});
