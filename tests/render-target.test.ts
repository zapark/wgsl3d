import { beforeAll, describe, expect, it } from 'vitest';
import { RenderTarget } from '../src/core/gpu/RenderTarget';

function ensureWebGpuGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
}

interface FakeTexture {
  descriptor: GPUTextureDescriptor;
  destroyed: boolean;
  viewCount: number;
  viewOptions: GPUTextureViewDescriptor[];
}

function createFakeDevice(): { device: GPUDevice; textures: FakeTexture[] } {
  const textures: FakeTexture[] = [];
  const device = {
    createTexture(descriptor: GPUTextureDescriptor) {
      const record: FakeTexture = { descriptor, destroyed: false, viewCount: 0, viewOptions: [] };
      textures.push(record);
      const texture = {
        createView(options?: GPUTextureViewDescriptor) {
          record.viewCount++;
          record.viewOptions.push(options ?? {});
          return { owner: record } as unknown as GPUTextureView;
        },
        destroy() {
          record.destroyed = true;
        },
      };
      return texture as unknown as GPUTexture;
    },
  };
  return { device: device as unknown as GPUDevice, textures };
}

beforeAll(() => ensureWebGpuGlobals());

describe('RenderTarget', () => {
  it('creates a sampleable color texture and a depth texture', () => {
    const { device, textures } = createFakeDevice();
    const target = new RenderTarget(device, { width: 320, height: 200, label: 'test' });

    expect(target.width).toBe(320);
    expect(target.height).toBe(200);
    expect(target.format).toBe('rgba8unorm');
    expect(textures).toHaveLength(2);

    const [color, depth] = textures;
    expect(color.descriptor.size).toEqual([320, 200]);
    expect(color.descriptor.format).toBe('rgba8unorm');
    expect(color.descriptor.usage).toBe(
      GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    );
    expect(depth.descriptor.format).toBe('depth24plus-stencil8');
    expect(depth.descriptor.usage).toBe(GPUTextureUsage.RENDER_ATTACHMENT);

    expect(target.view).toEqual({ owner: color } as unknown as GPUTextureView);
    expect(target.depthTextureView).toEqual({ owner: depth } as unknown as GPUTextureView);
    expect(color.viewCount).toBe(1);
    expect(depth.viewCount).toBe(1);
  });

  it('honors a custom color format', () => {
    const { device, textures } = createFakeDevice();
    const target = new RenderTarget(device, { width: 8, height: 8, format: 'bgra8unorm' });
    expect(target.format).toBe('bgra8unorm');
    expect(textures[0].descriptor.format).toBe('bgra8unorm');
  });

  it('stores the color texture as sRGB and renders through a raw unorm view when srgb is enabled', () => {
    const { device, textures } = createFakeDevice();
    const target = new RenderTarget(device, { width: 8, height: 8, srgb: true });

    const [color, depth] = textures;
    expect(color.descriptor.format).toBe('rgba8unorm-srgb');
    expect(color.descriptor.viewFormats).toEqual(['rgba8unorm']);
    expect(color.viewOptions).toEqual([{ format: 'rgba8unorm' }]);
    expect(depth.descriptor.format).toBe('depth24plus-stencil8');
    expect(target.format).toBe('rgba8unorm');
    expect(target.view).toEqual({ owner: color } as unknown as GPUTextureView);
  });

  it('maps bgra8unorm to bgra8unorm-srgb when srgb is enabled', () => {
    const { device, textures } = createFakeDevice();
    new RenderTarget(device, { width: 8, height: 8, format: 'bgra8unorm', srgb: true });
    expect(textures[0].descriptor.format).toBe('bgra8unorm-srgb');
    expect(textures[0].descriptor.viewFormats).toEqual(['bgra8unorm']);
    expect(textures[0].viewOptions).toEqual([{ format: 'bgra8unorm' }]);
  });

  it('rejects srgb for formats without an sRGB counterpart', () => {
    const { device } = createFakeDevice();
    expect(() => new RenderTarget(device, { width: 8, height: 8, format: 'rgba16float', srgb: true })).toThrow(
      /sRGB counterpart/,
    );
    expect(() => new RenderTarget(device, { width: 8, height: 8, format: 'rgba8unorm-srgb', srgb: true })).toThrow(
      /sRGB counterpart/,
    );
  });

  it('recreates surfaces only when the size actually changes', () => {
    const { device, textures } = createFakeDevice();
    const target = new RenderTarget(device, { width: 64, height: 64 });
    const firstTexture = target.texture;

    expect(target.resize(64, 64)).toBe(false);
    expect(textures).toHaveLength(2);
    expect(target.texture).toBe(firstTexture);

    expect(target.resize(128, 96)).toBe(true);
    expect(target.width).toBe(128);
    expect(target.height).toBe(96);
    expect(textures).toHaveLength(4);
    expect(textures[0].destroyed).toBe(true);
    expect(textures[1].destroyed).toBe(true);
    expect(textures[2].destroyed).toBe(false);
    expect(textures[2].descriptor.size).toEqual([128, 96]);
    expect(target.view).toEqual({ owner: textures[2] } as unknown as GPUTextureView);
    expect(target.depthTextureView).toEqual({ owner: textures[3] } as unknown as GPUTextureView);
    expect(target.texture).not.toBe(firstTexture);
  });

  it('destroys both surfaces on destroy', () => {
    const { device, textures } = createFakeDevice();
    const target = new RenderTarget(device, { width: 16, height: 16 });
    target.destroy();
    expect(textures.every((texture) => texture.destroyed)).toBe(true);
  });

  it('rejects non-positive or non-integer sizes', () => {
    const { device } = createFakeDevice();
    expect(() => new RenderTarget(device, { width: 0, height: 16 })).toThrow(/positive integers/);
    expect(() => new RenderTarget(device, { width: 16.5, height: 16 })).toThrow(/positive integers/);
    const target = new RenderTarget(device, { width: 16, height: 16 });
    expect(() => target.resize(-1, 16)).toThrow(/positive integers/);
    expect(target.width).toBe(16);
  });
});
