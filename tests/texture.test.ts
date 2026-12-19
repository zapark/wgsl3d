import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Texture, loadTexture } from '../src/core/gpu/Texture';

function ensureGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
}

interface FakeTextureRecord {
  descriptor: GPUTextureDescriptor;
  viewCount: number;
  destroyed: boolean;
}

interface FakeWriteTexture {
  destination: GPUTexelCopyTextureInfo;
  bytes: number[];
  dataLayout: GPUTexelCopyBufferLayout;
  size: GPUExtent3D;
}

interface FakeCopyExternal {
  source: GPUCopyExternalImageSourceInfo;
  destination: GPUCopyExternalImageDestInfo;
  copySize: GPUExtent3D;
}

function createFakeDevice(limits?: { maxSamplerAnisotropy?: number }): {
  device: GPUDevice;
  textures: FakeTextureRecord[];
  samplers: GPUSamplerDescriptor[];
  writes: FakeWriteTexture[];
  copies: FakeCopyExternal[];
} {
  const textures: FakeTextureRecord[] = [];
  const samplers: GPUSamplerDescriptor[] = [];
  const writes: FakeWriteTexture[] = [];
  const copies: FakeCopyExternal[] = [];

  const device = {
    ...(limits ? { limits } : {}),
    createTexture(descriptor: GPUTextureDescriptor) {
      const record: FakeTextureRecord = { descriptor, viewCount: 0, destroyed: false };
      textures.push(record);
      const texture = {
        createView: () => {
          record.viewCount++;
          return { owner: record } as unknown as GPUTextureView;
        },
        destroy: () => {
          record.destroyed = true;
        },
      };
      return texture as unknown as GPUTexture;
    },
    createSampler(descriptor: GPUSamplerDescriptor) {
      samplers.push(descriptor);
      return { descriptor } as unknown as GPUSampler;
    },
    queue: {
      writeTexture(
        destination: GPUTexelCopyTextureInfo,
        data: AllowSharedBufferSource,
        dataLayout: GPUTexelCopyBufferLayout,
        size: GPUExtent3D,
      ) {
        const bytes = data instanceof Uint8Array ? Array.from(data) : Array.from(new Uint8Array(data as ArrayBuffer));
        writes.push({ destination, bytes, dataLayout, size });
      },
      copyExternalImageToTexture(
        source: GPUCopyExternalImageSourceInfo,
        destination: GPUCopyExternalImageDestInfo,
        copySize: GPUExtent3D,
      ) {
        copies.push({ source, destination, copySize });
      },
    },
  };

  return { device: device as unknown as GPUDevice, textures, samplers, writes, copies };
}

beforeAll(() => ensureGlobals());

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Texture.fromData', () => {
  it('creates an RGBA8 texture, uploads tightly packed pixels and builds a default sampler', () => {
    const { device, textures, samplers, writes } = createFakeDevice();
    const data = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255, 10, 20, 30, 255, 40, 50, 60, 255]);
    const texture = Texture.fromData(device, data, 3, 2);

    expect(texture.width).toBe(3);
    expect(texture.height).toBe(2);
    expect(texture.format).toBe('rgba8unorm');
    expect(texture.texture).toBeDefined();
    expect(texture.view).toBeDefined();
    expect(texture.sampler).toBeDefined();

    expect(textures).toHaveLength(1);
    const record = textures[0];
    expect(record.descriptor.size).toEqual([3, 2]);
    expect(record.descriptor.format).toBe('rgba8unorm');
    expect(record.descriptor.usage).toBe(
      GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.STORAGE_BINDING,
    );
    expect(record.viewCount).toBe(1);

    expect(samplers).toEqual([
      {
        label: undefined,
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
      },
    ]);

    expect(writes).toHaveLength(1);
    expect(writes[0].destination.texture).toBe(texture.texture);
    expect(writes[0].bytes).toEqual(Array.from(data));
    expect(writes[0].dataLayout).toEqual({ bytesPerRow: 12, rowsPerImage: 2 });
    expect(writes[0].size).toEqual({ width: 3, height: 2 });
  });

  it('accepts Uint8ClampedArray, label, and custom sampler options', () => {
    const { device, textures, samplers, writes } = createFakeDevice();
    const data = new Uint8ClampedArray([1, 2, 3, 4]);
    const texture = Texture.fromData(device, data, 1, 1, {
      label: 'checker',
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'mirror-repeat',
    });

    expect(textures[0].descriptor.label).toBe('checker:texture');
    expect(samplers[0]).toEqual({
      label: 'checker:sampler',
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'mirror-repeat',
    });
    expect(writes[0].bytes).toEqual([1, 2, 3, 4]);
    expect(texture.width).toBe(1);
  });

  it('rejects undersized data and invalid dimensions', () => {
    const { device, textures } = createFakeDevice();
    expect(() => Texture.fromData(device, new Uint8Array(15), 2, 2)).toThrow(/too small: expected 16 bytes/);
    expect(() => Texture.fromData(device, new Uint8Array(4), 0, 1)).toThrow(/positive integers/);
    expect(() => Texture.fromData(device, new Uint8Array(4), 1.5, 1)).toThrow(/positive integers/);
    expect(textures).toHaveLength(0);
  });

  it('destroys the underlying GPUTexture', () => {
    const { device, textures } = createFakeDevice();
    const texture = Texture.fromData(device, new Uint8Array(4), 1, 1);
    texture.destroy();
    expect(textures[0].destroyed).toBe(true);
  });
});

describe('Texture mipmaps and anisotropy', () => {
  it('defaults to a single mip level and no anisotropic filtering', () => {
    const { device, textures, samplers } = createFakeDevice();
    const texture = Texture.fromData(device, new Uint8Array(4), 1, 1);
    expect(texture.generateMipmaps).toBe(false);
    expect(texture.mipLevelCount).toBe(1);
    expect(texture.mipmapFilter).toBe('linear');
    expect(texture.maxAnisotropy).toBe(1);
    expect(textures[0].descriptor.mipLevelCount).toBe(1);
    expect(samplers[0]).toEqual({
      label: undefined,
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
  });

  it('allocates a full mip chain and requests mip filtering when generated', () => {
    const { device, textures, samplers } = createFakeDevice();
    const data = new Uint8Array(4 * 2 * 4);
    const texture = Texture.fromData(device, data, 4, 2, {
      label: 'checker',
      generateMipmaps: true,
      mipmapFilter: 'nearest',
    });
    expect(texture.generateMipmaps).toBe(true);
    expect(texture.mipmapFilter).toBe('nearest');
    expect(texture.mipLevelCount).toBe(3);
    expect(textures[0].descriptor.mipLevelCount).toBe(3);
    expect(samplers[0]).toEqual({
      label: 'checker:sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      mipmapFilter: 'nearest',
    });

    // Non-power-of-two sizes round down per level: 5x3 -> 5x3, 2x1, 1x1.
    expect(Texture.fromData(device, new Uint8Array(5 * 3 * 4), 5, 3, { generateMipmaps: true }).mipLevelCount).toBe(3);
    expect(Texture.fromData(device, new Uint8Array(4), 1, 1, { generateMipmaps: true }).mipLevelCount).toBe(1);
  });

  it('bakes maxAnisotropy into the sampler only when mipmaps and all-linear filters are active', () => {
    const { device, samplers } = createFakeDevice();
    const data = new Uint8Array(4 * 4 * 4);
    const aniso = Texture.fromData(device, data, 4, 4, { generateMipmaps: true, maxAnisotropy: 8 });
    expect(aniso.maxAnisotropy).toBe(8);
    expect(samplers[0]).toMatchObject({ mipmapFilter: 'linear', maxAnisotropy: 8 });

    const noMips = Texture.fromData(device, data, 4, 4, { maxAnisotropy: 8 });
    expect(noMips.maxAnisotropy).toBe(1);
    expect(samplers[1]).not.toHaveProperty('maxAnisotropy');

    const nearestMin = Texture.fromData(device, data, 4, 4, { generateMipmaps: true, minFilter: 'nearest', maxAnisotropy: 8 });
    expect(nearestMin.maxAnisotropy).toBe(1);
    expect(samplers[2]).not.toHaveProperty('maxAnisotropy');

    const nearestMag = Texture.fromData(device, data, 4, 4, { generateMipmaps: true, magFilter: 'nearest', maxAnisotropy: 8 });
    expect(nearestMag.maxAnisotropy).toBe(1);

    const nearestMip = Texture.fromData(device, data, 4, 4, {
      generateMipmaps: true,
      mipmapFilter: 'nearest',
      maxAnisotropy: 8,
    });
    expect(nearestMip.maxAnisotropy).toBe(1);
    expect(samplers[4]).not.toHaveProperty('maxAnisotropy');
  });

  it('clamps maxAnisotropy to the device limit', () => {
    const { device, samplers } = createFakeDevice({ maxSamplerAnisotropy: 4 });
    const texture = Texture.fromData(device, new Uint8Array(16), 2, 2, { generateMipmaps: true, maxAnisotropy: 16 });
    expect(texture.maxAnisotropy).toBe(4);
    expect(samplers[0].maxAnisotropy).toBe(4);
  });

  it('rejects non-positive or fractional maxAnisotropy', () => {
    const { device, textures } = createFakeDevice();
    for (const value of [0, -1, 1.5, Number.NaN]) {
      expect(() => Texture.fromData(device, new Uint8Array(4), 1, 1, { maxAnisotropy: value })).toThrow(
        /maxAnisotropy must be a positive integer/,
      );
    }
    expect(textures).toHaveLength(0);
  });

  it('applies mip and anisotropy options to fromSource textures', () => {
    const { device, textures, samplers } = createFakeDevice();
    const source = { width: 8, height: 4 } as unknown as GPUCopyExternalImageSource;
    const texture = Texture.fromSource(device, source, { generateMipmaps: true, maxAnisotropy: 4, label: 'image' });
    expect(texture.mipLevelCount).toBe(4);
    expect(textures[0].descriptor.mipLevelCount).toBe(4);
    expect(samplers[0]).toMatchObject({ mipmapFilter: 'linear', maxAnisotropy: 4 });
  });

  it('keeps the requested anisotropy on device-neutral textures for WebGL', () => {
    const texture = Texture.fromData(null, new Uint8Array(16), 2, 2, { generateMipmaps: true, maxAnisotropy: 16 });
    expect(texture.maxAnisotropy).toBe(16);
    expect(texture.mipLevelCount).toBe(2);
    expect(texture.texture).toBeNull();
    expect(texture.sampler).toBeNull();
  });
});

describe('Texture.fromSource', () => {
  it('copies an external image source and respects flipY', () => {
    const { device, writes, copies } = createFakeDevice();
    const source = { width: 4, height: 2 } as unknown as GPUCopyExternalImageSource;
    const texture = Texture.fromSource(device, source, { flipY: true, label: 'image' });

    expect(texture.width).toBe(4);
    expect(texture.height).toBe(2);
    expect(writes).toHaveLength(0);
    expect(copies).toHaveLength(1);
    expect(copies[0].source).toEqual({ source, flipY: true });
    expect(copies[0].destination.texture).toBe(texture.texture);
    expect(copies[0].copySize).toEqual({ width: 4, height: 2 });
  });

  it('defaults flipY to false and accepts video-sized sources', () => {
    const { device, copies } = createFakeDevice();
    const source = { videoWidth: 8, videoHeight: 6 } as unknown as GPUCopyExternalImageSource;
    Texture.fromSource(device, source);
    expect(copies[0].source.flipY).toBe(false);
    expect(copies[0].copySize).toEqual({ width: 8, height: 6 });
  });

  it('rejects a source without usable dimensions', () => {
    const { device } = createFakeDevice();
    const source = {} as unknown as GPUCopyExternalImageSource;
    expect(() => Texture.fromSource(device, source)).toThrow(/Cannot determine texture dimensions/);
  });
});

describe('loadTexture', () => {
  it('fetches an image, uploads it and closes the temporary bitmap', async () => {
    const { device, copies } = createFakeDevice();
    const blob = { kind: 'blob' };
    const close = vi.fn();
    const bitmap = { width: 2, height: 2, close };
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, blob: async () => blob }));
    const createImageBitmapMock = vi.fn(async () => bitmap);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('createImageBitmap', createImageBitmapMock);

    const texture = await loadTexture(device, 'https://example.test/checker.png', { label: 'checker' });
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/checker.png');
    expect(createImageBitmapMock).toHaveBeenCalledWith(blob);
    expect(texture.width).toBe(2);
    expect(copies).toHaveLength(1);
    expect(copies[0].source.source).toBe(bitmap);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('reports HTTP failures before attempting to decode', async () => {
    const { device } = createFakeDevice();
    const createImageBitmapMock = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    vi.stubGlobal('createImageBitmap', createImageBitmapMock);

    await expect(loadTexture(device, 'https://example.test/missing.png')).rejects.toThrow(/HTTP 404/);
    expect(createImageBitmapMock).not.toHaveBeenCalled();
  });
});
