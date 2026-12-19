import { beforeAll, describe, expect, it } from 'vitest';
import { LinearFilter, SRGBColorSpace, type WebGPURenderer } from 'three/webgpu';
import type { Engine } from '../src/core/gpu/Engine';
import { ThreeTextureBridge } from '../src/three/ThreeTextureBridge';

function ensureWebGpuGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
}

interface FakeTextureRecord {
  descriptor: GPUTextureDescriptor;
  destroyed: boolean;
}

interface FakeGpu {
  device: GPUDevice;
  textures: FakeTextureRecord[];
  rawTextures: GPUTexture[];
}

function createFakeGpu(): FakeGpu {
  const textures: FakeTextureRecord[] = [];
  const rawTextures: GPUTexture[] = [];
  const device = {
    createTexture(descriptor: GPUTextureDescriptor) {
      const record: FakeTextureRecord = { descriptor, destroyed: false };
      textures.push(record);
      const texture = {
        createView: () => ({ owner: record }) as unknown as GPUTextureView,
        destroy: () => {
          record.destroyed = true;
        },
      } as unknown as GPUTexture;
      rawTextures.push(texture);
      return texture;
    },
  };
  return { device: device as unknown as GPUDevice, textures, rawTextures };
}

function fakeRenderer(backend: { isWebGPUBackend?: boolean; device?: GPUDevice | null }): WebGPURenderer {
  return { backend } as unknown as WebGPURenderer;
}

function fakeEngine(device: GPUDevice): Engine {
  return { device } as unknown as Engine;
}

beforeAll(() => ensureWebGpuGlobals());

describe('ThreeTextureBridge', () => {
  it('wraps the engine render target as an sRGB ExternalTexture', () => {
    const gpu = createFakeGpu();
    const renderer = fakeRenderer({ isWebGPUBackend: true, device: gpu.device });
    const bridge = new ThreeTextureBridge(fakeEngine(gpu.device), renderer, { width: 320, height: 240, label: 'bridge' });

    expect(bridge.width).toBe(320);
    expect(bridge.height).toBe(240);
    expect(bridge.texture.isExternalTexture).toBe(true);
    expect(bridge.texture.sourceTexture).toBe(bridge.target.texture);
    expect(bridge.texture.colorSpace).toBe(SRGBColorSpace);
    expect(bridge.texture.minFilter).toBe(LinearFilter);
    expect(bridge.texture.magFilter).toBe(LinearFilter);
    expect(bridge.texture.generateMipmaps).toBe(false);

    const [color, depth] = gpu.textures;
    expect(color.descriptor.size).toEqual([320, 240]);
    expect(color.descriptor.format).toBe('rgba8unorm-srgb');
    expect(color.descriptor.viewFormats).toEqual(['rgba8unorm']);
    expect((color.descriptor.usage ?? 0) & GPUTextureUsage.TEXTURE_BINDING).toBeTruthy();
    expect(depth.descriptor.format).toBe('depth24plus-stencil8');
  });

  it('defaults to 512x512', () => {
    const gpu = createFakeGpu();
    const bridge = new ThreeTextureBridge(fakeEngine(gpu.device), fakeRenderer({ isWebGPUBackend: true, device: gpu.device }));
    expect(bridge.width).toBe(512);
    expect(bridge.height).toBe(512);
  });

  it('rejects renderers that are not on the WebGPU backend', () => {
    const gpu = createFakeGpu();
    const engine = fakeEngine(gpu.device);
    expect(() => new ThreeTextureBridge(engine, fakeRenderer({ isWebGPUBackend: false, device: null }))).toThrow(/WebGPU backend/);
    expect(() => new ThreeTextureBridge(engine, fakeRenderer({ isWebGPUBackend: true, device: null }))).toThrow(/WebGPU backend/);
  });

  it('rejects an engine that does not share the renderer device', () => {
    const a = createFakeGpu();
    const b = createFakeGpu();
    const renderer = fakeRenderer({ isWebGPUBackend: true, device: a.device });
    expect(() => new ThreeTextureBridge(fakeEngine(b.device), renderer)).toThrow(/share one GPUDevice/);
  });

  it('rebinds the external texture after resize on the next sync', () => {
    const gpu = createFakeGpu();
    const bridge = new ThreeTextureBridge(
      fakeEngine(gpu.device),
      fakeRenderer({ isWebGPUBackend: true, device: gpu.device }),
      { width: 64, height: 64 },
    );
    const initialSource = bridge.target.texture;

    expect(bridge.resize(64, 64)).toBe(false);
    expect(bridge.resize(128, 96)).toBe(true);
    expect(bridge.width).toBe(128);
    expect(bridge.height).toBe(96);
    expect(bridge.target.texture).not.toBe(initialSource);
    expect(gpu.textures[0].destroyed).toBe(true);

    // Still stale until sync() runs.
    expect(bridge.texture.sourceTexture).toBe(initialSource);
    const versionBefore = bridge.texture.version;
    bridge.sync();
    expect(bridge.texture.sourceTexture).toBe(bridge.target.texture);
    expect(bridge.texture.version).toBeGreaterThan(versionBefore);

    // Subsequent sync without a resize is a no-op.
    bridge.sync();
    expect(bridge.texture.version).toBe(versionBefore + 1);
  });

  it('releases the target on dispose and refuses further use', () => {
    const gpu = createFakeGpu();
    const bridge = new ThreeTextureBridge(
      fakeEngine(gpu.device),
      fakeRenderer({ isWebGPUBackend: true, device: gpu.device }),
      { width: 32, height: 32 },
    );
    bridge.dispose();
    bridge.dispose();
    expect(gpu.textures.every((texture) => texture.destroyed)).toBe(true);
    expect(() => bridge.sync()).toThrow(/disposed/);
    expect(() => bridge.resize(16, 16)).toThrow(/disposed/);
  });
});
