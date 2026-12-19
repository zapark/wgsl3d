import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import type { RenderTarget } from '../src/core/gpu/RenderTarget';
import { BasicMaterial } from '../src/core/material/materials';
import { RenderPass, type RenderPassContext } from '../src/core/pass/RenderPass';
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

beforeAll(() => ensureWebGpuGlobals());

interface RecordedEncoder {
  label: string;
  renderPassLabels: string[];
  finishCount: number;
}

interface FakeGpu {
  device: GPUDevice;
  encoders: RecordedEncoder[];
  submits: RecordedEncoder[];
  events: string[];
}

function createFakeDevice(): FakeGpu {
  const encoders: RecordedEncoder[] = [];
  const submits: RecordedEncoder[] = [];
  const events: string[] = [];
  const device = {
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      submit: (buffers: GPUCommandBuffer[]) => {
        for (const token of buffers as unknown as Array<{ encoder: RecordedEncoder }>) {
          submits.push(token.encoder);
          events.push(`submit:${token.encoder.label}`);
        }
      },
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
    createTexture: (descriptor: unknown) => ({
      descriptor,
      createView: (viewDescriptor?: unknown) => ({ descriptor, viewDescriptor }) as unknown as GPUTextureView,
      destroy: () => undefined,
    }),
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) =>
      ({ label: descriptor.label }) as unknown as GPURenderPipeline,
    createCommandEncoder: (descriptor?: { label?: string }) => {
      const record: RecordedEncoder = {
        label: descriptor?.label ?? '',
        renderPassLabels: [],
        finishCount: 0,
      };
      encoders.push(record);
      return {
        beginRenderPass: (passDescriptor: GPURenderPassDescriptor) => {
          const label = passDescriptor.label ?? '';
          record.renderPassLabels.push(label);
          events.push(`begin:${label}`);
          return {
            setBindGroup: () => undefined,
            setPipeline: () => undefined,
            setVertexBuffer: () => undefined,
            setIndexBuffer: () => undefined,
            setStencilReference: () => undefined,
            draw: () => undefined,
            drawIndexed: () => {
              events.push(`draw:${label}`);
            },
            end: () => undefined,
          } as unknown as GPURenderPassEncoder;
        },
        finish: () => {
          record.finishCount++;
          return { encoder: record } as unknown as GPUCommandBuffer;
        },
      } as unknown as GPUCommandEncoder;
    },
  };
  return { device: device as unknown as GPUDevice, encoders, submits, events };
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

class RecordingPass extends RenderPass {
  readonly contexts: RenderPassContext[] = [];
  destroyed = 0;
  private readonly events: string[];
  private readonly drawOverlay: boolean;

  constructor(label: string, events: string[], drawOverlay = true) {
    super(label);
    this.events = events;
    this.drawOverlay = drawOverlay;
  }

  override encode(context: RenderPassContext): void {
    this.contexts.push(context);
    this.events.push(`encode:${this.label}`);
    if (!this.drawOverlay) return;
    const pass = context.encoder.beginRenderPass({
      label: this.label,
      colorAttachments: [
        {
          view: context.colorView,
          loadOp: 'load',
          storeOp: 'store',
        },
      ],
    } as unknown as GPURenderPassDescriptor);
    pass.draw(3);
    pass.end();
  }

  override destroy(): void {
    this.destroyed++;
  }
}

function createScene(gpu: FakeGpu): { scene: Scene; camera: PerspectiveCamera } {
  const scene = new Scene();
  const mesh = new Mesh(new Geometry(gpu.device, createBoxGeometryData(2)), new BasicMaterial());
  mesh.castShadow = false;
  scene.add(mesh);
  const camera = new PerspectiveCamera({ position: [0, 0, 5], target: [0, 0, 0] });
  return { scene, camera };
}

describe('RenderPass', () => {
  it('has sensible base defaults', () => {
    class MinimalPass extends RenderPass {
      encoded = 0;
      override encode(): void {
        this.encoded++;
      }
    }
    const pass = new MinimalPass();
    expect(pass.label).toBe('render-pass');
    expect(pass.enabled).toBe(true);
    expect(pass.destroy()).toBeUndefined();
    expect(pass.encoded).toBe(0);

    const named = new MinimalPass('outline');
    expect(named.label).toBe('outline');
  });

  it('registers passes via options/addPass/removePass without duplicates', () => {
    const gpu = createFakeDevice();
    const a = new RecordingPass('A', gpu.events);
    const b = new RecordingPass('B', gpu.events);
    const c = new RecordingPass('C', gpu.events);
    const renderer = new Renderer(createFakeEngine(gpu.device), { passes: [a, b] });
    expect(renderer.passes).toEqual([a, b]);
    expect(renderer.addPass(c)).toBe(renderer);
    expect(renderer.passes).toEqual([a, b, c]);
    renderer.addPass(a);
    expect(renderer.passes).toEqual([a, b, c]);
    expect(renderer.removePass(b)).toBe(true);
    expect(renderer.removePass(b)).toBe(false);
    expect(renderer.passes).toEqual([a, c]);
  });

  it('does not create a pass encoder when no passes are registered or enabled', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const { scene, camera } = createScene(gpu);

    renderer.render(scene, camera);
    expect(gpu.encoders.map((e) => e.label)).toEqual(['wgsl-engine:frame']);
    expect(gpu.submits).toHaveLength(1);

    const pass = new RecordingPass('Disabled', gpu.events);
    pass.enabled = false;
    renderer.addPass(pass);
    renderer.render(scene, camera);
    expect(pass.contexts).toHaveLength(0);
    expect(gpu.encoders.some((e) => e.label === 'wgsl-engine:passes')).toBe(false);

    pass.enabled = true;
    renderer.render(scene, camera);
    expect(pass.contexts).toHaveLength(1);
    expect(gpu.encoders.filter((e) => e.label === 'wgsl-engine:passes')).toHaveLength(1);
  });

  it('runs enabled passes in order after the scene in one shared encoder', () => {
    const gpu = createFakeDevice();
    const a = new RecordingPass('A', gpu.events);
    const b = new RecordingPass('B', gpu.events);
    const renderer = new Renderer(createFakeEngine(gpu.device), { passes: [a, b] });
    const { scene, camera } = createScene(gpu);

    renderer.render(scene, camera);

    expect(gpu.encoders.map((e) => e.label)).toEqual(['wgsl-engine:frame', 'wgsl-engine:passes']);
    expect(gpu.encoders[0].renderPassLabels).toEqual(['wgsl-engine:frame-pass']);
    expect(gpu.encoders[1].renderPassLabels).toEqual(['A', 'B']);
    expect(gpu.submits).toEqual(gpu.encoders);
    expect(gpu.submits.map((e) => e.label)).toEqual(['wgsl-engine:frame', 'wgsl-engine:passes']);

    // Main scene draws before any custom pass encodes.
    const drawIndex = gpu.events.indexOf('draw:wgsl-engine:frame-pass');
    const encodeA = gpu.events.indexOf('encode:A');
    const beginA = gpu.events.indexOf('begin:A');
    const encodeB = gpu.events.indexOf('encode:B');
    const beginB = gpu.events.indexOf('begin:B');
    expect(drawIndex).toBeGreaterThanOrEqual(0);
    expect(drawIndex).toBeLessThan(encodeA);
    expect(encodeA).toBeLessThan(beginA);
    expect(beginA).toBeLessThan(encodeB);
    expect(encodeB).toBeLessThan(beginB);

    // Both passes receive the same context, encoder and output view.
    expect(a.contexts).toHaveLength(1);
    expect(b.contexts).toHaveLength(1);
    const ctxA = a.contexts[0];
    const ctxB = b.contexts[0];
    expect(ctxB.device).toBe(gpu.device);
    expect(ctxB.scene).toBe(scene);
    expect(ctxB.camera).toBe(camera);
    expect(ctxB.viewProjection).toBe(camera.updateViewProjection());
    expect(ctxB.colorView).toEqual({ id: 'canvas-view' });
    expect(ctxB.colorFormat).toBe('bgra8unorm');
    expect(ctxB.width).toBe(320);
    expect(ctxB.height).toBe(240);
    expect(ctxB.encoder).toBe(ctxA.encoder);
    expect(ctxB.colorView).toBe(ctxA.colorView);

    // Renderer never destroys passes automatically.
    expect(a.destroyed).toBe(0);
    expect(b.destroyed).toBe(0);
  });

  it('passes the render target view, format and size to custom passes', () => {
    const gpu = createFakeDevice();
    const pass = new RecordingPass('TargetPass', gpu.events, false);
    const renderer = new Renderer(createFakeEngine(gpu.device), { passes: [pass] });
    const { scene, camera } = createScene(gpu);
    const targetView = { id: 'target-color-view' } as unknown as GPUTextureView;
    const targetDepth = { id: 'target-depth-view' } as unknown as GPUTextureView;
    const target = {
      device: gpu.device,
      format: 'rgba8unorm',
      label: 'test-target',
      width: 128,
      height: 96,
      view: targetView,
      depthTextureView: targetDepth,
    } as unknown as RenderTarget;

    renderer.render(scene, camera, target);

    expect(pass.contexts).toHaveLength(1);
    const ctx = pass.contexts[0];
    expect(ctx.colorView).toBe(targetView);
    expect(ctx.colorFormat).toBe('rgba8unorm');
    expect(ctx.width).toBe(128);
    expect(ctx.height).toBe(96);
    expect(gpu.encoders.map((e) => e.label)).toEqual(['wgsl-engine:frame', 'wgsl-engine:passes']);
  });

  it('renderFrame does not run registered passes', () => {
    const gpu = createFakeDevice();
    const pass = new RecordingPass('Skipped', gpu.events, false);
    const renderer = new Renderer(createFakeEngine(gpu.device), { passes: [pass] });
    const { scene, camera } = createScene(gpu);
    renderer.render(scene, camera);
    const encodeCallsBefore = gpu.events.filter((e) => e.startsWith('encode:')).length;

    renderer.renderFrame(() => undefined);
    expect(pass.contexts).toHaveLength(1);
    expect(gpu.events.filter((e) => e.startsWith('encode:')).length).toBe(encodeCallsBefore);
    expect(gpu.encoders[gpu.encoders.length - 1].label).toBe('wgsl-engine:frame');
  });
});
