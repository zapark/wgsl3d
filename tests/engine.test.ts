import { afterEach, describe, expect, it, vi } from 'vitest';
import { Engine } from '../src/core/gpu/Engine';

interface FakeDeviceOptions {
  lost?: Promise<GPUDeviceLostInfo>;
}

function createFakeDevice(options: FakeDeviceOptions = {}) {
  let destroyed = false;
  const passes: { label?: string; colorAttachments: GPURenderPassColorAttachment[] }[] = [];
  const submits: GPUCommandBuffer[][] = [];
  const moduleList: unknown[] = [];
  const device = {
    lost: options.lost ?? new Promise<GPUDeviceLostInfo>(() => undefined),
    queue: {
      submit(buffers: GPUCommandBuffer[]) {
        submits.push(buffers);
      },
    },
    createCommandEncoder() {
      return {
        beginRenderPass(descriptor: GPURenderPassDescriptor) {
          const pass = {
            label: descriptor.label,
            colorAttachments: descriptor.colorAttachments as GPURenderPassColorAttachment[],
          };
          passes.push(pass);
          return { end() {} };
        },
        finish() {
          const buffer = {} as GPUCommandBuffer;
          moduleList.push(buffer);
          return buffer;
        },
      };
    },
    destroy() {
      destroyed = true;
    },
  };
  return { device: device as unknown as GPUDevice, passes, submits, moduleList, isDestroyed: () => destroyed };
}

function createFakeCanvas() {
  const configured: GPUCanvasConfiguration[] = [];
  const context = {
    configure(config: GPUCanvasConfiguration) {
      configured.push(config);
    },
    unconfigure: vi.fn(),
    getCurrentTexture: () => ({ createView: () => ({ canvasView: true }) as unknown as GPUTextureView }),
  };
  const canvas = {
    getContext: (id: string) => (id === 'webgpu' ? context : null),
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, configured, context };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Engine', () => {
  it('reuses an injected GPUDevice without touching navigator.gpu', async () => {
    const fake = createFakeDevice();
    const engine = new Engine({ device: fake.device });
    await engine.init();

    expect(engine.device).toBe(fake.device);
    expect(engine.format).toBeUndefined();
    expect(engine.canvas).toBeNull();
  });

  it('is idempotent: a second init() keeps the same device', async () => {
    const fake = createFakeDevice();
    const engine = new Engine({ device: fake.device });
    expect(await engine.init()).toBe(engine);
    expect(await engine.init()).toBe(engine);
    expect(engine.device).toBe(fake.device);
  });

  it('does not destroy an injected device, but destroys an owned one', async () => {
    const injected = createFakeDevice();
    const externalEngine = new Engine({ device: injected.device });
    await externalEngine.init();
    externalEngine.destroy();
    expect(injected.isDestroyed()).toBe(false);

    const owned = createFakeDevice();
    const adapterDevice = vi.fn(async () => owned.device);
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({ requestDevice: adapterDevice }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    });
    const ownedEngine = new Engine();
    await ownedEngine.init();
    expect(adapterDevice).toHaveBeenCalledTimes(1);
    ownedEngine.destroy();
    expect(owned.isDestroyed()).toBe(true);
  });

  it('reports missing WebGPU and missing adapters with clear errors', async () => {
    vi.stubGlobal('navigator', {});
    await expect(new Engine().init()).rejects.toThrow(/WebGPU is not available/);

    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => null } });
    await expect(new Engine().init()).rejects.toThrow(/no GPU adapter/);
    expect(Engine.isSupported()).toBe(true);

    vi.stubGlobal('navigator', {});
    expect(Engine.isSupported()).toBe(false);
  });

  it('warns when the device is lost for a reason other than destroy()', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lost = Promise.resolve({ reason: 'unknown', message: 'boom' } as GPUDeviceLostInfo);
    const engine = new Engine({ device: createFakeDevice({ lost }).device });
    await engine.init();
    await lost;
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith('[wgsl-engine] GPU device lost (unknown): boom');

    warn.mockClear();
    const destroyedLoss = Promise.resolve({ reason: 'destroyed', message: '' } as GPUDeviceLostInfo);
    const quietEngine = new Engine({ device: createFakeDevice({ lost: destroyedLoss }).device });
    await quietEngine.init();
    await destroyedLoss;
    await Promise.resolve();
    expect(warn).not.toHaveBeenCalled();
  });

  it('configures the canvas context and exposes the swapchain view', async () => {
    const fake = createFakeDevice();
    const { canvas, configured, context } = createFakeCanvas();
    const gpu = {
      requestAdapter: async () => null,
      getPreferredCanvasFormat: () => 'bgra8unorm' as GPUTextureFormat,
    };
    vi.stubGlobal('navigator', { gpu });

    const engine = new Engine({ canvas, device: fake.device, alphaMode: 'premultiplied' });
    await engine.init();

    expect(engine.canvas).toBe(canvas);
    expect(engine.format).toBe('bgra8unorm');
    expect(configured).toEqual([{ device: fake.device, format: 'bgra8unorm', alphaMode: 'premultiplied' }]);
    expect(engine.getCurrentTextureView()).toEqual({ canvasView: true });

    engine.destroy();
    expect(context.unconfigure).toHaveBeenCalledTimes(1);
  });

  it('fails init when the canvas has no WebGPU context and rejects swapchain access without a canvas', async () => {
    const fake = createFakeDevice();
    const canvas = { getContext: () => null } as unknown as HTMLCanvasElement;
    vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });

    await expect(new Engine({ canvas, device: fake.device }).init()).rejects.toThrow(/WebGPU canvas context/);

    const deviceOnly = new Engine({ device: fake.device });
    await deviceOnly.init();
    expect(() => deviceOnly.getCurrentTextureView()).toThrow(/no canvas surface/);
  });

  it('clears the swapchain to the current clear color and supports changing it', async () => {
    const fake = createFakeDevice();
    const { canvas } = createFakeCanvas();
    vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });

    const engine = new Engine({ canvas, device: fake.device, clearColor: { r: 0.1, g: 0.2, b: 0.3, a: 1 } });
    await engine.init();
    expect(engine.getClearColor()).toEqual({ r: 0.1, g: 0.2, b: 0.3, a: 1 });

    engine.setClearColor({ r: 0, g: 0, b: 0, a: 1 });
    expect(engine.getClearColor()).toEqual({ r: 0, g: 0, b: 0, a: 1 });

    engine.clear({ r: 0.5, g: 0.25, b: 0.125, a: 1 });
    expect(fake.passes).toHaveLength(1);
    expect(fake.passes[0].label).toBe('wgsl-engine:clear-pass');
    expect(fake.passes[0].colorAttachments[0].clearValue).toEqual({ r: 0.5, g: 0.25, b: 0.125, a: 1 });
    expect(fake.passes[0].colorAttachments[0].view).toEqual({ canvasView: true });
    expect(fake.submits).toHaveLength(1);
    expect(fake.submits[0]).toHaveLength(1);
  });
});
